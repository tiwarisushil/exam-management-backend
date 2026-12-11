import pinoHttp from 'pino-http';

import { config } from '#config/index.js';
import { logger } from '#utils/logger.js';

export const requestLogger = pinoHttp({
  logger,
  genReqId: (req) => req.id,
  autoLogging: {
    ignore: (req) => req.url === `${config.server.apiPrefix}/health/live`,
  },
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  serializers: {
    req: (req) => {
      const path = req.url?.split('?')[0];
      const googleCallback = `${config.server.apiPrefix}/individual/auth/google/callback`;
      return {
        id: req.id,
        method: req.method,
        url: path?.toLowerCase().replace(/\/$/, '') === googleCallback ? path : req.url,
      };
    },
    res: (res) => ({ statusCode: res.statusCode }),
  },
});
