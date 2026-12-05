import { z } from 'zod';

import { objectIdSchema } from '#utils/validators.js';

export const listNotificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export const notificationIdParamSchema = z.object({
  id: objectIdSchema,
});
