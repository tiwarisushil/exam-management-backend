import { Router } from 'express';

import { authLimiter, runtimeLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/attempts/attempt.controller.js';
import { authenticateDirectExam } from '#modules/attempts/direct-exam.middleware.js';
import { verifyDirectCandidate } from '#modules/attempts/direct-exam.service.js';
import {
  examIdParamSchema,
  idParamSchema,
  integrityWarningSchema,
  saveAnswersSchema,
  submitSchema,
} from '#modules/attempts/attempt.validation.js';
import { sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';
import { z } from 'zod';

export const registrationSchema = z.object({
  registrationNumber: z.string().trim().min(1).max(40),
  dateOfBirth: z.iso.date(),
});

export const directExamRouter = Router();
export const directAttemptRouter = Router();

directExamRouter.post(
  '/:token/verify',
  authLimiter,
  validate({ body: registrationSchema }),
  asyncHandler(async (req, res) =>
    sendSuccess(res, await verifyDirectCandidate(req.params.token, req.body)),
  ),
);

directAttemptRouter.use(authenticateDirectExam, runtimeLimiter);
directAttemptRouter.post(
  '/:examId/start',
  validate({ params: examIdParamSchema }),
  controller.start,
);
directAttemptRouter.get('/:id/paper', validate({ params: idParamSchema }), controller.paper);
directAttemptRouter.put(
  '/:id/answers',
  validate({ params: idParamSchema, body: saveAnswersSchema }),
  controller.saveAnswers,
);
directAttemptRouter.post(
  '/:id/submit',
  validate({ params: idParamSchema, body: submitSchema }),
  controller.submit,
);
directAttemptRouter.post(
  '/:id/integrity-warnings',
  validate({ params: idParamSchema, body: integrityWarningSchema }),
  controller.integrityWarning,
);
directAttemptRouter.get('/:id/status', validate({ params: idParamSchema }), controller.status);
directAttemptRouter.get('/:id/result', validate({ params: idParamSchema }), controller.result);
