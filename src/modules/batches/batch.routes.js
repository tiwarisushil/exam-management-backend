import { Router } from 'express';
import { z } from 'zod';

import { PERMISSIONS } from '#config/permissions.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';

import * as service from './batch.service.js';
import {
  batchCreateSchema,
  batchNameSchema,
  batchRenameSchema,
  batchStudentsSchema,
  batchTeachersSchema,
} from './batch.validation.js';

export const batchRouter = Router();
batchRouter.use(requirePermissions(PERMISSIONS.USER_MANAGE));

batchRouter
  .route('/')
  .get(validate({ query: withDateRange(z.object({}), DATE_FIELDS.created) }), async (req, res) =>
    sendSuccess(res, await service.listBatches(req.query)),
  )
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

batchRouter
  .route('/teachers')
  .get(validate({ query: batchNameSchema }), async (req, res) =>
    sendSuccess(res, await service.batchTeacherIds(req.query.name)),
  )
  .put(validate({ query: batchNameSchema, body: batchTeachersSchema }), async (req, res) =>
    sendSuccess(res, await service.updateBatchTeachers(req.query.name, req.body)),
  );
