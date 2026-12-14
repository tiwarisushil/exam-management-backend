import * as reportService from '#modules/reports/report.service.js';
import * as userService from '#modules/users/user.service.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';
import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';

export const list = asyncHandler(async (req, res) => {
  const { items, total } = await userService.listUsers(req.query);
  return sendSuccess(res, items, {
    meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
  });
});

export const getById = asyncHandler(async (req, res) =>
  sendSuccess(res, await userService.getUser(req.params.id)),
);

export const create = asyncHandler(async (req, res) =>
  sendCreated(res, await userService.createUser(req.body)),
);

export const bulkCreateStudents = asyncHandler(async (req, res) =>
  sendCreated(res, await userService.bulkCreateStudents(req.body)),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(res, await userService.updateUser(req.params.id, req.body, req.user)),
);

/** Moves the account to the recycle bin. To block login instead, PATCH "status": "disabled". */
export const remove = asyncHandler(async (req, res) => {
  await userService.deleteUser(req.params.id, req.user);
  return sendNoContent(res);
});

export const sessions = asyncHandler(async (req, res) =>
  sendSuccess(res, await userService.getUserSessions(req.params.id)),
);

export const revokeSessions = asyncHandler(async (req, res) =>
  sendSuccess(res, await userService.revokeUserSessions(req.params.id)),
);

export const attemptHistory = asyncHandler(async (req, res) =>
  sendSuccess(
    res,
    await reportService.listStudentAttemptHistory(req.params.id, {
      filter: dateMatch(req.query, DATE_FIELDS.attempts),
    }),
  ),
);
