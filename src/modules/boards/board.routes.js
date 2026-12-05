import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as boardService from '#modules/boards/board.service.js';
import {
  createBoardSchema,
  idParamSchema,
  listBoardsQuerySchema,
  updateBoardSchema,
} from '#modules/boards/board.validation.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const boardRouter = Router();

const canRead = requirePermissions(PERMISSIONS.BOARD_READ);
const canManage = requirePermissions(PERMISSIONS.BOARD_MANAGE);

boardRouter.use(authenticate);

boardRouter
  .route('/')
  .get(
    canRead,
    validate({ query: listBoardsQuerySchema }),
    asyncHandler(async (req, res) => {
      const { items, total } = await boardService.listBoards(req.query);
      return sendSuccess(res, items, {
        meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
      });
    }),
  )
  .post(
    canManage,
    validate({ body: createBoardSchema }),
    asyncHandler(async (req, res) => sendCreated(res, await boardService.createBoard(req.body))),
  );

boardRouter
  .route('/:id')
  .get(
    canRead,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => sendSuccess(res, await boardService.getBoard(req.params.id))),
  )
  .patch(
    canManage,
    validate({ params: idParamSchema, body: updateBoardSchema }),
    asyncHandler(async (req, res) =>
      sendSuccess(res, await boardService.updateBoard(req.params.id, req.body)),
    ),
  )
  // Moves the board to the recycle bin. To archive instead, PATCH "isActive": false.
  .delete(
    canManage,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => {
      await boardService.deleteBoard(req.params.id, req.user);
      return sendNoContent(res);
    }),
  );
