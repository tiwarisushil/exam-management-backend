import * as questionService from '#modules/questions/question.service.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

const listResponse = (load) =>
  asyncHandler(async (req, res) => {
    const { items, total } = await load(req.query, req.user);
    return sendSuccess(res, items, {
      meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
    });
  });

export const list = listResponse(questionService.listQuestions);
export const listCombined = listResponse(questionService.listCombinedQuestions);

export const stats = asyncHandler(async (req, res) =>
  sendSuccess(res, await questionService.getQuestionStats(req.query, req.user)),
);

export const getById = asyncHandler(async (req, res) =>
  sendSuccess(res, await questionService.getQuestion(req.params.id, req.user)),
);

export const create = asyncHandler(async (req, res) =>
  sendCreated(res, await questionService.createQuestion(req.body, req.user)),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(res, await questionService.updateQuestion(req.params.id, req.body, req.user)),
);

/** Moves the question to the recycle bin. To deactivate instead, PATCH "isActive": false. */
export const remove = asyncHandler(async (req, res) => {
  await questionService.deleteQuestion(req.params.id, req.user);
  return sendNoContent(res);
});
