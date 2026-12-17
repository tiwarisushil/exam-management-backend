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
  assert.equal(mail.subject, 'Your SmartTest sign-in code');
  assert.deepEqual(mail.from, { name: 'SmartTest', address: process.env.SMTP_FROM });
  assert.ok(mail.html.includes('cid:' + mail.attachments[0].cid));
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

it('embeds the SmartTest logo in registration verification mail', async (t) => {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  let mail;
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async (message) => {
      mail = message;
      return { accepted: [message.to] };
    },
  }));
  const email = 'registration@example.test';
  const identity = { registration: { email } };
  const { challengeId } = await issueIndividualOtp({ email, identity });
  assert.equal(mail.subject, 'Your SmartTest verification code');
  const code = mail.text.match(/\b\d{6}\b/)[0];
  assert.ok(mail.html.includes(code));
  const { message } = await transport.sendMail(mail);
  const raw = message.toString();
  assert.match(raw, /From: SmartTest <exams@example.test>/);
  assert.match(raw, /Content-ID: <logo@smarttest>/i);
  assert.match(raw, /Content-Disposition: inline/i);
  assert.match(raw, /Content-Type: image\/png/i);
  assert.deepEqual(await consumeIndividualOtp({ challengeId, code }), identity);
  await getRedis().del('individual:auth:otp-resend:' + email);
});

it('brands only individual password resets', async (t) => {
  const { forgotPassword } = await import('#modules/auth/auth.service.js');
  const { User, USER_STATUS } = await import('#modules/users/user.model.js');
  const { withOrganisation } = await import('#modules/organisations/context.js');
  const { consumeResetToken } = await import('#modules/auth/password-reset.store.js');
  const email = 'reset@example.test';
  const id = '123456789012345678901234';
  t.mock.method(User, 'findOne', () => ({
    select: async () => ({ id, email, status: USER_STATUS.ACTIVE }),
  }));
  let mail;
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async (message) => {
      mail = message;
    },
  }));
  await withOrganisation(id, async () => {
    for (const slug of ['individual', 'academy']) {
      await forgotPassword({ email }, slug);
      const token = mail.text.match(/token=([a-f0-9]+)/)[1];
      assert.equal(await consumeResetToken(token), id);
      if (slug === 'individual') {
        assert.equal(mail.from.name, 'SmartTest');
        assert.match(mail.subject, /SmartTest/);
        assert.ok(mail.html.includes(token));
        assert.ok(mail.html.includes('cid:' + mail.attachments[0].cid));
      } else {
        assert.equal(mail.from, process.env.SMTP_FROM);
        assert.equal(mail.subject, 'Reset your exam account password');
        assert.equal(mail.attachments, undefined);
        assert.doesNotMatch(mail.text, /SmartTest/);
      }
    }
  });
});
