import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/exams/exam.controller.js';
import {
  applicationsOpenSchema,
  createExamSchema,
  idParamSchema,
  listExamsQuerySchema,
  setExamAssignmentsSchema,
  setExamPaperSchema,
  updateExamSchema,
} from '#modules/exams/exam.validation.js';
import { listResultsQuerySchema } from '#modules/reports/report.validation.js';

export const examRouter = Router();

const canManage = requirePermissions(PERMISSIONS.EXAM_MANAGE);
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

examRouter
  .route('/:id')
  .get(canManage, validate({ params: idParamSchema }), controller.getById)
  .patch(canManage, validate({ params: idParamSchema, body: updateExamSchema }), controller.update)
  .delete(canManage, validate({ params: idParamSchema }), controller.remove);

examRouter.put(
  '/:id/paper',
  canManage,
  validate({ params: idParamSchema, body: setExamPaperSchema }),
  controller.setPaper,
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
  controller.publish,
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

examRouter.patch(
  '/:id/applications-open',
  canAssign,
  validate({ params: idParamSchema, body: applicationsOpenSchema }),
  controller.setApplicationsOpen,
);
