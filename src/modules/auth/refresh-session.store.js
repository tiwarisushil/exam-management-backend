import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '#config/constants.js';
import { config } from '#config/index.js';
import { getRedis } from '#loaders/redis.js';

/**
 * Refresh sessions live in Redis so they can be revoked individually or
 * wholesale during an exam-day incident (docs/02).
 *
 * Each session is one key, and each user also has a small set holding the ids
 * of their sessions. The set is what lets "revoke all" and "list sessions" find
 * a user's keys directly, instead of scanning every key in Redis.
 */
const ttlSeconds = config.auth.refreshTtlSeconds;

export function newSessionId() {
  return randomUUID();
}

export async function saveSession(userId, sessionId, metadata = {}) {
  const idsKey = REDIS_KEYS.userSessions(userId);

  await getRedis()
    .multi()
    .set(
      REDIS_KEYS.refreshSession(userId, sessionId),
      JSON.stringify({ createdAt: new Date().toISOString(), ...metadata }),
      'EX',
      ttlSeconds,
    )
    .sadd(idsKey, sessionId)
    .expire(idsKey, ttlSeconds)
    .exec();
}

/**
 * Removes one session. Returns true only for the caller that actually removed
 * it, which makes this the atomic "use up this session" step for token rotation.
 */
export async function revokeSession(userId, sessionId) {
  const redis = getRedis();
  const removed = await redis.del(REDIS_KEYS.refreshSession(userId, sessionId));
  await redis.srem(REDIS_KEYS.userSessions(userId), sessionId);
  return removed === 1;
}

/** Used on logout-all, password change, role change and account disable. */
export async function revokeAllSessions(userId) {
  const redis = getRedis();
  const idsKey = REDIS_KEYS.userSessions(userId);

  const sessionIds = await redis.smembers(idsKey);
  if (sessionIds.length === 0) return 0;

  // Remove only the ids seen above, so a session created meanwhile is not forgotten.
  const [[, removed]] = await redis
    .multi()
    .del(...sessionIds.map((sessionId) => REDIS_KEYS.refreshSession(userId, sessionId)))
    .srem(idsKey, ...sessionIds)
    .exec();

  return removed;
}

export async function listSessions(userId) {
  const redis = getRedis();
  const idsKey = REDIS_KEYS.userSessions(userId);

  const sessionIds = await redis.smembers(idsKey);
  if (sessionIds.length === 0) return [];

  const values = await redis.mget(
    sessionIds.map((sessionId) => REDIS_KEYS.refreshSession(userId, sessionId)),
  );

  const sessions = [];
  const expired = [];

  sessionIds.forEach((sessionId, index) => {
    if (values[index] === null) expired.push(sessionId);
    else sessions.push({ sessionId, ...safeParse(values[index]) });
  });

  // Sessions that ended by timing out leave their id behind; tidy those up here.
  if (expired.length > 0) await redis.srem(idsKey, ...expired);

  return sessions;
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}
