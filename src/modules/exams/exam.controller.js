import { pipeline } from 'node:stream/promises';
import * as applicationService from '#modules/exams/exam-application.service.js';
import * as assignmentService from '#modules/exams/exam-assignment.service.js';
import * as detailService from '#modules/exams/exam-detail.service.js';
import * as publishService from '#modules/exams/exam-publish.service.js';
import * as summaryService from '#modules/exams/exam-summary.service.js';
import * as examService from '#modules/exams/exam.service.js';
import * as reportService from '#modules/reports/report.service.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const summary = asyncHandler(async (_req, res) =>
  sendSuccess(res, await summaryService.getExamSummary()),
);

export const list = asyncHandler(async (req, res) => {
  const { items, total } = await examService.listExams(req.query, req.user);
  return sendSuccess(res, items, {
    meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
  });
});

export const getById = asyncHandler(async (req, res) =>
  sendSuccess(
    res,
    await detailService.getExam(req.params.id, { paperExport: req.query.view === 'paper' }),
  ),
);

export const create = asyncHandler(async (req, res) =>
  sendCreated(res, await examService.createExam(req.body, req.user)),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(res, await examService.updateExam(req.params.id, req.body, req.user)),
);

export const setPaper = asyncHandler(async (req, res) =>
  sendSuccess(res, await examService.setPaper(req.params.id, req.body, req.user)),
);

export const setAssignments = asyncHandler(async (req, res) =>
  sendSuccess(res, await assignmentService.setAssignments(req.params.id, req.body, req.user)),
);

export const publish = asyncHandler(async (req, res) =>
  sendSuccess(res, await publishService.publishExam(req.params.id, req.user, req.publication.thumbnail, req.publication.audience)),
);

export const replaceThumbnail = asyncHandler(async (req, res) =>
  sendSuccess(res, await publishService.replaceThumbnail(req.params.id, req.user, req.body)),
);

export const remove = asyncHandler(async (req, res) => {
  await examService.deleteExam(req.params.id, req.user);
  return sendNoContent(res);
});

export const unpublish = asyncHandler(async (req, res) =>
  sendSuccess(res, await publishService.unpublishExam(req.params.id, req.user)),
);

export const assignments = asyncHandler(async (req, res) =>
  sendSuccess(res, await assignmentService.getAssignments(req.params.id)),
);

export const batches = asyncHandler(async (_req, res) =>
  sendSuccess(res, await assignmentService.listAssignableBatches()),
);

export const results = asyncHandler(async (req, res) => {
  const { items, total, analytics } = await reportService.listExamResults(
    req.params.id,
    req.query,
    req.user,
  );
  return sendSuccess(res, items, {
    meta: {
      ...paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
      analytics,
    },
  });
});

export const publishResults = asyncHandler(async (req, res) =>
  sendSuccess(res, await reportService.publishExamResults(req.params.id, req.user)),
);

export const exportResults = asyncHandler(async (req, res) => {
  const { filename, lines } = await reportService.exportExamResultsCsv(req.params.id, req.query);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await pipeline(lines, res);
});

export const itemAnalysis = asyncHandler(async (req, res) =>
  sendSuccess(res, await reportService.getExamItemAnalysis(req.params.id)),
);

export const participation = asyncHandler(async (req, res) =>
  sendSuccess(res, await reportService.listExamParticipation(req.params.id)),
);

export const setApplicationsOpen = asyncHandler(async (req, res) =>
  sendSuccess(
    res,
    await applicationService.setApplicationsOpen(
      req.params.id,
      req.body.applicationsOpen,
      req.user,
    ),
  ),
);
