import { z } from 'zod';

import { objectIdSchema } from '#utils/validators.js';

const name = z.string().trim().min(1).max(50);
export const batchNameSchema = z.object({ name });
export const batchCreateSchema = batchNameSchema.extend({
  classIds: z.array(objectIdSchema).max(100).default([]),
});
export const batchRenameSchema = z.strictObject({
  name,
  classIds: z.array(objectIdSchema).max(100).optional(),
});
export const batchTeachersSchema = z
  .strictObject({
    assign: z.array(objectIdSchema),
    remove: z.array(objectIdSchema),
  })
  .refine(({ assign, remove }) => {
    const ids = [...assign, ...remove].map((id) => id.toLowerCase());
    return ids.length > 0 && new Set(ids).size === ids.length;
  }, 'Select each teacher only once');
export const batchStudentsSchema = z
  .strictObject({
    studentIds: z.array(objectIdSchema).max(500).optional(),
    removeStudentIds: z.array(objectIdSchema).max(500).optional(),
  })
  .refine(({ studentIds = [], removeStudentIds = [] }) => {
    const count = studentIds.length + removeStudentIds.length;
    return count >= 1 && count <= 500;
  }, 'Select between 1 and 500 students')
  .refine(({ studentIds = [], removeStudentIds = [] }) => {
    const assigning = new Set(studentIds.map((id) => id.toLowerCase()));
    return removeStudentIds.every((id) => !assigning.has(id.toLowerCase()));
  }, 'A student can only be assigned or unassigned in one request');
