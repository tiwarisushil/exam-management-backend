import { REDIS_KEYS } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';

const LOCK_TTL_SECONDS = 15;
/** Keep live answers a week past attempt end as a safety net for late flush. */
const ANSWER_TTL_PADDING_SECONDS = 7 * 24 * 60 * 60;

export async function withRedisLock(key, fn) {
  const redis = getRedis();
  const token = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const acquired = await redis.set(key, token, 'EX', LOCK_TTL_SECONDS, 'NX');
  if (!acquired) return { acquired: false, result: null };

  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await redis.eval(
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end",
      1,
      key,
      token,
    );
  }
}

export async function readLiveAnswers(attemptId) {
  const raw = await getRedis().hgetall(REDIS_KEYS.attemptAnswers(attemptId));
  const answers = {};
  for (const [questionId, payload] of Object.entries(raw)) {
    if (questionId === 'sealed') continue;
    try {
      answers[questionId] = JSON.parse(payload);
    } catch {
      answers[questionId] = { value: null, savedAt: null, version: 0 };
    }
  }
  return answers;
}

export async function writeLiveAnswers(attemptId, entries, ttlSeconds) {
  return getRedis().eval(
    `if redis.call('HEXISTS', KEYS[1], 'sealed') == 1 then return -1 end
     local changed = 0
     for i = 2, #ARGV, 2 do
       local current = redis.call('HGET', KEYS[1], ARGV[i])
       local incoming = cjson.decode(ARGV[i + 1])
       local ok, previous = pcall(cjson.decode, current or '{}')
       if not ok or type(previous) ~= 'table' or type(previous.savedAt) ~= 'string'
         or incoming.savedAt > previous.savedAt then
         redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 1])
         changed = changed + 1
       end
     end
     if changed > 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
     return changed`,
    1,
    REDIS_KEYS.attemptAnswers(attemptId),
    ttlSeconds,
    ...entries.flatMap(({ questionId, value, savedAt, version }) => [
      questionId,
      JSON.stringify({ value, savedAt, version }),
    ]),
  );
}

export async function sealLiveAnswers(attemptId, serverEndAt) {
  await getRedis()
    .multi()
    .hset(REDIS_KEYS.attemptAnswers(attemptId), 'sealed', '1')
    .expire(REDIS_KEYS.attemptAnswers(attemptId), answerTtlSeconds(serverEndAt))
    .exec();
}

export function shortenGradedAnswerRetention(attemptId) {
  return getRedis().expire(REDIS_KEYS.attemptAnswers(attemptId), 3600);
}

export function answerTtlSeconds(serverEndAt) {
  const untilEnd = Math.ceil((new Date(serverEndAt).getTime() - Date.now()) / 1000);
  return Math.max(untilEnd, 0) + ANSWER_TTL_PADDING_SECONDS;
}

export async function readSnapshotPaper(examId, version) {
  const raw = await getRedis().get(REDIS_KEYS.examSnapshot(examId, version));
  return raw ? JSON.parse(raw) : null;
}

export async function readSnapshotAnswerKey(examId, version) {
  const raw = await getRedis().get(REDIS_KEYS.examAnswerKey(examId, version));
  return raw ? JSON.parse(raw) : null;
}

export async function readMockSnapshotPaper(mockExamId, version) {
  const raw = await getRedis().get(REDIS_KEYS.mockExamSnapshot(mockExamId, version));
  return raw ? JSON.parse(raw) : null;
}

export async function readMockSnapshotAnswerKey(mockExamId, version) {
  const raw = await getRedis().get(REDIS_KEYS.mockExamAnswerKey(mockExamId, version));
  return raw ? JSON.parse(raw) : null;
}
