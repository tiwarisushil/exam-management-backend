import { z } from 'zod';

import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';

export { idParamSchema } from '#utils/validators.js';

export const createClassSchema = z.object({
  code: z.string().trim().toUpperCase().min(1).max(20),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  order: z.number().int().min(0).max(10_000).optional(),
});

export const updateClassSchema = createClassSchema
  .extend({ isActive: z.boolean() })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const listClassesQuerySchema = paginationQuerySchema.extend({
  sort: sortSchema(['order', 'code', 'name', 'createdAt']),
  isActive: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  search: z.string().trim().max(120).optional(),
});
