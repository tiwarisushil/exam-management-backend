import pino from 'pino';

import { config } from '#config/index.js';

const redact = {
  paths: [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    '*.password',
    '*.passwordHash',
    '*.refreshToken',
    '*.accessToken',
    '*.privateKey',
    '*.signature',
  ],
  censor: '[redacted]',
};

export const logger = pino({
  level: config.log.level,
  redact,
  base: { service: 'exam-management-api', env: config.env },
  formatters: {
    level: (label) => ({ level: label }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  transport: config.isProduction
    ? undefined
    : {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss',
          ignore: 'pid,hostname,service,env',
        },
      },
});

/** Child logger tagged with a module name, e.g. createLogger('exam-runtime'). */
export function createLogger(module) {
  return logger.child({ module });
}
