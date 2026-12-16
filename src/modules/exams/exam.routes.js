import {blueprintPreview} from '#modules/exams/random-paper-questions.service.js';
import {blueprintSchema} from '#modules/exams/exam.validation.js';
import { Router } from 'express';
import { sendSuccess } from '#utils/api-response.js';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/exams/exam.controller.js';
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
import { loadExam } from '#modules/exams/exam-rules.js';
import { printHeaderSchema, savePrintHeader } from '#modules/exams/print-header.js';
import { parsePaperThumbnail } from '#modules/media/s3-storage.js';
import { asyncHandler } from '#utils/async-handler.js';
import { listRandomPaperTopics, selectRandomPaperQuestions } from './random-paper-questions.service.js';
import {
  createExamSchema,
  idParamSchema,
  listExamsQuerySchema,
  randomPaperQuestionsSchema,
  randomPaperTopicCountsSchema,
  setExamAssignmentsSchema,
  setExamPaperSchema,
  updateExamSchema,
} from '#modules/exams/exam.validation.js';
import { listResultsQuerySchema } from '#modules/reports/report.validation.js';

export const examRouter = Router();

const canManage = requirePermissions(PERMISSIONS.EXAM_MANAGE);
const canSelectPaperQuestions = requirePermissions(PERMISSIONS.EXAM_MANAGE, PERMISSIONS.QUESTION_READ);
const canPublish = requirePermissions(PERMISSIONS.EXAM_PUBLISH);
const canAssign = requirePermissions(PERMISSIONS.EXAM_ASSIGN);

examRouter.use(authenticate);

examRouter
  .route('/')
  .get(canManage, validate({ query: listExamsQuerySchema }), controller.list)
  .post(canManage, validate({ body: createExamSchema }), controller.create);

// Declared before `/:id` so these words are not parsed as ids.
examRouter.get('/summary', canManage, controller.summary);
examRouter.get('/batches', canAssign, controller.batches);
examRouter.post(
  '/audience-students',
  canPublish,
  validate({ body: audienceGroupsSchema }),
  async (req, res) => sendSuccess(res, await listAudienceStudents(req.body, { scheduled: true })),
);

examRouter
  .route('/:id')
  .get(canManage, validate({ params: idParamSchema }), controller.getById)
  .patch(canManage, validate({ params: idParamSchema, body: updateExamSchema }), controller.update)
  .delete(canManage, validate({ params: idParamSchema }), controller.remove);

examRouter.get('/:id/audience', canPublish, validate({ params: idParamSchema }), async (req, res) =>
  sendSuccess(res, await getPublishedAudience(req.params.id, req.user)),
);

examRouter.patch(
  '/:id/audience/students',
  canPublish,
  validate({ params: idParamSchema, body: audienceBulkBanSchema }),
  async (req, res) =>
    sendSuccess(
      res,
      await setPublishedAudienceBans(req.params.id, req.body.studentIds, req.body.banned, req.user),
    ),
);

examRouter.patch(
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
      ),
    ),
);

examRouter.patch(
  '/:id/print-header',
  canManage,
  validate({ params: idParamSchema, body: printHeaderSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await savePrintHeader(await loadExam(req.params.id), req.body, req.user)),
  ),
);

examRouter.put(
  '/:id/paper',
  canManage,
  validate({ params: idParamSchema, body: setExamPaperSchema }),
  controller.setPaper,
);

examRouter
  .route('/:id/paper/random-topics')
  .get(
    canSelectPaperQuestions,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => sendSuccess(res, await listRandomPaperTopics(req.params.id))),
  )
  .post(
    canSelectPaperQuestions,
    validate({ params: idParamSchema, body: randomPaperTopicCountsSchema }),
    asyncHandler(async (req, res) =>
      sendSuccess(res, await listRandomPaperTopics(req.params.id, req.body)),
    ),
  );

examRouter.post(
 '/:id/paper/coverage-preview',canSelectPaperQuestions,validate({params:idParamSchema,body:blueprintSchema}),asyncHandler(async(req,res)=>sendSuccess(res,await blueprintPreview(req.params.id,req.body))));
examRouter.post(
  '/:id/paper/random-questions',
  canSelectPaperQuestions,
  validate({ params: idParamSchema, body: randomPaperQuestionsSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await selectRandomPaperQuestions(req.params.id, req.body)),
  ),
);

examRouter
  .route('/:id/assignments')
  .get(canAssign, validate({ params: idParamSchema }), controller.assignments)
  .put(
    canAssign,
    validate({ params: idParamSchema, body: setExamAssignmentsSchema }),
    controller.setAssignments,
  );

// Builds the immutable snapshot and warms Redis (docs/04).
examRouter.post(
  '/:id/publish',
  canPublish,
  validate({ params: idParamSchema }),
  parsePublication,
  controller.publish,
);

examRouter.put(
  '/:id/thumbnail',
  canPublish,
  validate({ params: idParamSchema }),
  parsePaperThumbnail,
  controller.replaceThumbnail,
);

// Back to draft, only before the window opens.
examRouter.post(
  '/:id/unpublish',
  canPublish,
  validate({ params: idParamSchema }),
  controller.unpublish,
);

examRouter.get(
  '/:id/results',
  requirePermissions(PERMISSIONS.RESULT_READ_ALL),
  validate({ params: idParamSchema, query: listResultsQuerySchema }),
  controller.results,
);

examRouter.get(
  '/:id/results/export',
  requirePermissions(PERMISSIONS.RESULT_READ_ALL),
  validate({ params: idParamSchema, query: listResultsQuerySchema }),
  controller.exportResults,
);

examRouter.post(
  '/:id/publish-results',
  requirePermissions(PERMISSIONS.RESULT_PUBLISH),
  validate({ params: idParamSchema }),
  controller.publishResults,
);

examRouter.get(
  '/:id/item-analysis',
  requirePermissions(PERMISSIONS.RESULT_READ_ALL),
  validate({ params: idParamSchema }),
  controller.itemAnalysis,
);

examRouter.get(
  '/:id/participation',
  requirePermissions(PERMISSIONS.RESULT_READ_ALL),
  validate({ params: idParamSchema }),
  controller.participation,
);
