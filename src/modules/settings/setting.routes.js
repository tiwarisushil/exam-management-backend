import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as settingService from '#modules/settings/setting.service.js';
import { updateQuestionTypesSchema } from '#modules/settings/setting.validation.js';
import { sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const settingRouter = Router();

settingRouter.use(authenticate);

// Teachers read it to know which types the editor may offer.
settingRouter.get(
  '/question-types',
  requireAnyPermission(PERMISSIONS.QUESTION_WRITE, PERMISSIONS.SETTINGS_MANAGE),
  asyncHandler(async (_req, res) =>
    sendSuccess(res, await settingService.getQuestionTypeSettings()),
  ),
);

settingRouter.put(
  '/question-types',
  requirePermissions(PERMISSIONS.SETTINGS_MANAGE),
  validate({ body: updateQuestionTypesSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await settingService.updateQuestionTypeSettings(req.body, req.user)),
  ),
);
