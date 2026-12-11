import * as attemptService from '#modules/attempts/attempt.service.js';
import * as applicationService from '#modules/exams/exam-application.service.js';
import * as mockEnrolmentService from '#modules/mock-exams/mock-exam-enrolment.service.js';
import { getStudentPerformance } from '#modules/reports/individual-performance.service.js';
import * as reportService from '#modules/reports/report.service.js';
import { sendAccepted, sendCreated, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const mine = asyncHandler(async (req, res) =>
  sendSuccess(res, await attemptService.listMine(req.user)),
);

export const catalog = asyncHandler(async (req, res) =>
  sendSuccess(res, await attemptService.listCatalog(req.user)),
);

export const apply = asyncHandler(async (req, res) =>
  sendCreated(res, await applicationService.applyToExam(req.params.examId, req.user)),
);

export const enrolMock = asyncHandler(async (req, res) =>
  sendCreated(res, await mockEnrolmentService.enrolInMockExam(req.params.mockExamId, req.user)),
);

export const start = asyncHandler(async (req, res) =>
  sendCreated(res, await attemptService.startAttempt(req.params.examId, req.user)),
);

export const startMock = asyncHandler(async (req, res) =>
  sendCreated(res, await attemptService.startMockAttempt(req.params.mockExamId, req.user)),
);

export const myResults = asyncHandler(async (req, res) =>
  sendSuccess(res, await reportService.listStudentResults(req.user)),
);

export const myAnalytics = asyncHandler(async (req, res) =>
  sendSuccess(res, await getStudentPerformance(req.user.id, req.query)),
);

export const paper = asyncHandler(async (req, res) =>
  sendSuccess(res, await attemptService.getPaper(req.params.id, req.user)),
);

// 202: the answer is accepted into Redis and flushed to Mongo asynchronously.
export const saveAnswers = asyncHandler(async (req, res) =>
  sendAccepted(res, await attemptService.saveAnswers(req.params.id, req.body, req.user)),
);

export const submit = asyncHandler(async (req, res) =>
  sendSuccess(res, await attemptService.submitAttempt(req.params.id, req.body, req.user)),
);

export const integrityWarning = asyncHandler(async (req, res) =>
  sendSuccess(res, await attemptService.recordIntegrityWarning(req.params.id, req.body, req.user)),
);

export const status = asyncHandler(async (req, res) =>
  sendSuccess(res, await attemptService.getStatus(req.params.id, req.user)),
);

export const result = asyncHandler(async (req, res) =>
  sendSuccess(res, await reportService.getAttemptResult(req.params.id, req.user)),
);
