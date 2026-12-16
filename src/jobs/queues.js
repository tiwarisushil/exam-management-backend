import { organisationId } from '#modules/organisations/context.js';
import { Queue } from 'bullmq';

import { QUEUES } from '#config/constants.js';
import { bullConnection, defaultJobOptions, queuePrefix } from '#jobs/connection.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('queues');
const registry = new Map();

function getQueue(name) {
  if (!registry.has(name)) {
    const queue = new Queue(name, {
      connection: { ...bullConnection },
      prefix: queuePrefix,
      defaultJobOptions,
    });

    // Without a listener, a Redis connection error on a queue would crash the process.
    queue.on('error', (error) => log.error({ queue: name, err: error }, 'Queue error'));

    registry.set(name, queue);
  }
  return registry.get(name);
}

function scopedQueue(name) {
  return {
    get(jobId) {
      return getQueue(name).getJob(String(organisationId()) + '-' + jobId);
    },
    add(job, data, options = {}) {
      const id = String(organisationId());
      return getQueue(name).add(
        job,
        { ...data, organisationId: id },
        {
          ...options,
          ...(options.jobId && { jobId: id + '-' + options.jobId }),
        },
      );
    },
  };
}
export const answerFlushQueue = () => scopedQueue(QUEUES.ANSWER_FLUSH);
export const gradingQueue = () => scopedQueue(QUEUES.GRADING);
export const resultPublishQueue = () => scopedQueue(QUEUES.RESULT_PUBLISH);
export const questionGenerationQueue = () => scopedQueue(QUEUES.QUESTION_GENERATION);

export async function closeQueues() {
  await Promise.allSettled([...registry.values()].map((queue) => queue.close()));
  registry.clear();
}
