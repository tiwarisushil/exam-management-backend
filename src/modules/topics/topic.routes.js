import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { questionGenerationLimiter } from '#middlewares/rate-limiter.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as topicService from '#modules/topics/topic.service.js';
import {
  createTopicSchema,
  bulkTopicsSchema,
  suggestTopicsSchema,
  idParamSchema,
  listTopicsQuerySchema,
  updateTopicSchema,
} from '#modules/topics/topic.validation.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const topicRouter = Router();

const canRead = requirePermissions(PERMISSIONS.TOPIC_READ);
const canManage = requirePermissions(PERMISSIONS.TOPIC_MANAGE);

topicRouter.use(authenticate);

topicRouter.post(
  '/suggest',
  canManage,
  questionGenerationLimiter,
  validate({ body: suggestTopicsSchema }),
  async (req, res) => sendSuccess(res, await topicService.suggestTopics(req.body, req.user)),
);
topicRouter.post('/bulk', canManage, validate({ body: bulkTopicsSchema }), async (req, res) =>
  sendCreated(res, await topicService.bulkTopics(req.body, req.user)),
);

topicRouter
  .route('/')
  .get(
    canRead,
    validate({ query: listTopicsQuerySchema }),
    asyncHandler(async (req, res) => {
      const { items, total } = await topicService.listTopics(req.query, req.user);
      return sendSuccess(res, items, {
        meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
      });
    }),
  )
  .post(
    canManage,
    validate({ body: createTopicSchema }),
    asyncHandler(async (req, res) =>
      sendCreated(res, await topicService.createTopic(req.body, req.user)),
    ),
  );

topicRouter
  .route('/:id')
  .get(
    canRead,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) =>
      sendSuccess(res, await topicService.getTopic(req.params.id, req.user)),
    ),
  )
  .patch(
    canManage,
    validate({ params: idParamSchema, body: updateTopicSchema }),
    asyncHandler(async (req, res) =>
      sendSuccess(res, await topicService.updateTopic(req.params.id, req.body, req.user)),
    ),
  )
  // Moves the topic to the recycle bin. To archive instead, PATCH "isActive": false.
  .delete(
    canManage,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => {
      await topicService.deleteTopic(req.params.id, req.user);
      return sendNoContent(res);
    }),
  );
