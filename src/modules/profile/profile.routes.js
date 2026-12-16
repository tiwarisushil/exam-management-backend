import { Router } from 'express';

import { authenticate } from '#middlewares/authenticate.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/profile/profile.controller.js';
import { listClassesForAuthor } from '#modules/classes/class.service.js';
import { teacherAssignments } from '#modules/batches/batch-catalog.js';
import { updateProfileSchema } from '#modules/profile/profile.validation.js';
import { sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const profileRouter = Router();

// Any authenticated role manages its own account here; no extra permission needed.
profileRouter.use(authenticate);

profileRouter
  .route('/')
  .get(controller.get)
  .patch(validate({ body: updateProfileSchema }), controller.update);

profileRouter.get('/subjects', controller.mySubjects);

profileRouter.get(
  '/batches',
  asyncHandler(async (req, res) => sendSuccess(res, (await teacherAssignments(req.user)).batches)),
);

// Classes the caller may tag questions with (teacher: assigned, admin: all active).
profileRouter.get(
  '/classes',
  asyncHandler(async (req, res) => sendSuccess(res, await listClassesForAuthor(req.user))),
);
