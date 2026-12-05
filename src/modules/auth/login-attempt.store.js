import { organisationId } from '#modules/organisations/context.js';
import { config } from '#config/index.js';
import { getRedis } from '#loaders/redis.js';

/**
 * Per-account failed-login counter in Redis. Complements the IP/user rate
 * limiter: it blunts credential stuffing against a single known account
 * without locking the account out permanently.
 */
const { lockSeconds } = config.auth;

const key = (email) => `org:${organisationId()}:auth:failed:${email.toLowerCase()}`;

export async function getFailedAttempts(email) {
  const value = await getRedis().get(key(email));
  return Number(value ?? 0);
}

/**
 * Returns the new failure count. The count and its expiry are set in one
 * transaction, so a crash can never leave a counter behind that never expires
 * (which would lock the account out for good). The lock lasts `lockSeconds`
 * after the latest failure.
 */
export async function recordFailure(email) {
  const [[incrementError, attempts], [expireError]] = await getRedis()
    .multi()
    .incr(key(email))
    .expire(key(email), lockSeconds)
    .exec();

  if (incrementError || expireError) throw incrementError ?? expireError;
  return attempts;
}

export async function resetFailures(email) {
  await getRedis().del(key(email));
}

export async function secondsUntilUnlock(email) {
  const ttl = await getRedis().ttl(key(email));
  return ttl > 0 ? ttl : 0;
}
