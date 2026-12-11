import * as detailService from '#modules/mock-exams/mock-exam-detail.service.js';
import * as publishService from '#modules/mock-exams/mock-exam-publish.service.js';
import * as mockExamService from '#modules/mock-exams/mock-exam.service.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const landingList = asyncHandler(async (_req, res) =>
  sendSuccess(res, await mockExamService.listLandingMockExams()),
);

export const list = asyncHandler(async (req, res) => {
  const { items, total } = await mockExamService.listMockExams(req.query, req.user);
  return sendSuccess(res, items, {
    meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
  });
});

export const getById = asyncHandler(async (req, res) =>
  sendSuccess(
    res,
    await detailService.getMockExam(req.params.id, {
      paperExport: req.query.view === 'paper',
      user: req.user,
    }),
  ),
);

export const create = asyncHandler(async (req, res) =>
  sendCreated(res, await mockExamService.createMockExam(req.body, req.user)),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(res, await mockExamService.updateMockExam(req.params.id, req.body, req.user)),
);

export const setPaper = asyncHandler(async (req, res) =>
  sendSuccess(res, await mockExamService.setPaper(req.params.id, req.body, req.user)),
);

export const setLanding = asyncHandler(async (req, res) =>
  sendSuccess(res, await mockExamService.setLandingVisibility(req.params.id, req.body, req.user)),
);

export const publish = asyncHandler(async (req, res) =>
  sendSuccess(res, await publishService.publishMockExam(req.params.id, req.user, req.publication.thumbnail, req.publication.audience)),
);

export const replaceThumbnail = asyncHandler(async (req, res) =>
  sendSuccess(res, await publishService.replaceThumbnail(req.params.id, req.user, req.body)),
);

export const unpublish = asyncHandler(async (req, res) =>
  sendSuccess(res, await publishService.unpublishMockExam(req.params.id, req.user)),
);

export const remove = asyncHandler(async (req, res) => {
  await mockExamService.deleteMockExam(req.params.id, req.user);
  return sendNoContent(res);
});
