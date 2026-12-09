import { z } from 'zod';

import { paginationQuerySchema } from '#utils/pagination.js';

export const attemptIdParamSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid ObjectId'),
});

export const listResultsQuerySchema = paginationQuerySchema.extend({
  batch: z.string().trim().max(50).optional(),
  search: z.string().trim().max(200).optional(),
  includeAttempts: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  publishedOnly: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
