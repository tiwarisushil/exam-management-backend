import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';

import request from 'supertest';
import { Types } from 'mongoose';

import { ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { Question } from '#modules/questions/question.model.js';
import { Setting } from '#modules/settings/setting.model.js';
import { User } from '#modules/users/user.model.js';
import { listSessions } from '#modules/auth/refresh-session.store.js';
import { createSubject, createUser } from './helpers/factories.js';
import {
  app,
  expectStatus,
  prefix,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

async function login(role, options) {
  const { user, email, password } = await createUser({ role, ...options });
  const response = expectStatus(
    await request(app).post(`${prefix}/auth/login`).send({ email, password }),
    200,
  );
  return { user, token: response.body.data.accessToken };
}

const auth = (token) => ({ authorization: `Bearer ${token}` });

describe('admin: student attempt history', () => {
  before(setupTestEnv);
  after(teardownTestEnv);

  it('filters attempt history by start date before applying the history limit', async () => {
    const admin = await login(ROLES.ADMIN);
    const { user: student } = await createUser({ role: ROLES.STUDENT });
    const attempt = (date) => ({
      studentId: student._id,
      examId: new Types.ObjectId(),
      sourceType: 'exam',
      status: 'submitted',
      startAt: new Date(date),
      serverEndAt: new Date(+new Date(date) + 60_000),
      snapshotVersion: 1,
      shuffleSeed: 'attempt-date-filter',
    });
    const start = await ExamAttempt.create(attempt('2026-12-03T00:00:00.000Z'));
    const end = await ExamAttempt.create({
      ...attempt('2026-12-03T23:59:59.999Z'),
      examId: undefined,
      mockExamId: new Types.ObjectId(),
      sourceType: 'mock_exam',
    });
    const earlier = await ExamAttempt.create(attempt('2026-12-02T23:59:59.999Z'));
    await ExamAttempt.insertMany(
      Array.from({ length: 200 }, () => attempt('2026-12-04T00:00:00.000Z')),
    );

    const read = (query) =>
      request(app)
        .get(`${prefix}/users/${student.id}/attempt-history`)
        .set(auth(admin.token))
        .query(query);

    const filtered = (
      await read({ dateField: 'startAt', dateFrom: '2026-12-03', dateTo: '2026-12-03' }).expect(200)
    ).body.data;
    assert.deepEqual(
      filtered.items.map(({ attemptId }) => attemptId),
      [end.id, start.id],
    );
    assert.equal(filtered.summary.total, 2);
    assert.equal(filtered.summary.mocks, 1);

    const through = (await read({ dateTo: '2026-12-03' }).expect(200)).body.data;
    assert.deepEqual(
      through.items.map(({ attemptId }) => attemptId),
      [end.id, start.id, earlier.id],
    );
    await read({ dateFrom: '2026-12-04', dateTo: '2026-12-03' }).expect(422);
  });
});

describe('admin: question type settings', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  it('defaults to every type enabled', async () => {
    const admin = await login(ROLES.ADMIN);
    const response = expectStatus(
      await request(app).get(`${prefix}/settings/question-types`).set(auth(admin.token)),
      200,
    );
    assert.deepEqual(response.body.data.enabledTypes, response.body.data.availableTypes);
  });

  it('lets an admin turn a type off, which blocks only new questions of that type', async () => {
    const admin = await login(ROLES.ADMIN);
    const math = await createSubject();
    const teacher = await login(ROLES.TEACHER, { subjects: [math.id] });
    const topic = await Topic.create({
      subjectId: math.id,
      name: 'General mathematics',
      createdBy: admin.user.id,
    });
    const board = await Board.create({ code: 'DEMO', name: 'Demo board' });
    const schoolClass = await SchoolClass.create({ code: 'DEMO', name: 'Demo class' });

    const updated = expectStatus(
      await request(app)
        .put(`${prefix}/settings/question-types`)
        .set(auth(admin.token))
        .send({ enabledTypes: ['mcq_single', 'true_false', 'mcq_single'] }),
      200,
    );
    assert.deepEqual(updated.body.data.enabledTypes, ['true_false', 'mcq_single']);

    const blocked = expectStatus(
      await request(app)
        .post(`${prefix}/questions`)
        .set(auth(teacher.token))
        .send({
          subjectId: math.id,
          topicIds: [topic.id],
          boardIds: [board.id],
          classIds: [schoolClass.id],
          difficulty: 'medium',
          type: 'fill_blank',
          stem: 'Plants make food by ____.',
          correctAnswer: ['photosynthesis'],
        }),
      400,
    );
    assert.equal(blocked.body.error.code, 'QUESTION_TYPE_DISABLED');

    // Teachers can read the setting so the editor hides disabled types.
    const read = await request(app)
      .get(`${prefix}/settings/question-types`)
      .set(auth(teacher.token));
    assert.equal(read.status, 200);
  });

  it('refuses to disable every type and refuses non-admin writes', async () => {
    const admin = await login(ROLES.ADMIN);
    const teacher = await login(ROLES.TEACHER);

    await request(app)
      .put(`${prefix}/settings/question-types`)
      .set(auth(admin.token))
      .send({ enabledTypes: [] })
      .expect(422);

    await request(app)
      .put(`${prefix}/settings/question-types`)
      .set(auth(teacher.token))
      .send({ enabledTypes: ['mcq_single'] })
      .expect(403);

    assert.equal(await Setting.countDocuments(), 0);
  });
});

describe('admin: assigning teachers to a subject', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  it('adds and removes teachers, revoking sessions only for removed ones', async () => {
    const admin = await login(ROLES.ADMIN);
    const math = await createSubject();
    const keep = await login(ROLES.TEACHER, { subjects: [math.id] });
    const drop = await login(ROLES.TEACHER, { subjects: [math.id] });
    const { user: add } = await createUser({ role: ROLES.TEACHER });

    const response = expectStatus(
      await request(app)
        .put(`${prefix}/subjects/${math.id}/teachers`)
        .set(auth(admin.token))
        .send({ teacherIds: [keep.user.id, add.id] }),
      200,
    );

    assert.equal(response.body.data.added, 1);
    assert.equal(response.body.data.removed, 1);
    assert.deepEqual(
      response.body.data.teachers.map((teacher) => teacher.id).sort(),
      [keep.user.id, add.id].sort(),
    );

    assert.equal((await listSessions(drop.user.id)).length, 0, 'removed teacher is signed out');
    assert.equal((await listSessions(keep.user.id)).length, 1, 'kept teacher stays signed in');
    assert.deepEqual((await User.findById(add.id)).subjects.map(String), [math.id]);
  });

  it('rejects non-teacher accounts', async () => {
    const admin = await login(ROLES.ADMIN);
    const math = await createSubject();
    const { user: student } = await createUser({ role: ROLES.STUDENT });

    const response = expectStatus(
      await request(app)
        .put(`${prefix}/subjects/${math.id}/teachers`)
        .set(auth(admin.token))
        .send({ teacherIds: [student.id] }),
      400,
    );
    assert.equal(response.body.error.code, 'INVALID_TEACHERS');
  });
});

describe('admin: dashboard metrics', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  beforeEach(resetState);

  it('reports teacher authoring metrics and coverage gaps', async () => {
    const admin = await login(ROLES.ADMIN);
    const math = await createSubject({ code: 'MATH', name: 'Mathematics' });
    await createSubject({ code: 'PHY', name: 'Physics' });
    const { user: teacher } = await createUser({ role: ROLES.TEACHER, subjects: [math.id] });

    await Question.create([
      {
        subjectId: math.id,
        type: 'true_false',
        stem: 'Two is prime.',
        options: [
          { key: 'true', text: 'True' },
          { key: 'false', text: 'False' },
        ],
        correctAnswer: true,
        createdBy: teacher.id,
      },
      {
        subjectId: math.id,
        type: 'fill_blank',
        stem: 'Seven ____ three is ten.',
        correctAnswer: ['plus'],
        createdBy: teacher.id,
        isActive: false,
      },
    ]);

    const teachers = expectStatus(
      await request(app).get(`${prefix}/admin/teachers?sort=questions`).set(auth(admin.token)),
      200,
    );
    const row = teachers.body.data.find((entry) => entry.id === teacher.id);
    assert.equal(row.questions.total, 2);
    assert.equal(row.questions.active, 1);
    assert.equal(row.questions.byType.true_false, 1);
    assert.deepEqual(
      row.subjects.map((subject) => subject.code),
      ['MATH'],
    );

    const overview = expectStatus(
      await request(app).get(`${prefix}/admin/overview`).set(auth(admin.token)),
      200,
    );
    assert.equal(overview.body.data.questions.total, 2);
    assert.equal(overview.body.data.teachers.total, 1);
    assert.deepEqual(
      overview.body.data.subjects.withoutTeachers.map((subject) => subject.code),
      ['PHY'],
    );
    assert.equal(overview.body.data.questions.weeklyTrend.length, 8);
    assert.equal(overview.body.data.questions.weeklyTrend.at(-1).count, 2);

    const subjects = expectStatus(
      await request(app).get(`${prefix}/admin/subjects`).set(auth(admin.token)),
      200,
    );
    const mathRow = subjects.body.data.find((subject) => subject.code === 'MATH');
    assert.equal(mathRow.teacherCount, 1);
    assert.equal(mathRow.activeQuestionCount, 1);
  });

  it('is admin only', async () => {
    const moderator = await login(ROLES.MODERATOR);
    await request(app).get(`${prefix}/admin/overview`).set(auth(moderator.token)).expect(403);
  });
});
