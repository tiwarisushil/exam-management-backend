import { config } from '#config/index.js';

/**
 * BullMQ needs its own connection: blocking commands require
 * maxRetriesPerRequest = null and it must not share the app keyPrefix.
 */
export const bullConnection = Object.freeze({
  url: config.redis.url,
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

export const queuePrefix = config.redis.keyPrefix + 'jobs';

export const defaultJobOptions = Object.freeze({
  attempts: 5,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 24 * 3_600 },
});
