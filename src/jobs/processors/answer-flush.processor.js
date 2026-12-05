import { flushAnswersToMongo } from '#modules/attempts/attempt.service.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('jobs:flush');

/**
 * Drains buffered answers from Redis into `attempt_answers` (docs/03, docs/04).
 *
 * @param {import('bullmq').Job<{ attemptId: string, enqueueGrade?: boolean }>} job
 */
export async function answerFlushProcessor(job) {
  const { attemptId, enqueueGrade = false } = job.data;
  const result = await flushAnswersToMongo(attemptId, { enqueueGrade });
  log.debug({ attemptId, ...result, enqueueGrade }, 'Answer flush completed');
  return result;
}
