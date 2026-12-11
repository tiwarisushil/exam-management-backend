import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { z } from 'zod';

import { USER_STATUS } from '#modules/users/user.model.js';
import { objectIdSchema } from '#utils/validators.js';

export const TEACHER_SORTS = ['name', 'questions', 'recent', 'lastLogin', 'newest'];

export const teacherMetricsQuerySchema = withDateRange(
  z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sort: z.enum(TEACHER_SORTS).default('name'),
    search: z.string().trim().max(120).optional(),
    status: z.enum(Object.values(USER_STATUS)).optional(),
    subjectId: objectIdSchema.optional(),
    classId: objectIdSchema.optional(),
  }),
  DATE_FIELDS.accounts,
);
