import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/users/user.controller.js';
import {
  attemptHistoryQuerySchema,
  bulkCreateStudentsSchema,
  createUserSchema,
  idParamSchema,
  listUsersQuerySchema,
  updateUserSchema,
} from '#modules/users/user.validation.js';

export const userRouter = Router();

userRouter.use(authenticate, requirePermissions(PERMISSIONS.USER_MANAGE));

userRouter
  .route('/')
  .get(validate({ query: listUsersQuerySchema }), controller.list)
  .post(validate({ body: createUserSchema }), controller.create);

userRouter.post(
  '/bulk-students',
  validate({ body: bulkCreateStudentsSchema }),
  controller.bulkCreateStudents,
);

userRouter
  .route('/:id')
  .get(validate({ params: idParamSchema }), controller.getById)
  .patch(validate({ params: idParamSchema, body: updateUserSchema }), controller.update)
  .delete(validate({ params: idParamSchema }), controller.remove);

// Exam-day incident tooling: inspect or drop a user's refresh sessions.
userRouter.get('/:id/sessions', validate({ params: idParamSchema }), controller.sessions);
userRouter.post(
  '/:id/revoke-sessions',
  validate({ params: idParamSchema }),
  controller.revokeSessions,
);

// Attempt history across scheduled exams and mocks (students only).
userRouter.get(
  '/:id/attempt-history',
  validate({ params: idParamSchema, query: attemptHistoryQuerySchema }),
  controller.attemptHistory,
);
