import { z } from 'zod';

import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { objectIdSchema } from '#utils/validators.js';

export { idParamSchema } from '#utils/validators.js';

export const createTopicSchema = z.object({
  subjectId: objectIdSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
});

export const updateTopicSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500),
    isActive: z.boolean(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const listTopicsQuerySchema = paginationQuerySchema.extend({
  sort: sortSchema(['name', 'createdAt']),
  subjectId: objectIdSchema.optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  search: z.string().trim().max(120).optional(),
});
