import process from 'node:process';

import { Router } from 'express';
import { StatusCodes } from 'http-status-codes';

import { config } from '#config/index.js';
import { isMongoHealthy } from '#loaders/mongoose.js';
import { isRedisHealthy } from '#loaders/redis.js';
import { sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const healthRouter = Router();

/** Liveness: the process is up. Used by the load balancer, never logged. */
healthRouter.get('/live', (_req, res) =>
  sendSuccess(res, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) }),
);

/** Readiness: dependencies are reachable, so traffic can be routed here. */
healthRouter.get(
  '/ready',
  asyncHandler(async (_req, res) => {
    const [mongo, redis] = [isMongoHealthy(), await isRedisHealthy()];
    const ready = mongo && redis;

    return sendSuccess(
      res,
      { status: ready ? 'ready' : 'degraded', dependencies: { mongo, redis } },
      { status: ready ? StatusCodes.OK : StatusCodes.SERVICE_UNAVAILABLE },
    );
  }),
);

healthRouter.get('/info', (_req, res) =>
  sendSuccess(res, {
    service: 'exam-management-api',
    env: config.env,
    apiPrefix: config.server.apiPrefix,
  }),
);
