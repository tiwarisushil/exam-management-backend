import { z } from 'zod';

import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { objectIdSchema } from '#utils/validators.js';

export { idParamSchema } from '#utils/validators.js';

const placement = z.object({
  subjectId: objectIdSchema,
  parentId: objectIdSchema.optional(),
});

export const suggestTopicsSchema = placement.extend({ count: z.number().int().min(1).max(30) });
export const bulkTopicsSchema = placement.extend({
  names: z.array(z.string().trim().min(1).max(120)).min(1).max(30),
});

export const createTopicSchema = placement.extend({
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
  parentId: z.union([objectIdSchema, z.literal('root')]).optional(),
  sort: sortSchema(['name', 'createdAt', 'questionCount']),
  subjectId: objectIdSchema.optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  includeQuestionCounts: z
    .enum(['true', 'false', 'hierarchy'])
    .transform((value) => (value === 'hierarchy' ? value : value === 'true'))
    .optional(),
  search: z.string().trim().max(120).optional(),
});
