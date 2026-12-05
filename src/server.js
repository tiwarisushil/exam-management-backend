import process from 'node:process';

import { createApp } from './app.js';
import { config } from '#config/index.js';
import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { logger } from '#utils/logger.js';

async function bootstrap() {
  await initInfrastructure();

  const server = createApp().listen(config.server.port, () => {
    logger.info(
      { port: config.server.port, env: config.env, apiPrefix: config.server.apiPrefix },
      'API listening',
    );
  });

  // Exam-day connections are long-lived; keep-alive must exceed the LB idle timeout.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;

  registerShutdownHandlers(server);
}

function registerShutdownHandlers(server) {
  let shuttingDown = false;

  const shutdown = async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');

    const forceExit = setTimeout(() => {
      logger.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, config.server.shutdownTimeoutMs);
    forceExit.unref();

    try {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await closeInfrastructure();
      logger.info('Shutdown complete');
      process.exit(exitCode);
    } catch (error) {
      logger.error({ err: error }, 'Shutdown failed');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  // After a bug-level error the process may be in a bad state, so stop and exit non-zero.
  // A process manager (pm2, Docker, systemd) must be set to restart the API when that happens.
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled promise rejection');
    void shutdown('unhandledRejection', 1);
  });

  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'Uncaught exception');
    void shutdown('uncaughtException', 1);
  });
}

bootstrap().catch((error) => {
  logger.fatal({ err: error }, 'Failed to start API');
  process.exit(1);
});
