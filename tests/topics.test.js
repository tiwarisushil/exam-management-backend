import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { Question } from '#modules/questions/question.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { createSubject, createUser } from './helpers/factories.js';
import { app, expectStatus, prefix, setupTestEnv, teardownTestEnv } from './helpers/test-env.js';

const url = `${prefix}/topics`;
const auth = (token) => ({ authorization: `Bearer ${token}` });

describe('topics', () => {
  after(teardownTestEnv);

  let math;
  let physics;
  let adminToken;
  let teacherToken;
  let otherTeacherToken;
  let moderatorToken;

  async function tokenFor(role, options) {
    const { email, password } = await createUser({ role, ...options });
    const response = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );
    return response.body.data.accessToken;
  }

  before(async () => {
    await setupTestEnv();
    // Drop the old subjectId+code unique index left from the first topics shape.
    await Topic.syncIndexes();
    math = await createSubject({ code: 'MATH', name: 'Mathematics' });
    physics = await createSubject({ code: 'PHY', name: 'Physics' });
    adminToken = await tokenFor(ROLES.ADMIN);
    teacherToken = await tokenFor(ROLES.TEACHER, { subjects: [math.id] });
    otherTeacherToken = await tokenFor(ROLES.TEACHER, { subjects: [physics.id] });
    moderatorToken = await tokenFor(ROLES.MODERATOR);
  });

  beforeEach(async () => {
    await Topic.deleteMany({});
  });

  it('lets teachers create topics in assigned subjects', async () => {
    const created = expectStatus(
      await request(app)
        .post(url)
        .set(auth(teacherToken))
        .send({ subjectId: math.id, name: 'Quadratic equations' }),
      201,
    );

    assert.equal(created.body.data.name, 'Quadratic equations');
    assert.equal(created.body.data.subjectId.code, 'MATH');
    assert.equal(created.body.data.code, undefined);
  });

  it('refuses topics outside a teacher subject and refuses moderator writes', async () => {
    await request(app)
      .post(url)
      .set(auth(teacherToken))
      .send({ subjectId: physics.id, name: 'Optics' })
      .expect(403);

    await request(app)
      .post(url)
      .set(auth(moderatorToken))
      .send({ subjectId: math.id, name: 'Algebra' })
      .expect(403);

    await request(app).get(url).set(auth(moderatorToken)).expect(200);
  });

  it('scopes the teacher list to assigned subjects', async () => {
    const { user: admin } = await createUser({ role: ROLES.ADMIN });
    await Topic.create({
      subjectId: math.id,
      name: 'Algebra',
      createdBy: admin._id,
    });
    await Topic.create({
      subjectId: physics.id,
      name: 'Optics',
      createdBy: admin._id,
    });

    const mine = expectStatus(await request(app).get(url).set(auth(teacherToken)), 200);
    assert.equal(mine.body.data.length, 1);
    assert.equal(mine.body.data[0].name, 'Algebra');

    const other = expectStatus(await request(app).get(url).set(auth(otherTeacherToken)), 200);
    assert.equal(other.body.data.length, 1);
    assert.equal(other.body.data[0].name, 'Optics');
  });

  it('counts tagged questions for each topic on demand, excluding the recycle bin', async () => {
    const { user: admin } = await createUser({ role: ROLES.ADMIN });
    const [algebra, equations] = await Topic.create(
      ['Algebra', 'Equations', 'Geometry'].map((name) => ({
        subjectId: math.id,
        createdBy: admin.id,
        name,
      })),
    );
    const base = {
      subjectId: math.id,
      createdBy: admin.id,
      type: 'fill_blank',
      stem: 'Solve x + 2 = 3.',
      correctAnswer: ['1'],
    };
    await Question.create([
      { ...base, topicIds: [algebra.id, equations.id] },
      { ...base, topicIds: [algebra.id], isActive: false },
      { ...base, topicIds: [equations.id], deletedAt: new Date() },
    ]);

    const list = () => request(app).get(url).set(auth(teacherToken));
    const { body } = await list().query({ includeQuestionCounts: true }).expect(200);
    assert.deepEqual(body.data.map(({ name, questionCount }) => [name, questionCount]), [
      ['Algebra', 2],
      ['Equations', 1],
      ['Geometry', 0],
    ]);
    const withoutCounts = await list().expect(200);
    assert.equal(withoutCounts.body.data[0].questionCount, undefined);

    const most = await list().query({ sort: '-questionCount', limit: 1 }).expect(200);
    assert.equal(most.body.data[0].name, 'Algebra');
    assert.equal(most.body.meta.total, 3);

    const fewest = await list().query({ sort: 'questionCount', limit: 1 }).expect(200);
    assert.equal(fewest.body.data[0].name, 'Geometry');
    assert.equal(fewest.body.data[0].questionCount, 0);

    const second = await list().query({ sort: 'questionCount', limit: 1, page: 2 }).expect(200);
    assert.equal(second.body.data[0].name, 'Equations');
  });

  it('enforces unique names per subject', async () => {
    await request(app)
      .post(url)
      .set(auth(adminToken))
      .send({ subjectId: math.id, name: 'Calculus' })
      .expect(201);

    const duplicate = expectStatus(
      await request(app)
        .post(url)
        .set(auth(adminToken))
        .send({ subjectId: math.id, name: 'Calculus' }),
      409,
    );
    assert.equal(duplicate.body.error.code, 'DUPLICATE_KEY');

    // Same name under another subject is fine.
    await request(app)
      .post(url)
      .set(auth(adminToken))
      .send({ subjectId: physics.id, name: 'Calculus' })
      .expect(201);
  });
});
