import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { PERMISSIONS } from '#config/permissions.js';
import { User } from '#modules/users/user.model.js';
import { createSubject, createUser } from './helpers/factories.js';
import {
  app,
  expectStatus,
  prefix,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

const url = `${prefix}/profile`;

describe('profile', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  async function login(role, options) {
    const { user, email, password } = await createUser({ role, ...options });
    const response = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );
    return { user, token: response.body.data.accessToken };
  }

  it('returns the caller profile with subjects and permissions', async () => {
    const math = await createSubject({ code: 'MATH', name: 'Mathematics' });
    const { token } = await login(ROLES.TEACHER, { subjects: [math.id] });

    const response = expectStatus(
      await request(app).get(url).set('authorization', `Bearer ${token}`),
      200,
    );

    assert.equal(response.body.data.role, ROLES.TEACHER);
    assert.equal(response.body.data.subjects[0].code, 'MATH');
    assert.ok(response.body.data.permissions.includes(PERMISSIONS.QUESTION_WRITE));
    assert.equal(response.body.data.passwordHash, undefined);
  });

  it('updates the display name', async () => {
    const { user, token } = await login(ROLES.TEACHER);

    const response = expectStatus(
      await request(app)
        .patch(url)
        .set('authorization', `Bearer ${token}`)
        .send({ fullName: 'Asha M. Rao' }),
      200,
    );

    assert.equal(response.body.data.fullName, 'Asha M. Rao');
    assert.equal((await User.findById(user.id)).fullName, 'Asha M. Rao');
  });

  it('refuses self-service changes to role, subjects, email or status', async () => {
    const math = await createSubject({ code: 'MATH', name: 'Mathematics' });
    const { user, token } = await login(ROLES.TEACHER);

    for (const payload of [
      { role: ROLES.ADMIN },
      { subjects: [math.id] },
      { email: 'elevated@exam.test' },
      { status: 'active' },
      { passwordHash: 'nope' },
    ]) {
      const response = await request(app)
        .patch(url)
        .set('authorization', `Bearer ${token}`)
        .send(payload)
        .expect(422);

      assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    }

    const unchanged = await User.findById(user.id);
    assert.equal(unchanged.role, ROLES.TEACHER);
    assert.deepEqual(unchanged.subjects, []);
  });

  it('rejects an empty update', async () => {
    const { token } = await login(ROLES.STUDENT);

    await request(app).patch(url).set('authorization', `Bearer ${token}`).send({}).expect(422);
  });

  it('lists the subjects a teacher may author for', async () => {
    const math = await createSubject({ code: 'MATH', name: 'Mathematics' });
    await createSubject({ code: 'PHY', name: 'Physics' });
    const { token } = await login(ROLES.TEACHER, { subjects: [math.id] });

    const response = expectStatus(
      await request(app).get(`${url}/subjects`).set('authorization', `Bearer ${token}`),
      200,
    );

    assert.equal(response.body.data.length, 1);
    assert.equal(response.body.data[0].code, 'MATH');
  });

  it('gives admins the whole active catalog and students nothing', async () => {
    await createSubject({ code: 'MATH', name: 'Mathematics' });
    await createSubject({ code: 'PHY', name: 'Physics' });

    const admin = await login(ROLES.ADMIN);
    const student = await login(ROLES.STUDENT);

    const forAdmin = await request(app)
      .get(`${url}/subjects`)
      .set('authorization', `Bearer ${admin.token}`)
      .expect(200);
    assert.equal(forAdmin.body.data.length, 2);

    const forStudent = await request(app)
      .get(`${url}/subjects`)
      .set('authorization', `Bearer ${student.token}`)
      .expect(200);
    assert.deepEqual(forStudent.body.data, []);
  });

  it('requires authentication', async () => {
    const response = await request(app).get(url).expect(401);
    assert.equal(response.body.error.code, 'TOKEN_MISSING');
  });

  it('refuses a disabled account even with a valid token', async () => {
    const { user, token } = await login(ROLES.TEACHER);
    await User.updateOne({ _id: user.id }, { $set: { status: 'disabled' } });

    const response = await request(app)
      .get(url)
      .set('authorization', `Bearer ${token}`)
      .expect(403);
    assert.equal(response.body.error.code, 'ACCOUNT_DISABLED');
  });
});
