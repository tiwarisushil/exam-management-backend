import { StatusCodes } from 'http-status-codes';

/**
 * Operational error with an HTTP status, a stable machine-readable code
 * and optional field-level details for clients.
 */
export class ApiError extends Error {
  constructor(statusCode, message, { code, details, cause } = {}) {
    super(message, { cause });
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code ?? defaultCode(statusCode);
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message = 'Bad request', options) {
    return new ApiError(StatusCodes.BAD_REQUEST, message, options);
  }

  static unauthorized(message = 'Authentication required', options) {
    return new ApiError(StatusCodes.UNAUTHORIZED, message, options);
  }

  static forbidden(message = 'Insufficient permissions', options) {
    return new ApiError(StatusCodes.FORBIDDEN, message, options);
  }

  static notFound(message = 'Resource not found', options) {
    return new ApiError(StatusCodes.NOT_FOUND, message, options);
  }

  static conflict(message = 'Resource conflict', options) {
    return new ApiError(StatusCodes.CONFLICT, message, options);
  }

  static unprocessable(message = 'Validation failed', options) {
    return new ApiError(StatusCodes.UNPROCESSABLE_ENTITY, message, options);
  }

  static tooManyRequests(message = 'Too many requests', options) {
    return new ApiError(StatusCodes.TOO_MANY_REQUESTS, message, options);
  }

  static internal(message = 'Internal server error', options) {
    return new ApiError(StatusCodes.INTERNAL_SERVER_ERROR, message, options);
  }
}

function defaultCode(statusCode) {
  switch (statusCode) {
    case StatusCodes.BAD_REQUEST:
      return 'BAD_REQUEST';
    case StatusCodes.UNAUTHORIZED:
      return 'UNAUTHORIZED';
    case StatusCodes.FORBIDDEN:
      return 'FORBIDDEN';
    case StatusCodes.NOT_FOUND:
      return 'NOT_FOUND';
    case StatusCodes.CONFLICT:
      return 'CONFLICT';
    case StatusCodes.UNPROCESSABLE_ENTITY:
      return 'VALIDATION_ERROR';
    case StatusCodes.TOO_MANY_REQUESTS:
      return 'RATE_LIMITED';
    default:
      return 'INTERNAL_ERROR';
  }
}
