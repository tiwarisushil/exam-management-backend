import { withOrganisation } from '#modules/organisations/context.js';
import process from 'node:process';

import { UnrecoverableError, Worker } from 'bullmq';

import { QUEUES } from '#config/constants.js';
import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { bullConnection, queuePrefix } from '#jobs/connection.js';
import { startAttemptRecovery } from '#jobs/attempt-recovery.js';
import { answerFlushProcessor } from '#jobs/processors/answer-flush.processor.js';
import { gradingProcessor } from '#jobs/processors/grading.processor.js';
import { resultPublishProcessor } from '#jobs/processors/result-publish.processor.js';
import { processQuestionGeneration } from '#modules/questions/question-generation.service.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('worker');

/** Same limit the API server uses: wait for running jobs, then give up. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * Separate process from the API: submit-time grading spikes must not consume
 * the request-serving event loop (docs/04).
 */
const definitions = [
  { name: QUEUES.ANSWER_FLUSH, processor: answerFlushProcessor, concurrency: 20 },
  { name: QUEUES.GRADING, processor: gradingProcessor, concurrency: 10 },
  { name: QUEUES.RESULT_PUBLISH, processor: resultPublishProcessor, concurrency: 2 },
  { name: QUEUES.QUESTION_GENERATION, processor: processQuestionGeneration, concurrency: 2 },
];

async function bootstrap() {
  await initInfrastructure();

  const workers = definitions.map(({ name, processor, concurrency }) => {
    const worker = new Worker(
      name,
      (job) => withOrganisation(job.data.organisationId, () => processor(job)),
      {
        connection: { ...bullConnection },
        prefix: queuePrefix,
        concurrency,
      },
    );

    worker.on('completed', (job) => log.debug({ queue: name, jobId: job.id }, 'Job completed'));
    worker.on('failed', (job, error) => {
      const context = { queue: name, jobId: job?.id, attempt: job?.attemptsMade, err: error };
      if (job && job.attemptsMade < job.opts.attempts && !(error instanceof UnrecoverableError))
        log.warn(context, 'Job attempt failed, retry scheduled');
      else log.error(context, 'Job failed');
    });
    // Without a listener, a Redis connection error would crash the whole worker.
    worker.on('error', (error) => log.error({ queue: name, err: error }, 'Worker error'));

    return worker;
  });

  log.info({ queues: definitions.map((d) => d.name) }, 'Workers started');

  registerShutdownHandlers(workers, [startAttemptRecovery()]);
}

function registerShutdownHandlers(workers, stopMaintenance) {
  let shuttingDown = false;

  const shutdown = async (reason, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ reason }, 'Stopping workers');

    const forceExit = setTimeout(() => {
      log.error('Worker shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    await Promise.allSettled([
      ...stopMaintenance.map((stop) => stop()),
      ...workers.map((worker) => worker.close()),
    ]);
    await closeInfrastructure();
    process.exit(exitCode);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    log.error({ err: reason }, 'Unhandled promise rejection');
    void shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (error) => {
    log.fatal({ err: error }, 'Uncaught exception');
    void shutdown('uncaughtException', 1);
  });
}

bootstrap().catch((error) => {
  log.fatal({ err: error }, 'Failed to start workers');
  process.exit(1);
});
