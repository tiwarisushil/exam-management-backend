import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { createSubject, createUser } from './helpers/factories.js';
import {
  app,
  expectStatus,
  prefix,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

const HOUR = 3_600_000;
const auth = (token) => ({ authorization: `Bearer ${token}` });

async function login(role, options) {
  const { user, email, password } = await createUser({ role, ...options });
  const response = expectStatus(
    await request(app).post(`${prefix}/auth/login`).send({ email, password }),
    200,
  );
  return { user, token: response.body.data.accessToken };
}

describe('classes', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  it('lets admins manage classes and everyone else only read them', async () => {
    const admin = await login(ROLES.ADMIN);
    const teacher = await login(ROLES.TEACHER);

    const created = expectStatus(
      await request(app)
        .post(`${prefix}/classes`)
        .set(auth(admin.token))
        .send({ code: 'jee-main', name: 'JEE Main', order: 20 }),
      201,
    );
    assert.equal(created.body.data.code, 'JEE-MAIN');

    await request(app).get(`${prefix}/classes`).set(auth(teacher.token)).expect(200);
    await request(app)
      .post(`${prefix}/classes`)
      .set(auth(teacher.token))
      .send({ code: 'X', name: 'X' })
      .expect(403);
  });

  it('limits teachers to their assigned classes and filters by class', async () => {
    const math = await createSubject();
    const [ten, neet] = await SchoolClass.create([
      { code: 'CLASS-10', name: 'Class 10' },
      { code: 'NEET', name: 'NEET' },
    ]);
    const { user, email, password } = await createUser({
      role: ROLES.TEACHER,
      subjects: [math.id],
    });
    await user.updateOne({ $set: { classes: [ten._id] } });
    const topic = await Topic.create({
      subjectId: math.id,
      name: 'Prime numbers',
      createdBy: user.id,
    });
    const board = await Board.create({ code: 'DEMO', name: 'Demo board' });
    const login = await request(app).post(`${prefix}/auth/login`).send({ email, password });
    const token = login.body.data.accessToken;

    const question = (classIds) => ({
      subjectId: math.id,
      topicIds: [topic.id],
      boardIds: [board.id],
      difficulty: 'medium',
      type: 'true_false',
      stem: 'Two is prime.',
      options: [
        { key: 'true', text: 'True' },
        { key: 'false', text: 'False' },
      ],
      correctAnswer: true,
      classIds,
    });

    expectStatus(
      await request(app)
        .post(`${prefix}/questions`)
        .set(auth(token))
        .send(question([ten.id])),
      201,
    );

    const outside = expectStatus(
      await request(app)
        .post(`${prefix}/questions`)
        .set(auth(token))
        .send(question([neet.id])),
      403,
    );
    assert.equal(outside.body.error.code, 'CLASS_NOT_ASSIGNED');

    const filtered = expectStatus(
      await request(app).get(`${prefix}/questions?classId=${ten.id}`).set(auth(token)),
      200,
    );
    assert.equal(filtered.body.meta.total, 1);
    assert.equal(filtered.body.data[0].classIds[0].code, 'CLASS-10');

    const mine = expectStatus(
      await request(app).get(`${prefix}/profile/classes`).set(auth(token)),
      200,
    );
    assert.deepEqual(
      mine.body.data.map((item) => item.code),
      ['CLASS-10'],
    );
  });

  it('only accepts paper questions sharing a class with the exam', async () => {
    const moderator = await login(ROLES.MODERATOR);
    const math = await createSubject();
    const [ten, twelve] = await SchoolClass.create([
      { code: 'CLASS-10', name: 'Class 10' },
      { code: 'CLASS-12', name: 'Class 12' },
    ]);
    const { user: author } = await createUser({ role: ROLES.TEACHER });

    const { Question } = await import('#modules/questions/question.model.js');
    const [fits, misfit] = await Question.create(
      [ten, twelve].map((item) => ({
        subjectId: math.id,
        type: 'fill_blank',
        stem: `For ${item.code}`,
        correctAnswer: ['x'],
        classIds: [item._id],
        createdBy: author.id,
      })),
    );

    const start = new Date(Date.now() + 24 * HOUR);
    const exam = expectStatus(
      await request(app)
        .post(`${prefix}/exams`)
        .set(auth(moderator.token))
        .send({
          title: 'Class 10 mock',
          subjectIds: [math.id],
          subjectQuestionTargets: [{ subjectId: math.id, count: 1 }],
          classIds: [ten.id],
          scheduleStart: start.toISOString(),
          scheduleEnd: new Date(start.getTime() + 2 * HOUR).toISOString(),
          durationMinutes: 60,
        }),
      201,
    ).body.data;
    assert.equal(exam.classIds[0].code, 'CLASS-10');

    const paper = (questionId) => ({
      markingScheme: 'section',
      sections: [{ title: 'A', marksPerQuestion: 1, questions: [{ questionId }] }],
    });

    await request(app)
      .put(`${prefix}/exams/${exam.id}/paper`)
      .set(auth(moderator.token))
      .send(paper(fits.id))
      .expect(200);

    const rejected = expectStatus(
      await request(app)
        .put(`${prefix}/exams/${exam.id}/paper`)
        .set(auth(moderator.token))
        .send(paper(misfit.id)),
      400,
    );
    assert.equal(rejected.body.error.code, 'QUESTION_CLASS_MISMATCH');

    const byClass = expectStatus(
      await request(app).get(`${prefix}/exams?classId=${twelve.id}`).set(auth(moderator.token)),
      200,
    );
    assert.equal(byClass.body.meta.total, 0);
  });
});
