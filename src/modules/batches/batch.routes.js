import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';

import * as service from './batch.service.js';
import { batchCreateSchema, batchNameSchema, batchRenameSchema, batchStudentsSchema } from './batch.validation.js';

export const batchRouter = Router();
batchRouter.use(requirePermissions(PERMISSIONS.USER_MANAGE));

batchRouter
  .route('/')
  .get(async (_req, res) => sendSuccess(res, await service.listBatches()))
  .post(validate({ body: batchCreateSchema }), async (req, res) =>
    sendCreated(res, await service.createBatch(req.body.name, req.body.classIds)),
  )
  .patch(validate({ query: batchNameSchema, body: batchRenameSchema }), async (req, res) =>
    sendSuccess(res, await service.renameBatch(req.query.name, req.body.name, req.body.classIds)),
  )
  .delete(validate({ query: batchNameSchema }), async (req, res) => {
    await service.deleteBatch(req.query.name);
    return sendNoContent(res);
  });

batchRouter.put(
  '/students',
  validate({ query: batchNameSchema, body: batchStudentsSchema }),
  async (req, res) => sendSuccess(res, await service.updateBatchStudents(req.query.name, req.body)),
);
