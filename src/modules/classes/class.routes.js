import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as classService from '#modules/classes/class.service.js';
import {
  createClassSchema,
  idParamSchema,
  listClassesQuerySchema,
  updateClassSchema,
} from '#modules/classes/class.validation.js';
import { paginationMeta, sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const classRouter = Router();

const canRead = requirePermissions(PERMISSIONS.CLASS_READ);
const canManage = requirePermissions(PERMISSIONS.CLASS_MANAGE);

classRouter.use(authenticate);

classRouter
  .route('/')
  .get(
    canRead,
    validate({ query: listClassesQuerySchema }),
    asyncHandler(async (req, res) => {
      const { items, total } = await classService.listClasses(req.query);
      return sendSuccess(res, items, {
        meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
      });
    }),
  )
  .post(
    canManage,
    validate({ body: createClassSchema }),
    asyncHandler(async (req, res) => sendCreated(res, await classService.createClass(req.body))),
  );

classRouter
  .route('/:id')
  .get(
    canRead,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => sendSuccess(res, await classService.getClass(req.params.id))),
  )
  .patch(
    canManage,
    validate({ params: idParamSchema, body: updateClassSchema }),
    asyncHandler(async (req, res) =>
      sendSuccess(res, await classService.updateClass(req.params.id, req.body)),
    ),
  )
  // Moves the class to the recycle bin. To archive instead, PATCH "isActive": false.
  .delete(
    canManage,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => {
      await classService.deleteClass(req.params.id, req.user);
      return sendNoContent(res);
    }),
  );
