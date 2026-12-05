import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { config } from '#config/index.js';
import { PERMISSIONS } from '#config/permissions.js';
import { listSessions } from '#modules/auth/refresh-session.store.js';
import { createSubject, createUser, PASSWORDS } from './helpers/factories.js';
import {
  app,
  expectStatus,
  prefix,
  readRefreshCookie,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

describe('auth flow', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  async function loginAs(role = ROLES.ADMIN, options = {}) {
    const { email, password } = await createUser({ role, ...options });
    const response = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );

    return {
      email,
      password,
      accessToken: response.body.data.accessToken,
      refreshToken: readRefreshCookie(response),
      body: response.body.data,
    };
  }

  it('issues an access token and an httpOnly refresh cookie on login', async () => {
    const session = await loginAs(ROLES.ADMIN);

    assert.ok(session.accessToken);
    assert.ok(session.refreshToken, 'refresh token cookie should be set');
    assert.equal(session.body.user.role, ROLES.ADMIN);
    assert.ok(session.body.user.permissions.includes(PERMISSIONS.USER_MANAGE));
    assert.equal(session.body.user.passwordHash, undefined);
  });

  it('rejects wrong credentials without revealing whether the account exists', async () => {
    const { email } = await createUser({ role: ROLES.STUDENT });

    const unknown = await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email: 'nobody@exam.test', password: PASSWORDS.valid })
      .expect(401);

    const wrongPassword = await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email, password: 'Wrong0rd!Value' })
      .expect(401);

    assert.equal(unknown.body.error.code, 'INVALID_CREDENTIALS');
    assert.equal(wrongPassword.body.error.code, 'INVALID_CREDENTIALS');
    assert.equal(unknown.body.error.message, wrongPassword.body.error.message);
  });

  it('locks an account after too many failed attempts', async () => {
    const { email } = await createUser({ role: ROLES.STUDENT });

    for (let attempt = 0; attempt < config.auth.maxFailedLogins; attempt += 1) {
      await request(app)
        .post(`${prefix}/auth/login`)
        .send({ email, password: 'Wrong0rd!Value' })
        .expect(401);
    }

    const locked = await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email, password: PASSWORDS.valid })
      .expect(429);

    assert.equal(locked.body.error.code, 'ACCOUNT_LOCKED');
    assert.ok(locked.body.error.details.retryAfterSeconds > 0);
  });

  it('returns the caller profile with effective permissions', async () => {
    const { accessToken } = await loginAs(ROLES.TEACHER);

    const response = await request(app)
      .get(`${prefix}/auth/me`)
      .set('authorization', `Bearer ${accessToken}`)
      .expect(200);

    assert.equal(response.body.data.user.role, ROLES.TEACHER);
    assert.deepEqual(
      response.body.data.user.permissions.includes(PERMISSIONS.QUESTION_WRITE),
      true,
    );
    assert.equal(response.body.data.user.permissions.includes(PERMISSIONS.USER_MANAGE), false);
  });

  it('rotates the refresh token and detects reuse of a spent token', async () => {
    const { refreshToken } = await loginAs(ROLES.MODERATOR);

    const rotated = await request(app)
      .post(`${prefix}/auth/refresh`)
      .send({ refreshToken })
      .expect(200);

    const newRefreshToken = readRefreshCookie(rotated);
    assert.ok(newRefreshToken);
    assert.notEqual(newRefreshToken, refreshToken);

    const reuse = await request(app)
      .post(`${prefix}/auth/refresh`)
      .send({ refreshToken })
      .expect(401);

    assert.equal(reuse.body.error.code, 'SESSION_REVOKED');

    // Reuse detection drops every session for that user, including the new one.
    const afterReuse = await request(app)
      .post(`${prefix}/auth/refresh`)
      .send({ refreshToken: newRefreshToken })
      .expect(401);

    assert.equal(afterReuse.body.error.code, 'SESSION_REVOKED');
  });

  it('lets only one of two simultaneous refreshes with the same token succeed', async () => {
    const { refreshToken } = await loginAs(ROLES.MODERATOR);

    const send = () => request(app).post(`${prefix}/auth/refresh`).send({ refreshToken });
    const responses = await Promise.all([send(), send()]);

    const statuses = responses.map((response) => response.status).sort();
    assert.deepEqual(statuses, [200, 401], 'a token must never be spent twice');
  });

  it('revokes only the current session on logout and all of them on logout-all', async () => {
    const { email, password } = await createUser({ role: ROLES.STUDENT });

    const first = await request(app).post(`${prefix}/auth/login`).send({ email, password });
    const second = await request(app).post(`${prefix}/auth/login`).send({ email, password });
    const userId = first.body.data.user.id;

    assert.equal((await listSessions(userId)).length, 2);

    await request(app)
      .post(`${prefix}/auth/logout`)
      .set('authorization', `Bearer ${first.body.data.accessToken}`)
      .expect(204);

    assert.equal((await listSessions(userId)).length, 1);

    const logoutAll = await request(app)
      .post(`${prefix}/auth/logout-all`)
      .set('authorization', `Bearer ${second.body.data.accessToken}`)
      .expect(200);

    assert.equal(logoutAll.body.data.revoked, 1);
    assert.equal((await listSessions(userId)).length, 0);
  });

  it('changes a password, kills every session and accepts only the new password', async () => {
    const { email, password, accessToken } = await loginAs(ROLES.TEACHER);

    await request(app)
      .post(`${prefix}/auth/change-password`)
      .set('authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: password, newPassword: PASSWORDS.replacement })
      .expect(200);

    await request(app).post(`${prefix}/auth/login`).send({ email, password }).expect(401);
    await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email, password: PASSWORDS.replacement })
      .expect(200);
  });

  it('lets an admin register a teacher with existing subjects only', async () => {
    const { accessToken } = await loginAs(ROLES.ADMIN);
    const subject = await createSubject();

    const created = await request(app)
      .post(`${prefix}/auth/register`)
      .set('authorization', `Bearer ${accessToken}`)
      .send({
        fullName: 'New Teacher',
        email: 'new.teacher@exam.test',
        password: PASSWORDS.valid,
        role: ROLES.TEACHER,
        subjects: [subject.id],
      })
      .expect(201);

    assert.equal(created.body.data.user.role, ROLES.TEACHER);
    assert.deepEqual(created.body.data.user.subjects, [subject.id]);

    const unknownSubject = await request(app)
      .post(`${prefix}/auth/register`)
      .set('authorization', `Bearer ${accessToken}`)
      .send({
        fullName: 'Other Teacher',
        email: 'other.teacher@exam.test',
        password: PASSWORDS.valid,
        role: ROLES.TEACHER,
        subjects: ['64b7f1a2c3d4e5f6a7b8c9d0'],
      })
      .expect(400);

    assert.equal(unknownSubject.body.error.code, 'UNKNOWN_SUBJECT');
  });

  it('enforces the password policy on registration', async () => {
    const { accessToken } = await loginAs(ROLES.ADMIN);

    const response = await request(app)
      .post(`${prefix}/auth/register`)
      .set('authorization', `Bearer ${accessToken}`)
      .send({
        fullName: 'Weak Password',
        email: 'weak@exam.test',
        password: 'alllowercase',
        role: ROLES.STUDENT,
        batch: 'BATCH-A',
      })
      .expect(422);

    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.ok(response.body.error.details.some((detail) => detail.field === 'body.password'));
  });

  it('rejects an expired-looking or tampered access token', async () => {
    const { accessToken } = await loginAs(ROLES.ADMIN);

    const tampered = await request(app)
      .get(`${prefix}/auth/me`)
      .set('authorization', `Bearer ${accessToken.slice(0, -2)}xx`)
      .expect(401);

    assert.equal(tampered.body.error.code, 'TOKEN_INVALID');
  });
});
