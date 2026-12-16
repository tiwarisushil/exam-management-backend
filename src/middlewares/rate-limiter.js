import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';

import { config } from '#config/index.js';
import { getRedis } from '#loaders/redis.js';
import { ApiError } from '#utils/api-error.js';

/**
 * Separate budgets per traffic class so admin/content traffic can never starve
 * exam-day runtime traffic (planning-and-docs/01 + /05, rule 4).
 */
function createLimiter({ name, max, passOnStoreError = true }) {
  // Tests run without Redis; constructing the store would open a connection.
  if (config.isTest) return (_req, _res, next) => next();

  return rateLimit({
    windowMs: config.rateLimit.windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError,
    keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip)}`),
    store: new RedisStore({
      prefix: `${config.redis.keyPrefix}rl:${name}:`,
      sendCommand: (...args) => getRedis().call(...args),
    }),
    handler: (_req, _res, next) =>
      next(ApiError.tooManyRequests(`Rate limit exceeded for ${name} traffic`)),
  });
}

/** Login/refresh: tight, per-user and per-IP (docs/02 exam-day session notes). */
export const authLimiter = createLimiter({ name: 'auth', max: config.rateLimit.auth });

/** Admin, question bank, exam builder and reporting routes. */
export const contentLimiter = createLimiter({ name: 'content', max: config.rateLimit.content });

export const questionGenerationLimiter = createLimiter({
  name: 'question generation',
  max: config.rateLimit.questionGeneration,
  passOnStoreError: false,
});

/** Exam runtime: generous, it carries autosave traffic for ~20k students. */
export const runtimeLimiter = createLimiter({ name: 'runtime', max: config.rateLimit.runtime });
