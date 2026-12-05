import { z } from 'zod';

export const MAX_PAGE_SIZE = 100;

/** Reusable query schema for list endpoints. Add `sort: sortSchema([...])` per resource. */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

/**
 * A `sort` query parameter limited to fields a list endpoint chooses to allow.
 * Accepts Mongo-style text such as "-createdAt" or "order code".
 *
 * Never accept a free-text sort: sorting by a hidden field (an answer key, a
 * password hash) leaks its ordering, and sorting by an unindexed field makes
 * Mongo sort the whole collection in memory.
 */
export function sortSchema(allowedFields) {
  const allowed = new Set(allowedFields);

  return z
    .string()
    .trim()
    .max(64)
    .refine((value) => value.split(/\s+/).every((token) => allowed.has(token.replace(/^-/, ''))), {
      message: `Sort by one or more of: ${allowedFields.join(', ')}`,
    })
    .optional();
}

export function toMongoPagination({ page, limit }) {
  return { skip: (page - 1) * limit, limit };
}
