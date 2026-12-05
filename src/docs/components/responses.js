/** Response envelope helpers plus the reusable failure responses. */

export function successResponse(description, dataSchema, { meta = false } = {}) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['success', 'data'],
          properties: {
            success: { type: 'boolean', enum: [true] },
            data: dataSchema,
            ...(meta ? { meta: { $ref: '#/components/schemas/PaginationMeta' } } : {}),
          },
        },
      },
    },
  };
}

/** Paginated collection: array payload plus `meta`. */
export function listResponse(description, itemRef) {
  return successResponse(description, { type: 'array', items: itemRef }, { meta: true });
}

/** Unpaginated collection, e.g. sessions or a caller's own subjects. */
export function arrayResponse(description, itemRef) {
  return successResponse(description, { type: 'array', items: itemRef });
}

export function ref(name) {
  return { $ref: `#/components/schemas/${name}` };
}

const errorResponse = (description) => ({
  description,
  content: { 'application/json': { schema: ref('ErrorEnvelope') } },
});

export const responses = {
  BadRequest: errorResponse('Request understood but rejected by a business rule.'),
  Unauthorized: errorResponse(
    'Missing, malformed or expired access token (`TOKEN_MISSING`, `TOKEN_INVALID`, `TOKEN_EXPIRED`).',
  ),
  Forbidden: errorResponse(
    'Authenticated but lacking the required permission; `error.details` lists what was missing.',
  ),
  NotFound: errorResponse('No such resource, or the route does not exist.'),
  Conflict: errorResponse('Unique constraint violated, for example a duplicate email.'),
  ValidationError: errorResponse(
    'Payload failed schema validation; `error.details` lists the offending fields.',
  ),
  RateLimited: errorResponse(
    'Rate-limit budget exhausted (`RATE_LIMITED`) or the account is temporarily locked (`ACCOUNT_LOCKED`).',
  ),
  NotImplemented: errorResponse(
    'Route contract is final but the handler is not implemented yet (`NOT_IMPLEMENTED`).',
  ),
  ServiceUnavailable: errorResponse('A dependency is unreachable.'),
};

/** Attached to most operations to keep each path file short. */
export const commonErrors = {
  401: { $ref: '#/components/responses/Unauthorized' },
  403: { $ref: '#/components/responses/Forbidden' },
  422: { $ref: '#/components/responses/ValidationError' },
  429: { $ref: '#/components/responses/RateLimited' },
};

export const notFound = { 404: { $ref: '#/components/responses/NotFound' } };
export const notImplemented = { 501: { $ref: '#/components/responses/NotImplemented' } };
