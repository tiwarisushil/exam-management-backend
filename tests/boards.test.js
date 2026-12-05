import assert from 'node:assert/strict';
import { after, before, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { createUser } from './helpers/factories.js';
import { app, expectStatus, prefix, setupTestEnv, teardownTestEnv } from './helpers/test-env.js';

const url = `${prefix}/boards`;
const auth = (token) => ({ authorization: `Bearer ${token}` });

async function login(role) {
  const { email, password } = await createUser({ role });
  const response = expectStatus(
    await request(app).post(`${prefix}/auth/login`).send({ email, password }),
    200,
  );
  return response.body.data.accessToken;
}

describe('boards', () => {
  after(teardownTestEnv);

  let adminToken;
  let teacherToken;

  before(async () => {
    await setupTestEnv();
    adminToken = await login(ROLES.ADMIN);
    teacherToken = await login(ROLES.TEACHER);
  });

  it('lets admins manage boards and everyone else only read them', async () => {
    const created = expectStatus(
      await request(app)
        .post(url)
        .set(auth(adminToken))
        .send({ code: 'state', name: 'State Board', order: 30 }),
      201,
    );
    assert.equal(created.body.data.code, 'STATE');

    await request(app).get(url).set(auth(teacherToken)).expect(200);
    await request(app).post(url).set(auth(teacherToken)).send({ code: 'X', name: 'X' }).expect(403);
  });

  it('archives a board and hides it from the active list', async () => {
    const created = expectStatus(
      await request(app).post(url).set(auth(adminToken)).send({ code: 'NIOS', name: 'NIOS' }),
      201,
    );

    await request(app)
      .patch(`${url}/${created.body.data.id}`)
      .set(auth(adminToken))
      .send({ isActive: false })
      .expect(200);

    const active = expectStatus(
      await request(app).get(`${url}?isActive=true`).set(auth(teacherToken)),
      200,
    );
    assert.ok(!active.body.data.some((item) => item.code === 'NIOS'));
  });
});
