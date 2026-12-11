import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, it } from 'node:test';
import nodemailer from 'nodemailer';

process.env.NODE_ENV = 'production';
process.env.INDIVIDUAL_DEV_FIXED_OTP = 'true';
process.env.SMTP_URL = 'smtps://smtp.example.test:465';
process.env.SMTP_FROM = 'exams@example.test';
process.env.REDIS_KEY_PREFIX = `ems:test:otp-mail:${randomUUID()}:`;

const { config } = await import('#config/index.js');
const { consumeIndividualOtp, issueIndividualOtp } =
  await import('#modules/individuals/individual-otp.js');
const { disconnectRedis, getRedis } = await import('#loaders/redis.js');

after(disconnectRedis);

it('emails a generated code in production even when the fixed-code toggle is set', async (t) => {
  assert.equal(config.auth.individualFixedOtp, false);
  let mail;
  t.mock.method(nodemailer, 'createTransport', (options) => {
    assert.deepEqual(options, { url: process.env.SMTP_URL, requireTLS: true });
    return {
      sendMail: async (message) => {
        mail = message;
        return { accepted: [message.to] };
      },
    };
  });
  const email = 'mail@example.test';
  const { challengeId } = await issueIndividualOtp({ email, identity: { userId: 'learner' } });
  assert.equal(mail.to, email);
  const code = mail.text.match(/\b\d{6}\b/)?.[0];
  assert.ok(code);
  assert.notEqual(code, '654321');
  await assert.rejects(consumeIndividualOtp({ challengeId, code: '654321' }), {
    code: 'OTP_INVALID',
  });
  assert.deepEqual(await consumeIndividualOtp({ challengeId, code }), { userId: 'learner' });
  await getRedis().del('individual:auth:otp-resend:' + email);
});

it('invalidates the challenge if mail delivery fails', async (t) => {
  let code;
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async ({ text }) => {
      code = text.match(/\b\d{6}\b/)?.[0];
      throw new Error('SMTP failed');
    },
  }));
  const email = 'undeliverable@example.test';
  const { challengeId } = await issueIndividualOtp({ email, identity: { userId: 'learner' } });
  assert.ok(code);
  await assert.rejects(consumeIndividualOtp({ challengeId, code }), { code: 'OTP_INVALID' });
  await getRedis().del('individual:auth:otp-resend:' + email);
});
