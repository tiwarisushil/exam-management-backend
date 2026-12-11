import { Router } from 'express';

import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requireAnyPermission, requirePermissions } from '#middlewares/authorize.js';
import { runtimeLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/attempts/attempt.controller.js';
import { studentPerformanceQuery } from '#modules/reports/individual-performance.service.js';
import {
  applyBodySchema,
  examIdParamSchema,
  idParamSchema,
  integrityWarningSchema,
  mockExamIdParamSchema,
  saveAnswersSchema,
  submitSchema,
} from '#modules/attempts/attempt.validation.js';

export const attemptRouter = Router();

// Dedicated rate-limit budget: content traffic must never starve exam day (docs/05, rule 4).
attemptRouter.use(authenticate, runtimeLimiter);

const canAttempt = requirePermissions(PERMISSIONS.ATTEMPT_TAKE);

// Static paths before /:id/* so words are never treated as ObjectIds.
attemptRouter.get('/mine', canAttempt, controller.mine);
attemptRouter.get('/catalog', canAttempt, controller.catalog);
attemptRouter.get(
  '/analytics/mine',
  requirePermissions(PERMISSIONS.RESULT_READ_OWN),
  validate({ query: studentPerformanceQuery }),
  controller.myAnalytics,
);
attemptRouter.get(
  '/results/mine',
  requireAnyPermission(PERMISSIONS.RESULT_READ_OWN, PERMISSIONS.RESULT_READ_ALL),
  controller.myResults,
);

attemptRouter.post(
  '/applications/:examId',
  canAttempt,
  validate({ params: examIdParamSchema, body: applyBodySchema }),
  controller.apply,
);

attemptRouter.post(
  '/mock/:mockExamId/enrol',
  canAttempt,
  validate({ params: mockExamIdParamSchema }),
  controller.enrolMock,
);

attemptRouter.post(
  '/mock/:mockExamId/start',
  canAttempt,
  validate({ params: mockExamIdParamSchema }),
  controller.startMock,
);

attemptRouter.post(
  '/:examId/start',
  canAttempt,
  validate({ params: examIdParamSchema }),
  controller.start,
);

attemptRouter.get('/:id/paper', canAttempt, validate({ params: idParamSchema }), controller.paper);

attemptRouter.put(
  '/:id/answers',
  canAttempt,
  validate({ params: idParamSchema, body: saveAnswersSchema }),
  controller.saveAnswers,
);

attemptRouter.post(
  '/:id/submit',
  canAttempt,
  validate({ params: idParamSchema, body: submitSchema }),
  controller.submit,
);

attemptRouter.post(
  '/:id/integrity-warnings',
  canAttempt,
  validate({ params: idParamSchema, body: integrityWarningSchema }),
  controller.integrityWarning,
);

attemptRouter.get(
  '/:id/status',
  canAttempt,
  validate({ params: idParamSchema }),
  controller.status,
);

// Students read their own published result; moderators and admins read any.
attemptRouter.get(
  '/:id/result',
  requireAnyPermission(PERMISSIONS.RESULT_READ_OWN, PERMISSIONS.RESULT_READ_ALL),
  validate({ params: idParamSchema }),
  controller.result,
);
