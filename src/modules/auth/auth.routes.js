import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { authLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/auth/auth.controller.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
} from '#modules/auth/auth.validation.js';

export const authRouter = Router();
export const authSessionRouter = Router();
export const sessionRoutes = Router();

// Tight, dedicated budget: the login herd at T-15m must not reach bcrypt unchecked.
authSessionRouter.use(authLimiter);

// Registration is admin-driven in v1 (docs/05). The first admin comes from `npm run seed:admin`.
authRouter.post(
  '/register',
  authLimiter,
  authenticate,
  requirePermissions(PERMISSIONS.USER_MANAGE),
  validate({ body: registerSchema }),
  controller.register,
);

authSessionRouter.post('/login', validate({ body: loginSchema }), controller.login);
authSessionRouter.post(
  '/forgot-password',
  validate({ body: forgotPasswordSchema }),
  controller.forgotPassword,
);
authSessionRouter.post(
  '/reset-password',
  validate({ body: resetPasswordSchema }),
  controller.resetPassword,
);

authSessionRouter.post(
  '/change-password',
  authenticate,
  validate({ body: changePasswordSchema }),
  controller.changePassword,
);
sessionRoutes.post('/refresh', validate({ body: refreshSchema }), controller.refresh);
sessionRoutes.get('/me', authenticate, controller.me);
sessionRoutes.get('/sessions', authenticate, controller.sessions);
sessionRoutes.post('/logout', authenticate, controller.logout);
sessionRoutes.post('/logout-all', authenticate, controller.logoutAll);

authSessionRouter.use(sessionRoutes);
authRouter.use(authSessionRouter);
