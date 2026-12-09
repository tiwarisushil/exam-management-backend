import { Router } from 'express';

import { authenticate } from '#middlewares/authenticate.js';
import { validate } from '#middlewares/validate.js';
import * as notificationService from '#modules/notifications/notification.service.js';
import {
  listNotificationsQuerySchema,
  notificationIdParamSchema,
} from '#modules/notifications/notification.validation.js';
import { paginationMeta, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const notificationRouter = Router();

notificationRouter.use(authenticate);

notificationRouter.get(
  '/',
  validate({ query: listNotificationsQuerySchema }),
  asyncHandler(async (req, res) => {
    const { items, total, unreadCount } = await notificationService.listForUser(
      req.user.id,
      req.query,
    );
    return sendSuccess(
      res,
      { items, unreadCount },
      {
        meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
      },
    );
  }),
);

notificationRouter.get(
  '/unread-count',
  asyncHandler(async (req, res) =>
    sendSuccess(res, { unreadCount: await notificationService.unreadCount(req.user.id) }),
  ),
);

notificationRouter.post(
  '/read-all',
  asyncHandler(async (req, res) =>
    sendSuccess(res, await notificationService.markAllRead(req.user.id)),
  ),
);

notificationRouter.post(
  '/:id/read',
  validate({ params: notificationIdParamSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await notificationService.markRead(req.user.id, req.params.id)),
  ),
);
