import { z } from 'zod';

import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
export const idParamSchema = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) });

export const createSubjectSchema = z.object({
  code: z.string().trim().toUpperCase().min(2).max(20),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
});

export const updateSubjectSchema = createSubjectSchema
  .extend({ isActive: z.boolean() })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const setSubjectTeachersSchema = z.object({
  teacherIds: z.array(z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid ObjectId')).max(500),
});

export const listSubjectsQuerySchema = paginationQuerySchema.extend({
  sort: sortSchema(['code', 'name', 'createdAt']),
  isActive: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  search: z.string().trim().max(120).optional(),
});
