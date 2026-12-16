import * as subjectService from '#modules/subjects/subject.service.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const list = asyncHandler(async (req, res) => {
  const { items, total } = await subjectService.listSubjects(req.query);
  return sendSuccess(res, items, {
    meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
  });
});

export const getById = asyncHandler(async (req, res) =>
  sendSuccess(res, await subjectService.getSubject(req.params.id)),
);

export const suggestions = asyncHandler(async (req, res) => {
  const { items, total } = await subjectService.listSubjectSuggestions(req.query);
  return sendSuccess(res, items, {
    meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
  });
});

export const join = asyncHandler(async (req, res) =>
  sendSuccess(res, await subjectService.joinSubject(req.params.id)),
);

export const create = asyncHandler(async (req, res) =>
  sendCreated(res, await subjectService.createSubject(req.body, req.subjectThumbnail)),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(
    res,
    await subjectService.updateSubject(req.params.id, req.body, req.subjectThumbnail),
  ),
);

/** Moves the subject to the recycle bin. To archive instead, PATCH "isActive": false. */
export const remove = asyncHandler(async (req, res) => {
  await subjectService.deleteSubject(req.params.id, req.user);
  return sendNoContent(res);
});

export const teachers = asyncHandler(async (req, res) =>
  sendSuccess(res, await subjectService.listSubjectTeachers(req.params.id)),
);

export const setTeachers = asyncHandler(async (req, res) =>
  sendSuccess(res, await subjectService.setSubjectTeachers(req.params.id, req.body)),
);
