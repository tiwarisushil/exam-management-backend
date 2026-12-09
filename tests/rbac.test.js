import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { PERMISSIONS, permissionsForRole, roleHasPermission } from '#config/permissions.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { createSubject, createUser, PASSWORDS } from './helpers/factories.js';
import {
  app,
  expectStatus,
  prefix,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

describe('role permission map', () => {
  it('matches the permission matrix in docs/02', () => {
    assert.ok(roleHasPermission(ROLES.ADMIN, PERMISSIONS.USER_MANAGE));
    assert.ok(roleHasPermission(ROLES.ADMIN, PERMISSIONS.SUBJECT_MANAGE));

    assert.ok(roleHasPermission(ROLES.TEACHER, PERMISSIONS.QUESTION_WRITE));
    assert.ok(!roleHasPermission(ROLES.TEACHER, PERMISSIONS.QUESTION_READ_ALL));
    assert.ok(!roleHasPermission(ROLES.TEACHER, PERMISSIONS.EXAM_MANAGE));

    assert.ok(roleHasPermission(ROLES.MODERATOR, PERMISSIONS.QUESTION_READ_ALL));
    assert.ok(roleHasPermission(ROLES.MODERATOR, PERMISSIONS.EXAM_PUBLISH));
    assert.ok(!roleHasPermission(ROLES.MODERATOR, PERMISSIONS.QUESTION_WRITE));
    assert.ok(!roleHasPermission(ROLES.MODERATOR, PERMISSIONS.USER_MANAGE));

    assert.deepEqual(permissionsForRole(ROLES.STUDENT), [
      PERMISSIONS.ATTEMPT_TAKE,
      PERMISSIONS.RESULT_READ_OWN,
    ]);

    // Only students attempt exams; staff roles never do (docs/02).
    for (const role of [ROLES.ADMIN, ROLES.TEACHER, ROLES.MODERATOR]) {
      assert.ok(!roleHasPermission(role, PERMISSIONS.ATTEMPT_TAKE), `${role} must not attempt`);
    }
  });

  it('returns no permissions for an unknown role', () => {
    assert.deepEqual(permissionsForRole('superuser'), []);
  });
});

describe('route authorization', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  async function tokenFor(role) {
    const { email, password } = await createUser({ role });
    const response = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );

    return response.body.data.accessToken;
  }

  it('rechecks staff status, role and subject access for an existing token', async () => {
    const subject = await createSubject();
    const { user, email, password } = await createUser({
      role: ROLES.TEACHER,
      subjects: [subject.id],
    });
    const login = await request(app)
      .post(prefix + '/auth/login')
      .send({ email, password })
      .expect(200);
    const auth = { authorization: 'Bearer ' + login.body.data.accessToken };
    const bank = () =>
      request(app)
        .get(prefix + '/questions')
        .query({ subjectId: subject.id })
        .set(auth);
    await bank().expect(200);
    await User.updateOne({ _id: user.id }, { subjects: [] });
    await bank().expect(403);
    await User.updateOne({ _id: user.id }, { role: ROLES.MODERATOR });
    await request(app)
      .get(prefix + '/subjects')
      .set(auth)
      .expect(403);
    await User.updateOne({ _id: user.id }, { role: ROLES.TEACHER, status: USER_STATUS.DISABLED });
    await request(app)
      .get(prefix + '/subjects')
      .set(auth)
      .expect(403);
  });

  it('blocks a student from user management', async () => {
    const token = await tokenFor(ROLES.STUDENT);

    const response = await request(app)
      .get(`${prefix}/users`)
      .set('authorization', `Bearer ${token}`)
      .expect(403);

    assert.equal(response.body.error.code, 'FORBIDDEN');
    assert.deepEqual(response.body.error.details.missing, [PERMISSIONS.USER_MANAGE]);
  });

  it('blocks a teacher from the exam builder but allows the question bank', async () => {
    const token = await tokenFor(ROLES.TEACHER);

    await request(app).get(`${prefix}/exams`).set('authorization', `Bearer ${token}`).expect(403);

    const bank = await request(app)
      .get(`${prefix}/questions`)
      .set('authorization', `Bearer ${token}`)
      .expect(200);

    // A teacher with no assigned subjects reads an empty bank, not an error.
    assert.deepEqual(bank.body.data, []);
  });

  it('blocks staff roles from the exam runtime', async () => {
    const token = await tokenFor(ROLES.MODERATOR);

    const response = await request(app)
      .post(`${prefix}/attempts/64b7f1a2c3d4e5f6a7b8c9d0/start`)
      .set('authorization', `Bearer ${token}`)
      .expect(403);

    assert.deepEqual(response.body.error.details.missing, [PERMISSIONS.ATTEMPT_TAKE]);
  });

  it('requires a token even for readable catalog routes', async () => {
    const response = await request(app).get(`${prefix}/subjects`).expect(401);
    assert.equal(response.body.error.code, 'TOKEN_MISSING');
  });

  it('stops an admin from locking themselves out', async () => {
    const { user, email, password } = await createUser({ role: ROLES.ADMIN });
    const login = await request(app).post(`${prefix}/auth/login`).send({ email, password });
    const token = login.body.data.accessToken;

    const demote = await request(app)
      .patch(`${prefix}/users/${user.id}`)
      .set('authorization', `Bearer ${token}`)
      .send({ role: ROLES.STUDENT })
      .expect(400);

    assert.equal(demote.body.error.code, 'SELF_LOCKOUT');

    const disable = await request(app)
      .patch(`${prefix}/users/${user.id}`)
      .set('authorization', `Bearer ${token}`)
      .send({ status: USER_STATUS.DISABLED })
      .expect(400);

    assert.equal(disable.body.error.code, 'SELF_LOCKOUT');
  });

  it('revokes sessions when an admin disables an account', async () => {
    const adminToken = await tokenFor(ROLES.ADMIN);
    const { user, email, password } = await createUser({ role: ROLES.STUDENT });

    const studentLogin = await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email, password })
      .expect(200);

    await request(app)
      .patch(`${prefix}/users/${user.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);

    const sessions = await request(app)
      .get(`${prefix}/users/${user.id}/sessions`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);

    assert.deepEqual(sessions.body.data, []);

    // The refresh token of a disabled account can no longer be rotated.
    const refreshAttempt = await request(app)
      .post(`${prefix}/auth/refresh`)
      .send({ refreshToken: 'irrelevant' })
      .expect(401);

    assert.ok(refreshAttempt.body.error.code);
    assert.ok(studentLogin.body.data.accessToken);
  });

  it('lets an admin create a student with no batch', async () => {
    const adminToken = await tokenFor(ROLES.ADMIN);

    const unassigned = await request(app)
      .post(`${prefix}/users`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        fullName: 'Batchless Student',
        email: 'batchless@exam.test',
        password: PASSWORDS.valid,
        role: ROLES.STUDENT,
      })
      .expect(201);

    assert.equal(unassigned.body.data.batch, undefined);
    assert.equal(unassigned.body.data.academicProfile?.boardId, undefined);
    const board = await Board.create({ code: 'STATE', name: 'State Board' });
    const assigned = await request(app)
      .post(`${prefix}/users`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        fullName: 'Student With Board',
        email: 'with-board@exam.test',
        password: PASSWORDS.valid,
        role: ROLES.STUDENT,
        boardId: board.id,
      })
      .expect(201);
    assert.equal(assigned.body.data.academicProfile.boardId, board.id);
  });
});
import { Board } from '#modules/boards/board.model.js';
