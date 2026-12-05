import { Redis } from 'ioredis';

import { config } from '#config/index.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('redis');

/**
 * Shared client for cache, locks, sessions and rate limiting.
 * BullMQ requires its own connection options (see src/jobs/connection.js).
 */
let client = null;

export function getRedis() {
  if (client) return client;

  client = new Redis(config.redis.url, {
    keyPrefix: config.redis.keyPrefix,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: true,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });

  client.on('ready', () => log.info('Redis ready'));
  client.on('end', () => log.warn('Redis connection ended'));
  client.on('error', (error) => log.error({ err: error }, 'Redis error'));

  return client;
}

export async function connectRedis() {
  const redis = getRedis();
  if (redis.status === 'end' || redis.status === 'wait') {
    await redis.connect();
  }
  await redis.ping();
  return redis;
}

export async function disconnectRedis() {
  if (!client) return;
  await client.quit().catch(() => client.disconnect());
  client = null;
  log.info('Redis connection closed');
}

export async function isRedisHealthy() {
  try {
    const redis = getRedis();
    if (redis.status !== 'ready') return false;
    return (await redis.ping()) === 'PONG';
  } catch {
    return false;
  }
}
