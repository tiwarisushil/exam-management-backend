import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { z } from 'zod';

import { ROLE_VALUES } from '#config/constants.js';
import { USER_STATUS } from '#modules/users/user.model.js';
import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { emailSchema, objectIdSchema, passwordSchema } from '#utils/validators.js';

export { idParamSchema, objectIdSchema } from '#utils/validators.js';

export const attemptHistoryQuerySchema = withDateRange(z.object({}), DATE_FIELDS.attempts);

const organisationRoles = ROLE_VALUES.filter((role) => role !== 'individual');

export const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: emailSchema,
  password: passwordSchema,
  role: z.enum(organisationRoles),
  subjects: z.array(objectIdSchema).max(50).optional(),
  classes: z.array(objectIdSchema).max(50).optional(),
  batch: z.string().trim().max(50).optional(),
  boardId: objectIdSchema.optional(),
});

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    role: z.enum(organisationRoles),
    status: z.enum(Object.values(USER_STATUS)),
    subjects: z.array(objectIdSchema).max(50),
    classes: z.array(objectIdSchema).max(50),
    batch: z.string().trim().max(50),
    password: passwordSchema,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const listUsersQuerySchema = withDateRange(
  paginationQuerySchema.extend({
    sort: sortSchema(['fullName', 'email', 'role', 'status', 'batch', 'createdAt', 'lastLoginAt']),
    role: z.enum(organisationRoles).optional(),
    status: z.enum(Object.values(USER_STATUS)).optional(),
    batch: z.string().trim().max(50).optional(),
    excludeBatch: z.string().trim().min(1).max(50).optional(),
    unassignedBatch: z.literal('true').optional(),
    subjectId: objectIdSchema.optional(),
    classId: objectIdSchema.optional(),
    search: z.string().trim().max(120).optional(),
  }),
  DATE_FIELDS.accounts,
);
