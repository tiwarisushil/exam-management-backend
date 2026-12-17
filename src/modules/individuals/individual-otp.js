import { createHmac, randomBytes, randomInt } from 'node:crypto';
import nodemailer from 'nodemailer';
import { individualCodeEmail } from './individual-email.js';

import { config } from '#config/index.js';
import { getRedis } from '#loaders/redis.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('individual-otp');
const ttlSeconds = 600;
const resendSeconds = 60;
const challengeKey = (id) => 'individual:auth:otp:' + id;
const resendKey = (email) => 'individual:auth:otp-resend:' + email;

// Keep the expiry and attempt count intact across concurrent requests.
const verifyChallenge = `
local value = redis.call('GET', KEYS[1])
if not value then return nil end
local challenge = cjson.decode(value)
if challenge.digest == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return value
end
challenge.attempts = challenge.attempts - 1
if challenge.attempts == 0 then
  redis.call('DEL', KEYS[1])
else
  redis.call('SET', KEYS[1], cjson.encode(challenge), 'KEEPTTL')
end
return nil
`;

function digest(id, code) {
  return createHmac('sha256', config.auth.accessSecret)
    .update(`individual-otp:${id}:${code}`)
    .digest('hex');
}

export async function issueIndividualOtp({ email, identity }) {
  const { individualFixedOtp, smtpUrl, smtpFrom } = config.auth;
  if (!individualFixedOtp && !(smtpUrl && smtpFrom)) {
    throw new ApiError(503, 'Email sign-in is temporarily unavailable.', {
      code: 'OTP_UNAVAILABLE',
    });
  }

  const redis = getRedis();
  const challengeId = randomBytes(32).toString('hex');
  if (!(await redis.set(resendKey(email), challengeId, 'EX', resendSeconds, 'NX'))) {
    throw ApiError.tooManyRequests('Wait a minute before requesting another code.', {
      code: 'OTP_RESEND_LIMIT',
    });
  }

  const randomCode = randomInt(999_999);
  const code = individualFixedOtp
    ? '654321'
    : String(randomCode >= 654_321 ? randomCode + 1 : randomCode).padStart(6, '0');
  await redis.set(
    challengeKey(challengeId),
    JSON.stringify({ digest: digest(challengeId, code), attempts: 5, identity }),
    'EX',
    ttlSeconds,
  );
  if (identity && !individualFixedOtp) {
    try {
      const transport = nodemailer.createTransport({ url: smtpUrl, requireTLS: true });
      const result = await transport.sendMail(
        individualCodeEmail({
          from: smtpFrom,
          to: email,
          code,
          registration: Boolean(identity.registration),
          minutes: ttlSeconds / 60,
        }),
      );
      if (!result.accepted?.length) throw new Error('Recipient not accepted');
    } catch {
      await redis.del(challengeKey(challengeId));
      log.warn('Individual OTP delivery failed');
    }
  }
  return { challengeId, expiresInSeconds: ttlSeconds, resendAfterSeconds: resendSeconds };
}

export async function consumeIndividualOtp({ challengeId, code }) {
  const result = await getRedis().eval(
    verifyChallenge,
    1,
    challengeKey(challengeId),
    digest(challengeId, code),
  );
  const identity = result && JSON.parse(result).identity;
  if (!identity) {
    throw ApiError.unauthorized('This code is incorrect or has expired.', { code: 'OTP_INVALID' });
  }
  return identity;
}
