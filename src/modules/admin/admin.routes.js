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
