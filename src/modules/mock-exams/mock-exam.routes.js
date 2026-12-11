import { Router } from 'express';
import { Plan } from '#modules/organisations/models.js';
import {
  organisationMockAudienceSchema,
  platformMockMetadataSchema,
  updateOrganisationMockAudience,
  updatePlatformMockMetadata,
} from './mock-exam-metadata.js';
import { sendSuccess } from '#utils/api-response.js';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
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
import { parsePaperThumbnail } from '#modules/media/s3-storage.js';
import * as controller from '#modules/mock-exams/mock-exam.controller.js';
import {
  createMockExamSchema,
  idParamSchema,
  landingVisibilitySchema,
  listMockExamsQuerySchema,
  setMockExamPaperSchema,
  updateMockExamSchema,
} from '#modules/mock-exams/mock-exam.validation.js';

export const mockExamRouter = Router();
export const platformMockExamRouter = Router();
const authoringRouter = Router();

const canManage = requirePermissions(PERMISSIONS.MOCK_EXAM_MANAGE);
const canPublish = requirePermissions(PERMISSIONS.MOCK_EXAM_PUBLISH);
const canLanding = requirePermissions(PERMISSIONS.MOCK_EXAM_LANDING);

mockExamRouter.use(authenticate);
platformMockExamRouter.use(authenticate);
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

authoringRouter.put(
  '/:id/paper',
  canManage,
  validate({ params: idParamSchema, body: setMockExamPaperSchema }),
  controller.setPaper,
);

authoringRouter.post(
  '/:id/publish',
  canPublish,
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
