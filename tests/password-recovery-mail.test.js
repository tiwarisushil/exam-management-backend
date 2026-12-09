import assert from 'node:assert/strict';
import process from 'node:process';
import { mock } from 'node:test';
import nodemailer from 'nodemailer';
import request from 'supertest';
import { symbols } from 'pino';

// This test file runs in its own Node process. Configure delivery before app initialization.
process.env.SMTP_URL = 'smtps://relay.example.test:465';
process.env.SMTP_FROM = 'exams@example.test';
const { logger } = await import('#utils/logger.js');
const logs = [];
logger.level = 'info';
logger[symbols.streamSym] = { write: (line) => logs.push(line) };
const { before, after, describe, it } = await import('./helpers/tenant.js');
const { app, prefix, setupTestEnv, teardownTestEnv } = await import('./helpers/test-env.js');
const { createUser, PASSWORDS } = await import('./helpers/factories.js');

describe('password recovery email', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  it('delivers a usable one-time link only to the registered mailbox', async () => {
    const { email } = await createUser();
    const messages = [];
    const transport = mock.method(nodemailer, 'createTransport', () => ({
      sendMail: async (message) => messages.push(message),
    }));
    try {
      const forgot = (address) =>
        request(app)
          .post(prefix + '/auth/forgot-password')
          .send({ email: address })
          .expect(200);
      const missing = await forgot('unknown@example.test');
      const success = await forgot(email);
      assert.deepEqual(success.body.data, missing.body.data);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].to, email);
      const link = new URL(messages[0].text.split('\n').at(-1));
      assert.equal(link.pathname, '/test-school/reset-password');
      const body = { token: link.searchParams.get('token'), newPassword: PASSWORDS.replacement };
      await request(app)
        .post(prefix + '/auth/reset-password')
        .send(body)
        .expect(200);
      await request(app)
        .post(prefix + '/auth/reset-password')
        .send(body)
        .expect(400);
      assert.ok(body.token);
      assert.ok(logs.length > 0);
      assert.ok(logs.every((line) => !line.includes(body.token)));
    } finally {
      transport.mock.restore();
    }
  });
});
