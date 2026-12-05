import { StatusCodes } from 'http-status-codes';

/**
 * Single response envelope for every successful route:
 * { success: true, data, meta? }
 */
export function sendSuccess(res, data, { status = StatusCodes.OK, meta } = {}) {
  const body = { success: true, data };
  if (meta !== undefined) body.meta = meta;
  return res.status(status).json(body);
}

export function sendCreated(res, data, meta) {
  return sendSuccess(res, data, { status: StatusCodes.CREATED, meta });
}

export function sendAccepted(res, data, meta) {
  return sendSuccess(res, data, { status: StatusCodes.ACCEPTED, meta });
}

export function sendNoContent(res) {
  return res.status(StatusCodes.NO_CONTENT).send();
}

/** Pagination meta helper for list endpoints. */
export function paginationMeta({ page, limit, total }) {
  return {
    page,
    limit,
    total,
    totalPages: limit > 0 ? Math.ceil(total / limit) : 0,
  };
}
