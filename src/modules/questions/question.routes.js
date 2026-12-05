import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/questions/question.controller.js';
import {
  createQuestionSchema,
  idParamSchema,
  listQuestionsQuerySchema,
  questionStatsQuerySchema,
  updateQuestionSchema,
} from '#modules/questions/question.validation.js';

export const questionRouter = Router();

// Teachers read and write within their assigned subjects; moderators and admins
// read everything. The narrowing happens in the service (docs/02).
const canRead = requirePermissions(PERMISSIONS.QUESTION_READ);
const canWrite = requirePermissions(PERMISSIONS.QUESTION_WRITE);

questionRouter.use(authenticate);

questionRouter
  .route('/')
  .get(canRead, validate({ query: listQuestionsQuerySchema }), controller.list)
  .post(canWrite, validate({ body: createQuestionSchema }), controller.create);

// Declared before `/:id` so "stats" is not parsed as an id.
questionRouter.get(
  '/stats',
  canRead,
  validate({ query: questionStatsQuerySchema }),
  controller.stats,
);

questionRouter
  .route('/:id')
  .get(canRead, validate({ params: idParamSchema }), controller.getById)
  .patch(
    canWrite,
    validate({ params: idParamSchema, body: updateQuestionSchema }),
    controller.update,
  )
  .delete(canWrite, validate({ params: idParamSchema }), controller.remove);
