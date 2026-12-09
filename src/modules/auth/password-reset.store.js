import { organisationId } from '#modules/organisations/context.js';
import { randomBytes } from 'node:crypto';

import { getRedis } from '#loaders/redis.js';

const TTL_SECONDS = 60 * 30; // 30 minutes

const tokenKey = (token) => `org:${organisationId()}:auth:password-reset:${token}`;
const userKey = (userId) => `org:${organisationId()}:auth:password-reset-user:${userId}`;

/** Issues a one-time reset token for a user; replaces any prior token. */
export async function issueResetToken(userId) {
  const redis = getRedis();
  const previous = await redis.get(userKey(userId));
  if (previous) await redis.del(tokenKey(previous));

  const token = randomBytes(32).toString('hex');
  await redis
    .multi()
    .set(tokenKey(token), String(userId), 'EX', TTL_SECONDS)
    .set(userKey(userId), token, 'EX', TTL_SECONDS)
    .exec();

  return { token, expiresInSeconds: TTL_SECONDS };
}

/** Consumes a token (one-shot). Returns userId or null. */
export async function consumeResetToken(token) {
  const redis = getRedis();
  const userId = await redis.get(tokenKey(token));
  if (!userId) return null;

  const consumed = await redis.eval(
    "if redis.call('get',KEYS[1]) == ARGV[1] and redis.call('get',KEYS[2]) == ARGV[2] then redis.call('del',KEYS[1],KEYS[2]); return 1 end; return 0",
    2,
    tokenKey(token),
    userKey(userId),
    userId,
    token,
  );
  return consumed ? userId : null;
}
