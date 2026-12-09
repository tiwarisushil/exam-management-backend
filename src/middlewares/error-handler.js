import { StatusCodes } from 'http-status-codes';
import mongoose from 'mongoose';
import { ZodError } from 'zod';

import { config } from '#config/index.js';
import { ApiError } from '#utils/api-error.js';
import { logger } from '#utils/logger.js';

/** 404 for unmatched routes; keeps the error envelope consistent. */
export function notFoundHandler(req, _res, next) {
  next(
    ApiError.notFound(`Route ${req.method} ${req.originalUrl} not found`, {
      code: 'ROUTE_NOT_FOUND',
    }),
  );
}

/** Terminal error middleware. Must stay last in the stack. */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const apiError = normalize(err);
  const log = req.log ?? logger;

  if (apiError.statusCode >= StatusCodes.INTERNAL_SERVER_ERROR) {
    log.error({ err, requestId: req.id }, 'Unhandled request error');
  } else {
    log.warn(
      { err: { message: apiError.message, code: apiError.code }, requestId: req.id },
      'Request rejected',
    );
  }

  const body = {
    success: false,
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details !== undefined ? { details: apiError.details } : {}),
    },
    requestId: req.id,
  };

  if (!config.isProduction && apiError.statusCode >= StatusCodes.INTERNAL_SERVER_ERROR) {
    body.error.stack = err.stack;
  }

  res.status(apiError.statusCode).json(body);
}

function normalize(err) {
  if (err instanceof ApiError) return err;

  if (err instanceof ZodError) {
    return ApiError.unprocessable('Validation failed', {
      details: err.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
      cause: err,
    });
  }

  if (err instanceof mongoose.Error.ValidationError) {
    return ApiError.unprocessable('Validation failed', {
      details: Object.values(err.errors).map((e) => ({ field: e.path, message: e.message })),
      cause: err,
    });
  }

  if (err instanceof mongoose.Error.CastError) {
    return ApiError.badRequest(`Invalid value for "${err.path}"`, {
      code: 'INVALID_ID',
      cause: err,
    });
  }

  // Duplicate key
  if (err?.code === 11000) {
    const fields = Object.keys(err.keyPattern ?? {});
    return ApiError.conflict('Resource already exists', {
      code: 'DUPLICATE_KEY',
      details: { fields },
      cause: err,
    });
  }

  // Malformed JSON body from express.json()
  if (err?.type === 'entity.parse.failed') {
    return ApiError.badRequest('Malformed JSON body', { code: 'INVALID_JSON', cause: err });
  }

  if (err?.type === 'entity.too.large') {
    return new ApiError(StatusCodes.REQUEST_TOO_LONG, 'Payload too large', {
      code: 'PAYLOAD_TOO_LARGE',
      cause: err,
    });
  }

  return ApiError.internal(
    config.isProduction ? 'Internal server error' : (err?.message ?? 'Internal server error'),
    {
      cause: err,
    },
  );
}
