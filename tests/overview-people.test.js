import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { before, after, it } from './helpers/tenant.js';
import { app, prefix, setupTestEnv, teardownTestEnv } from './helpers/test-env.js';
import { createSubject, createUser } from './helpers/factories.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { Result } from '#modules/reports/result.model.js';
import { Question } from '#modules/questions/question.model.js';

before(setupTestEnv);
after(teardownTestEnv);
it('supports teacher draft authoring, batch allocation, paginated work and latest student marks', async () => {
  const subject = await createSubject();
  const other = await createSubject({ name: 'English', code: 'ENG' });
  const schoolClass = await SchoolClass.create({ name: 'Class 9', code: 'C9' });
  const admin = await createUser(),
    teacher = await createUser({ role: 'teacher', subjects: [subject.id] }),
    colleague = await createUser({ role: 'teacher', subjects: [subject.id] }),
    student = await createUser({ role: 'student', classes: [schoolClass.id], batch: 'Morning' });
  async function caller(account) {
    const response = await request(app)
      .post(prefix + '/auth/login')
      .send({ email: account.email, password: account.password })
      .expect(200);
    return (method, path) =>
      request(app)
        [method](prefix + path)
        .set('Authorization', 'Bearer ' + response.body.data.accessToken);
  }
  const staff = await caller(admin),
    author = await caller(teacher),
    peer = await caller(colleague),
    learner = await caller(student);
  const draft = {
    title: 'Fractions',
    durationMinutes: 30,
    subjectIds: [subject.id],
    subjectQuestionTargets: [{ subjectId: subject.id, count: 1 }],
  };
  const mock = (await author('post', '/mock-exams').send(draft).expect(201)).body.data;
  await author('post', '/mock-exams')
    .send({
      ...draft,
      subjectIds: [other.id],
      subjectQuestionTargets: [{ subjectId: other.id, count: 1 }],
    })
    .expect(403);
  await peer('get', '/mock-exams/' + mock.id).expect(404);
  assert.equal((await peer('get', '/mock-exams').expect(200)).body.meta.total, 0);
  await peer('patch', '/mock-exams/' + mock.id)
    .send({ title: 'Changed title' })
    .expect(404);
  await author('post', '/mock-exams/' + mock.id + '/publish').expect(403);
  await author('patch', '/mock-exams/' + mock.id + '/metadata')
    .send({ batches: [] })
    .expect(403);
  await author('get', '/admin/people?role=student').expect(403);
  await learner('post', '/mock-exams').send(draft).expect(403);
  const q = {
    subjectId: subject.id,
    createdBy: teacher.user.id,
    type: 'fill_blank',
    correctAnswer: ['2'],
  };
  const questions = await Question.create([
    { ...q, stem: 'One plus one?' },
    { ...q, stem: 'Ten minus eight?' },
  ]);
  await author('put', '/mock-exams/' + mock.id + '/paper')
    .send({
      markingScheme: 'paper',
      marksPerQuestion: 1,
      sections: [{ title: 'Maths', questions: [{ questionId: questions[0].id }] }],
    })
    .expect(200);
  await staff('put', '/admin/people/' + teacher.user.id + '/batches')
    .send({ names: ['Morning'] })
    .expect(200);
  await staff('put', '/admin/people/' + teacher.user.id + '/batches')
    .send({ names: ['Unknown'] })
    .expect(400);
  const person = (
    await staff('get', '/admin/people?role=teacher').expect(200)
  ).body.data.items.find((p) => p.id === teacher.user.id);
  assert.deepEqual(
    [person.subjects, person.batches, person.questions, person.mocks],
    [[subject.name], ['Morning'], 2, 1],
  );
  const records = '/admin/people/' + teacher.user.id + '/records';
  const [p1, p2] = await Promise.all(
    [1, 2].map((page) =>
      staff('get', records + '?kind=questions&limit=1&page=' + page).expect(200),
    ),
  );
  assert.equal(p1.body.data.total, 2);
  assert.notEqual(p1.body.data.items[0].id, p2.body.data.items[0].id);
  assert.equal(
    (await staff('get', records + '?kind=mocks').expect(200)).body.data.items[0].id,
    mock.id,
  );
  await MockExamEnrolment.create({ mockExamId: mock.id, studentId: student.user.id });
  const studentRecords = '/admin/people/' + student.user.id + '/records?kind=enrolments';
  assert.equal((await staff('get', studentRecords).expect(200)).body.data.items[0].score, null);
  for (const [index, score] of [8, 0].entries())
    await Result.create({
      studentId: student.user.id,
      mockExamId: mock.id,
      attemptId: new Types.ObjectId(),
      sourceType: 'mock_exam',
      score,
      maxScore: 10,
      gradedAt: new Date(Date.now() + index * 1000),
    });
  const row = (await staff('get', studentRecords).expect(200)).body.data.items[0];
  assert.deepEqual([row.title, row.score, row.maxScore], ['Fractions', 0, 10]);
  const member = (await staff('get', '/admin/people?role=student').expect(200)).body.data.items[0];
  assert.deepEqual(
    [member.classes, member.batch, member.enrolments],
    [[schoolClass.name], 'Morning', 1],
  );
  const teacherBatches = async () =>
    (await staff('get', '/admin/people?role=teacher').expect(200)).body.data.items.find(
      (record) => record.id === teacher.user.id,
    ).batches;
  await staff('post', '/batches').send({ name: 'Weekend' }).expect(201);
  const assignmentPath = '/batches/teachers?name=Weekend';
  const change = (assign, remove) => staff('put', assignmentPath).send({ assign, remove });
  await author('put', assignmentPath)
    .send({ assign: [teacher.user.id], remove: [] })
    .expect(403);
  await change([teacher.user.id, student.user.id], []).expect(400);
  assert.deepEqual((await staff('get', assignmentPath).expect(200)).body.data, []);
  await change([teacher.user.id, colleague.user.id], []).expect(200);
  assert.deepEqual((await teacherBatches()).sort(), ['Morning', 'Weekend']);
  await change([], [teacher.user.id]).expect(200);
  assert.deepEqual((await staff('get', assignmentPath).expect(200)).body.data, [colleague.user.id]);
  assert.deepEqual(await teacherBatches(), ['Morning']);
  await staff('patch', '/batches?name=Morning').send({ name: 'Evening' }).expect(200);
  assert.deepEqual(await teacherBatches(), ['Evening']);
  await staff('delete', '/batches?name=Evening').expect(204);
  assert.deepEqual(await teacherBatches(), []);
});
