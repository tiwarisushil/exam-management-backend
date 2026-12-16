import {blueprintPreview} from '#modules/exams/random-paper-questions.service.js';
import {blueprintSchema} from '#modules/exams/exam.validation.js';
import { Router } from 'express';
import { Plan } from '#modules/organisations/models.js';
import {
  organisationMockAudienceSchema,
  platformMockMetadataSchema,
  updateOrganisationMockAudience,
  updatePlatformMockMetadata,
} from './mock-exam-metadata.js';
import { sendAccepted, sendSuccess } from '#utils/api-response.js';

import { PERMISSIONS, roleHasPermission } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { questionGenerationLimiter } from '#middlewares/rate-limiter.js';
import { requireAnyPermission, requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { paginationQuerySchema } from '#utils/pagination.js';
import { exportMockResults, mockResults, mockStudentResults } from './mock-exam-results.service.js';
import { audienceGroupsSchema, listAudienceStudents } from '#modules/exams/paper-audience.js';
import {
  audienceBanSchema,
  audienceBulkBanSchema,
  audienceStudentParams,
  getPublishedAudience,
  setPublishedAudienceBan,
  setPublishedAudienceBans,
} from '#modules/exams/published-audience.service.js';
import { parsePublication } from '#modules/exams/paper-publication.middleware.js';
import { printHeaderSchema, savePrintHeader } from '#modules/exams/print-header.js';
import { loadMockExam } from '#modules/mock-exams/mock-exam-rules.js';
import { parsePaperThumbnail } from '#modules/media/s3-storage.js';
import {
  randomPaperQuestionsSchema,
  randomPaperTopicCountsSchema,
} from '#modules/exams/exam.validation.js';
import {
  listRandomPaperTopics,
  selectRandomPaperQuestions,
} from '#modules/exams/random-paper-questions.service.js';
import * as controller from '#modules/mock-exams/mock-exam.controller.js';
import { enqueueQuestionGeneration } from '#modules/questions/question-generation.service.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { ApiError } from '#utils/api-error.js';
import {
  createMockExamSchema,
  generateMockExamSchema,
  regenerateMockQuestionSchema,
  idParamSchema,
  landingVisibilitySchema,
  listMockExamsQuerySchema,
  mockResultsExportQuerySchema,
  mockResultsQuerySchema,
  setMockExamPaperSchema,
  updateMockExamSchema,
} from '#modules/mock-exams/mock-exam.validation.js';

export const mockExamRouter = Router();
export const platformMockExamRouter = Router();
const authoringRouter = Router();

const canManage = requirePermissions(PERMISSIONS.MOCK_EXAM_MANAGE);
const canPublish = requirePermissions(PERMISSIONS.MOCK_EXAM_PUBLISH);
const canReadOwnResults = requirePermissions(PERMISSIONS.MOCK_EXAM_RESULTS_OWN);
const canLanding = requirePermissions(PERMISSIONS.MOCK_EXAM_LANDING);
const canSelectQuestions = requirePermissions(
  PERMISSIONS.MOCK_EXAM_MANAGE,
  PERMISSIONS.QUESTION_READ,
);

mockExamRouter.use(authenticate);
platformMockExamRouter.use(authenticate);
mockExamRouter.get(
  '/:id/results',
  canReadOwnResults,
  validate({ params: idParamSchema, query: mockResultsQuerySchema }),
  async (req, res) => sendSuccess(res, await mockResults(req.params.id, req.user, req.query)),
);
mockExamRouter.get(
  '/:id/results/export',
  canReadOwnResults,
  validate({ params: idParamSchema, query: mockResultsExportQuerySchema }),
  async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    return sendSuccess(res, await exportMockResults(req.params.id, req.user, req.query));
  },
);
mockExamRouter.get(
  '/:id/results/:studentId',
  canReadOwnResults,
  validate({ params: audienceStudentParams, query: paginationQuerySchema }),
  async (req, res) => sendSuccess(res, await mockStudentResults(req.params, req.user, req.query)),
);

mockExamRouter.post(
  '/audience-students',
  canPublish,
  validate({ body: audienceGroupsSchema }),
  async (req, res) => sendSuccess(res, await listAudienceStudents(req.body)),
);

mockExamRouter.patch(
  '/:id/metadata',
  canPublish,
  validate({ params: idParamSchema, body: organisationMockAudienceSchema }),
  async (req, res) =>
    sendSuccess(res, await updateOrganisationMockAudience(req.params.id, req.body, req.user)),
);

platformMockExamRouter.get('/plans', canManage, async (_req, res) =>
  sendSuccess(
    res,
    await Plan.find({ audience: 'individual' }).select('name available').sort('name').lean(),
  ),
);

platformMockExamRouter.post(
  '/generate',
  canManage,
  questionGenerationLimiter,
  validate({ body: generateMockExamSchema }),
  async (req, res) => sendAccepted(res, await enqueueQuestionGeneration(req.body, req.user)),
);

platformMockExamRouter.post(
  '/:id/questions/regenerate',
  canManage,
  questionGenerationLimiter,
  validate({ params: idParamSchema, body: regenerateMockQuestionSchema }),
  async (req, res) => {
    const { requestId, sectionId, questionId } = req.body;
    return sendAccepted(
      res,
      await enqueueQuestionGeneration(
        {
          requestId,
          replacement: { mockExamId: req.params.id, sectionId, questionId },
        },
        req.user,
      ),
    );
  },
);

platformMockExamRouter.patch(
  '/:id/metadata',
  canManage,
  validate({ params: idParamSchema, body: platformMockMetadataSchema }),
  async (req, res) =>
    sendSuccess(res, await updatePlatformMockMetadata(req.params.id, req.body, req.user)),
);

authoringRouter
  .route('/')
  .get(canManage, validate({ query: listMockExamsQuerySchema }), controller.list)
  .post(canManage, validate({ body: createMockExamSchema }), controller.create);

authoringRouter
  .route('/:id')
  .get(canManage, validate({ params: idParamSchema }), controller.getById)
  .patch(
    canManage,
    validate({ params: idParamSchema, body: updateMockExamSchema }),
    controller.update,
  )
  .delete(canManage, validate({ params: idParamSchema }), controller.remove);

authoringRouter.get(
  '/:id/audience',
  canPublish,
  validate({ params: idParamSchema }),
  async (req, res) =>
    sendSuccess(res, await getPublishedAudience(req.params.id, req.user, { mock: true })),
);

authoringRouter.patch(
  '/:id/audience/students',
  canPublish,
  validate({ params: idParamSchema, body: audienceBulkBanSchema }),
  async (req, res) =>
    sendSuccess(
      res,
      await setPublishedAudienceBans(
        req.params.id,
        req.body.studentIds,
        req.body.banned,
        req.user,
        { mock: true },
      ),
    ),
);

authoringRouter.patch(
  '/:id/audience/students/:studentId',
  canPublish,
  validate({ params: audienceStudentParams, body: audienceBanSchema }),
  async (req, res) =>
    sendSuccess(
      res,
      await setPublishedAudienceBan(
        req.params.id,
        req.params.studentId.toLowerCase(),
        req.body.banned,
        req.user,
        { mock: true },
      ),
    ),
);

authoringRouter.patch(
  '/:id/print-header',
  canManage,
  validate({ params: idParamSchema, body: printHeaderSchema }),
  async (req, res) =>
    sendSuccess(
      res,
      await savePrintHeader(await loadMockExam(req.params.id, req.user), req.body, req.user),
    ),
);

authoringRouter.put(
  '/:id/paper',
  canManage,
  validate({ params: idParamSchema, body: setMockExamPaperSchema }),
  controller.setPaper,
);

function mockBulkSelection(load) {
  return async (req, res) => {
    if (
      req.body.source !== 'private' &&
      (inPlatformScope() || !roleHasPermission(req.user.role, PERMISSIONS.EXAM_MANAGE))
    ) {
      throw ApiError.forbidden('Global questions require exam management permission');
    }
    return sendSuccess(res, await load(req.params.id, req.body, { mockUser: req.user }));
  };
}

authoringRouter.post(
  '/:id/paper/random-topics',
  canSelectQuestions,
  validate({ params: idParamSchema, body: randomPaperTopicCountsSchema }),
  mockBulkSelection(listRandomPaperTopics),
);
authoringRouter.post(
 '/:id/paper/coverage-preview',canSelectQuestions,validate({params:idParamSchema,body:blueprintSchema}),mockBulkSelection(blueprintPreview));
authoringRouter.post(
  '/:id/paper/random-questions',
  canSelectQuestions,
  validate({ params: idParamSchema, body: randomPaperQuestionsSchema }),
  mockBulkSelection(selectRandomPaperQuestions),
);

authoringRouter.post(
  '/:id/publish',
  requireAnyPermission(PERMISSIONS.MOCK_EXAM_PUBLISH, PERMISSIONS.MOCK_EXAM_PUBLISH_OWN),
  validate({ params: idParamSchema }),
  parsePublication,
  controller.publish,
);

authoringRouter.put(
  '/:id/thumbnail',
  canPublish,
  validate({ params: idParamSchema }),
  parsePaperThumbnail,
  controller.replaceThumbnail,
);

authoringRouter.post(
  '/:id/unpublish',
  canPublish,
  validate({ params: idParamSchema }),
  controller.unpublish,
);

authoringRouter.patch(
  '/:id/landing',
  canLanding,
  validate({ params: idParamSchema, body: landingVisibilitySchema }),
  controller.setLanding,
);

mockExamRouter.use(authoringRouter);
platformMockExamRouter.use(authoringRouter);
