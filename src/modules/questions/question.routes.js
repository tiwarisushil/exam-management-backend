import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { questionGenerationLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import { organisationId } from '#modules/organisations/context.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { getOrganisationGenerationQuota } from './question-generation.quota.js';
import {
  enqueueQuestionGeneration,
  getGenerationAvailability,
  getQuestionGeneration,
} from '#modules/questions/question-generation.service.js';
import {
  generateQuestionsSchema,
  generationParamsSchema,
} from '#modules/questions/question-generation.validation.js';
import * as controller from '#modules/questions/question.controller.js';
import {
  createQuestionSchema,
  idParamSchema,
  listCombinedQuestionsQuerySchema,
  listQuestionsQuerySchema,
  questionStatsQuerySchema,
  updateQuestionSchema,
} from '#modules/questions/question.validation.js';
import { sendAccepted, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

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

questionRouter.get(
  '/library',
  canRead,
  validate({ query: listCombinedQuestionsQuerySchema }),
  controller.listCombined,
);

questionRouter.get(
  '/generation/status',
  canWrite,
  asyncHandler(async (_req, res) =>
    sendSuccess(res, {
      ...getGenerationAvailability(),
      ...(!inPlatformScope() && { quota: await getOrganisationGenerationQuota(organisationId()) }),
    }),
  ),
);
questionRouter.post(
  '/generate',
  canWrite,
  questionGenerationLimiter,
  validate({ body: generateQuestionsSchema }),
  asyncHandler(async (req, res) =>
    sendAccepted(res, await enqueueQuestionGeneration(req.body, req.user)),
  ),
);
questionRouter.get(
  '/generate/:jobId',
  canWrite,
  validate({ params: generationParamsSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await getQuestionGeneration(req.params.jobId, req.user)),
  ),
);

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
