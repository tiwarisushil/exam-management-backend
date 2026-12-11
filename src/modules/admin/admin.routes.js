import {
  analyticsQuery,
  organisationAnalytics,
  organisationScoreRange,
  scoreRangeQuery,
} from '#modules/admin/analytics.service.js';
import { idParamSchema } from '#utils/validators.js';
import {
  peopleQuery,
  recordsQuery,
  teacherBatchesBody,
  listPeople,
  personRecords,
  assignTeacherBatches,
} from './overview-people.service.js';
import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as adminService from '#modules/admin/admin.service.js';
import { teacherMetricsQuerySchema } from '#modules/admin/admin.validation.js';
import { paginationMeta, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const adminRouter = Router();
export const curriculumMetricsRouter = Router();

const canViewReports = requirePermissions(PERMISSIONS.REPORT_VIEW);
adminRouter.use(authenticate, canViewReports);
curriculumMetricsRouter.use(authenticate, canViewReports);

adminRouter.get('/people', validate({ query: peopleQuery }), async (req, res) =>
  sendSuccess(res, await listPeople(req.query)),
);
adminRouter.get(
  '/people/:id/records',
  validate({ params: idParamSchema, query: recordsQuery }),
  async (req, res) => sendSuccess(res, await personRecords(req.params.id, req.query)),
);
adminRouter.put(
  '/people/:id/batches',
  requirePermissions(PERMISSIONS.USER_MANAGE),
  validate({ params: idParamSchema, body: teacherBatchesBody }),
  async (req, res) => sendSuccess(res, await assignTeacherBatches(req.params.id, req.body.names)),
);

adminRouter.get(
  '/analytics',
  validate({ query: analyticsQuery }),
  asyncHandler(async (req, res) => sendSuccess(res, await organisationAnalytics(req.query))),
);

adminRouter.get(
  '/analytics/score-range',
  validate({ query: scoreRangeQuery }),
  asyncHandler(async (req, res) => sendSuccess(res, await organisationScoreRange(req.query))),
);

adminRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => sendSuccess(res, await adminService.getOverview())),
);

adminRouter.get(
  '/teachers',
  validate({ query: teacherMetricsQuerySchema }),
  asyncHandler(async (req, res) => {
    const { items, total } = await adminService.listTeacherMetrics(req.query);
    return sendSuccess(res, items, {
      meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
    });
  }),
);

curriculumMetricsRouter.get(
  '/classes',
  asyncHandler(async (_req, res) => sendSuccess(res, await adminService.listClassMetrics())),
);

curriculumMetricsRouter.get(
  '/boards',
  asyncHandler(async (_req, res) => sendSuccess(res, await adminService.listBoardMetrics())),
);

curriculumMetricsRouter.get(
  '/subjects',
  asyncHandler(async (_req, res) => sendSuccess(res, await adminService.listSubjectMetrics())),
);

adminRouter.use(curriculumMetricsRouter);
