import { bundleWebhook } from '#modules/individuals/bundle-payment.js';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { config } from '#config/index.js';
import { errorHandler, notFoundHandler } from '#middlewares/error-handler.js';
import { requestContext } from '#middlewares/request-context.js';
import { requestLogger } from '#middlewares/request-logger.js';
import { apiRouter } from '#routes/index.js';

/**
 * Builds the Express app without touching the network, so tests can import it
 * directly (supertest) and the server file owns the lifecycle.
 */
export function createApp() {
  const app = express();

  // Correct client IPs behind the load balancer; required for IP rate limits.
  app.set('trust proxy', config.server.trustProxyHops);
  app.disable('x-powered-by');

  app.use(requestContext);
  app.use(requestLogger);

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: config.cors.origins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );
  app.use(compression());
  app.post(
    config.server.apiPrefix + '/individual/bundles/webhook',
    express.raw({ type: 'application/json', limit: '256kb' }),
    bundleWebhook,
  );
  const json = express.json({ limit: config.server.bodyLimit });
  const mockPath = config.server.apiPrefix + '/individual/practice/ai-mock';
  app.use((req, res, next) =>
    req.method === 'POST' && req.path === mockPath ? next() : json(req, res, next),
  );
  app.use(express.urlencoded({ extended: false, limit: config.server.bodyLimit }));
  app.use(cookieParser());

  app.use(config.server.apiPrefix, apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
