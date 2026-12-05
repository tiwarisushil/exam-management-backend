import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as binService from '#modules/recycle-bin/recycle-bin.service.js';
import {
  binItemParamSchema,
  binTypeParamSchema,
  listBinQuerySchema,
} from '#modules/recycle-bin/recycle-bin.validation.js';
import { paginationMeta, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const recycleBinRouter = Router();

recycleBinRouter.use(authenticate, requirePermissions(PERMISSIONS.RECYCLE_BIN_MANAGE));

recycleBinRouter.get(
  '/summary',
  asyncHandler(async (_req, res) => sendSuccess(res, await binService.getBinSummary())),
);

recycleBinRouter.get(
  '/:type',
  validate({ params: binTypeParamSchema, query: listBinQuerySchema }),
  asyncHandler(async (req, res) => {
    const { items, total } = await binService.listBinItems(req.params.type, req.query);
    return sendSuccess(res, items, {
      meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
    });
  }),
);

recycleBinRouter.post(
  '/:type/:id/restore',
  validate({ params: binItemParamSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await binService.restoreItem(req.params.type, req.params.id)),
  ),
);

// Removes the item for good. Only items already in the bin can be removed.
recycleBinRouter.delete(
  '/:type/:id',
  validate({ params: binItemParamSchema }),
  asyncHandler(async (req, res) => {
    await binService.purgeItem(req.params.type, req.params.id, req.user);
    return sendNoContent(res);
  }),
);
