import { Topic } from '#modules/topics/topic.model.js';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import request from 'supertest';

import { gradingProcessor } from '#jobs/processors/grading.processor.js';
import { Batch } from '#modules/batches/batch.model.js';
import { renameBatch, updateBatchTeachers } from '#modules/batches/batch.service.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Organisation } from '#modules/organisations/models.js';
import { billingSummary } from '#modules/organisations/billing.js';
import { Question } from '#modules/questions/question.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User } from '#modules/users/user.model.js';
import { createSubject, createUser } from './helpers/factories.js';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';
import {
  app,
  expectStatus,
  prefix,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

async function login(options) {
  const { user, email, password } = await createUser(options);
  const res = await request(app)
    .post(prefix + '/auth/login')
    .send({ email, password })
    .expect(200);
  return { user, headers: { authorization: 'Bearer ' + res.body.data.accessToken } };
}

describe('teacher mock exams', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  const mocks = prefix + '/mock-exams';
  let teacher, headers, math, course, question, draft;

  beforeEach(async () => {
    await resetState();
    math = await createSubject();
    course = await SchoolClass.create({ code: 'VIII', name: 'Class 8' });
    ({ user: teacher, headers } = await login({
      role: 'teacher',
      subjects: [math.id],
      classes: [course.id],
    }));
    await Batch.create([{ name: 'Morning' }, { name: 'Evening' }, { name: 'Weekend' }]);
    for (const name of ['Morning', 'Evening']) {
      await updateBatchTeachers(name, { assign: [teacher.id], remove: [] });
    }
    const topic=await Topic.create({subjectId:math.id,name:'Arithmetic',createdBy:teacher.id});
    question = await Question.create({
      primaryTopicId:topic.id,topicIds:[topic.id],
      subjectId: math.id,
      classIds: [course.id],
      type: 'fill_blank',
      stem: 'One plus one is ____.',
      correctAnswer: ['two'],
      createdBy: teacher.id,
    });
    draft = {
      title: 'Arithmetic practice',
      subjectIds: [math.id],
      subjectQuestionTargets: [{ subjectId: math.id, count: 1 }],
      classIds: [course.id],
      batches: ['Morning'],
      durationMinutes: 15,
    };
  });

  const create = (fields = {}) =>
    request(app)
      .post(mocks)
      .set(headers)
      .send({ ...draft, ...fields });
  async function buildPaper() {
    const mock = expectStatus(await create(), 201).body.data;
    const path = mocks + '/' + mock.id;
    const paper = {
      markingScheme: 'paper',
      marksPerQuestion: 1,
      sections: [{ title: 'Practice', questions: [{ questionId: question.id }] }],
    };
    expectStatus(
      await request(app)
        .put(path + '/paper')
        .set(headers)
        .send(paper),
      200,
    );
    return { path, id: mock.id };
  }

  function grade(mockExamId, studentId, score, day, extra = {}) {
    return Result.create({
      mockExamId,
      studentId,
      attemptId: new Types.ObjectId(),
      sourceType: 'mock_exam',
      score,
      maxScore: 10,
      correctCount: score,
      wrongCount: 10 - score,
      gradedAt: new Date(Date.UTC(2026, 0, day)),
      isPublished: true,
      ...extra,
    });
  }

  it('shows the score after grading without granting access to the general results API', async () => {
    const { id, path } = await buildPaper();
    await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(200);
    const student = await login({ role: 'student', batch: 'Morning' });
    const start = prefix + '/attempts/mock/' + id;
    await request(app)
      .post(start + '/enrol')
      .set(student.headers)
      .expect(201);
    const started = await request(app)
      .post(start + '/start')
      .set(student.headers)
      .expect(201);
    const attemptId = started.body.data.id;
    const attempt = prefix + '/attempts/' + attemptId;
    await request(app)
      .put(attempt + '/answers')
      .set(student.headers)
      .send({
        answers: [{ questionId: question.id, value: 'two' }],
        clientSavedAt: new Date().toISOString(),
      })
      .expect(202);
    await request(app)
      .post(attempt + '/submit')
      .set(student.headers)
      .send({})
      .expect(200);
    const results = () =>
      request(app)
        .get(path + '/results')
        .set(headers)
        .expect(200);
    assert.equal((await results()).body.data.total, 0);
    await gradingProcessor({ data: { attemptId } });
    const { batches, items } = (await results()).body.data;
    assert.equal(batches[0].average, 100);
    assert.equal(items[0].studentId, student.user.id);
    assert.equal(items[0].latest.correctCount, 1);
    assert.equal(items[0].latest.score, 1);
    await request(app)
      .get(attempt + '/result')
      .set(headers)
      .expect(403);
    await request(app)
      .get(prefix + '/users/' + student.user.id + '/attempt-history')
      .set(headers)
      .expect(403);
  });

  it('compares batches using one latest score per student and keeps retakes available', async () => {
    draft.batches = ['Morning', 'Evening'];
    const { id, path } = await buildPaper();
    const results = path + '/results';
    const report = (query = {}) => request(app).get(results).set(headers).query(query);
    await report().expect(404);
    await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(200);
    const empty = (await report().expect(200)).body.data;
    assert.equal(empty.total, 0);
    assert.equal(empty.batches[0].average, null);
    const { user: ann } = await createUser({
      role: 'student',
      fullName: 'Ann Rao',
      batch: 'Morning',
    });
    const { user: ben } = await createUser({
      role: 'student',
      fullName: 'Ben Sen',
      batch: 'Morning',
    });
    const { user: jay } = await createUser({
      role: 'student',
      fullName: 'Jay Singh',
      batch: 'Evening',
    });
    await createUser({ role: 'student', batch: 'Morning' });
    await grade(id, ann.id, 10, 1);
    await grade(id, ann.id, 6, 3, { wrongCount: 3, unansweredCount: 1 });
    await grade(id, ann.id, 1, 4, { isPublished: false });
    await grade(id, ben.id, 8, 2);
    await grade(id, jay.id, 0, 2);
    await grade(new Types.ObjectId(), ann.id, 9, 5);
    const data = (await report({ limit: 1 }).expect(200)).body.data;
    assert.deepEqual(data.batches, [
      { name: 'Morning', eligible: 3, graded: 2, attempts: 3, average: 70, highest: 80 },
      { name: 'Evening', eligible: 1, graded: 1, attempts: 1, average: 0, highest: 0 },
    ]);
    assert.equal(data.total, 3);
    assert.equal(data.items.length, 1);
    const [row] = data.items;
    assert.equal(row.fullName, ann.fullName);
    assert.equal(row.email, undefined);
    assert.equal(row.attempts, 2);
    assert.equal(row.best, 100);
    assert.equal(row.latest.percentage, 60);
    assert.equal(row.latest.unansweredCount, 1);
    assert.equal(row.latest.wrongCount, 3);
    const filtered = (await report({ batch: 'Morning', search: 'sen' }).expect(200)).body.data;
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].studentId, ben.id);
    assert.deepEqual(filtered.batches, data.batches);
    assert.equal(
      (await report({ batch: 'Evening', search: 'Ann' }).expect(200)).body.data.total,
      0,
    );
    const history = await request(app)
      .get(results + '/' + ann.id)
      .set(headers)
      .query({ page: 2, limit: 1 })
      .expect(200);
    assert.equal(history.body.data.total, 2);
    assert.equal(history.body.data.items[0].score, 10);
    await report({ batch: 'Weekend' }).expect(403);

    const download = (query) =>
      request(app)
        .get(results + '/export')
        .set(headers)
        .query(query);
    await download({}).expect(422);
    await download({ batch: 'Weekend' }).expect(403);
    const file = await download({ batch: 'Morning', search: 'Ann', limit: 1 }).expect(200);
    assert.match(file.headers['cache-control'], /no-store/);
    const { title, batch, items } = file.body.data;
    assert.equal(title, draft.title);
    assert.equal(batch, 'Morning');
    assert.deepEqual(
      items.map((item) => item.fullName),
      ['Ann Rao', 'Ben Sen'],
    );
    assert.equal(items[0].attempts, 2);
    assert.equal(items[0].best, 100);
    assert.equal(items[0].latest.percentage, 60);
    assert.equal(items[0].studentId, undefined);
    assert.equal(items[0].latest._id, undefined);
    assert.equal(items[0].email, undefined);
    const evening = (await download({ batch: 'Evening' }).expect(200)).body.data;
    assert.deepEqual(
      evening.items.map((item) => item.fullName),
      ['Jay Singh'],
    );
    assert.equal(evening.items[0].latest.percentage, 0);
  });

  it('limits reports and student history to the current author and eligible batch members', async () => {
    const { id, path } = await buildPaper();
    await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(200);
    const student = await login({ role: 'student', batch: 'Morning' });
    const other = await login({ role: 'teacher', subjects: [math.id] });
    await updateBatchTeachers('Morning', { assign: [other.user.id], remove: [] });
    const report = path + '/results';
    const history = report + '/' + student.user.id;
    const download = report + '/export?batch=Morning';
    await request(app)
      .get(report + '/export?batch=Evening')
      .set(headers)
      .expect(403);
    await grade(id, student.user.id, 8, 1);
    for (const url of [report, history, download]) {
      await request(app).get(url).set(other.headers).expect(404);
      await request(app).get(url).set(student.headers).expect(403);
    }
    const hidden = async () => {
      const result = await request(app).get(report).set(headers).expect(200);
      assert.equal(result.body.data.total, 0);
      assert.equal(result.body.data.batches[0].eligible, 0);
      const empty = await request(app).get(download).set(headers).expect(200);
      assert.deepEqual(empty.body.data.items, []);
      await request(app).get(history).set(headers).expect(404);
    };
    await User.updateOne({ _id: student.user.id }, { batch: 'Evening' });
    await hidden();
    await User.updateOne({ _id: student.user.id }, { batch: 'Morning' });
    await MockExam.updateOne({ _id: id }, { excludedStudentIds: [student.user.id] });
    await hidden();
    await MockExam.updateOne({ _id: id }, { excludedStudentIds: [] });
    await request(app).get(history).set(headers).expect(200);
    await User.updateOne({ _id: teacher.id }, { subjects: [] });
    await request(app).get(report).set(headers).expect(404);
    await request(app).get(download).set(headers).expect(404);
    await User.updateOne({ _id: teacher.id }, { subjects: [math.id] });
    await updateBatchTeachers('Morning', { assign: [], remove: [teacher.id] });
    for (const url of [report, history, download])
      await request(app).get(url).set(headers).expect(404);
  });

  it('offers assigned batches only and enforces subject, class and batch restrictions on drafts', async () => {
    const batches = await request(app)
      .get(prefix + '/profile/batches')
      .set(headers)
      .expect(200);
    assert.deepEqual(batches.body.data, ['Evening', 'Morning']);
    const science = await createSubject({ code: 'SCI', name: 'Science' });
    const other = await SchoolClass.create({ code: 'IX', name: 'Class 9' });
    await create({ batches: undefined }).expect(400);
    await create({ batches: [] }).expect(422);
    await create({ batches: ['Morning', 'Weekend'] }).expect(403);
    await create({ batches: [course.code] }).expect(403);
    await create({ classIds: [other.id] }).expect(403);
    const foreignSubject = {
      subjectIds: [science.id],
      subjectQuestionTargets: [{ subjectId: science.id, count: 1 }],
    };
    await create(foreignSubject).expect(403);
    const { path } = await buildPaper();
    const patch = (data) => request(app).patch(path).set(headers).send(data);
    await patch(foreignSubject).expect(403);
    await patch({ classIds: [other.id] }).expect(403);
    await patch({ batches: ['Weekend'] }).expect(403);
    const changed = await patch({ batches: ['Evening', 'Morning'] }).expect(200);
    assert.deepEqual(changed.body.data.organisationAudience, {
      batches: ['Evening', 'Morning'],
      classIds: [],
    });
  });

  it('counts first mock publications separately and keeps blocked drafts retryable', async () => {
    const limit = (value) =>
      Organisation.updateOne({ slug: 'test-school' }, { $set: { 'subscription.mockExamLimit': value } });
    const publish = (path) =>
      request(app).post(path + '/publish').set(headers).send({ audience: { mode: 'current' } });
    const first = await buildPaper();
    const second = await buildPaper();
    await limit(0);
    const blocked = await publish(first.path).expect(409);
    assert.equal(blocked.body.error.code, 'MOCK_EXAM_LIMIT_REACHED');
    assert.equal(await MockExamSnapshot.countDocuments({ mockExamId: first.id }), 0);
    await limit(1);
    expectStatus(await publish(first.path), 200);
    await publish(second.path).expect(409);
    const admin = await login({ role: 'admin' });
    await request(app).post(first.path + '/unpublish').set(admin.headers).expect(200);
    expectStatus(await publish(first.path), 200);
    const usage = await billingSummary();
    assert.equal(usage.mockExams, 1);
    assert.equal(usage.exams, 0);
    await limit(null);
    expectStatus(await publish(second.path), 200);
    assert.equal((await billingSummary()).mockExams, 2);
  });

  it('publishes only to the saved batches and leaves other students outside the mock', async () => {
    const { id, path } = await buildPaper();
    await renameBatch('Morning', 'Early');
    const audience = { mode: 'groups', batches: ['Early'], classIds: [], excludedStudentIds: [] };
    const publish = (value) =>
      request(app)
        .post(path + '/publish')
        .set(headers)
        .send({ audience: value });
    await publish({ mode: 'all' }).expect(403);
    await publish({ ...audience, batches: ['Weekend'] }).expect(403);
    await publish({ ...audience, classIds: [course.id] }).expect(403);
    await publish({ ...audience, excludedStudentIds: [teacher.id] }).expect(403);
    const result = expectStatus(await publish(audience), 200).body.data;
    assert.equal(result.status, 'published');
    assert.deepEqual(result.organisationAudience, { batches: ['Early'], classIds: [] });
    for (const batch of ['Early', 'Evening', 'Weekend']) {
      const student = await login({ role: 'student', batch, classes: [course.id] });
      const catalog = await request(app)
        .get(prefix + '/attempts/catalog')
        .set(student.headers)
        .expect(200);
      assert.equal(
        catalog.body.data.mocks.some((row) => row.id === id),
        batch === 'Early',
      );
      await request(app)
        .post(prefix + '/attempts/mock/' + id + '/enrol')
        .set(student.headers)
        .expect(batch === 'Early' ? 201 : 404);
    }
    await request(app)
      .post(path + '/unpublish')
      .set(headers)
      .expect(403);
    await request(app)
      .get(path + '/audience')
      .set(headers)
      .expect(403);
    await request(app)
      .post(mocks + '/audience-students')
      .set(headers)
      .send(audience)
      .expect(403);
    await request(app)
      .patch(path + '/metadata')
      .set(headers)
      .send({ batches: [] })
      .expect(403);
    await request(app)
      .patch(path + '/landing')
      .set(headers)
      .send({ listedOnLanding: true })
      .expect(403);
  });

  it('checks ownership and current assignments again on the same login', async () => {
    const { id, path } = await buildPaper();
    const other = await login({ role: 'teacher', subjects: [math.id], classes: [course.id] });
    await updateBatchTeachers('Morning', { assign: [other.user.id], remove: [] });
    const publish = (auth) =>
      request(app)
        .post(path + '/publish')
        .set(auth)
        .send({});
    await publish(other.headers).expect(404);
    await User.updateOne({ _id: teacher.id }, { subjects: [] });
    await publish(headers).expect(404);
    await User.updateOne({ _id: teacher.id }, { subjects: [math.id] });
    await updateBatchTeachers('Morning', { assign: [], remove: [teacher.id] });
    await publish(headers).expect(404);
    await request(app).get(path).set(headers).expect(404);
    const list = await request(app).get(mocks).set(headers).expect(200);
    assert.equal(list.body.data.length, 0);
    assert.equal((await MockExam.findById(id)).status, 'draft');
  });

  it('requires older drafts with no audience to be assigned before publishing', async () => {
    const { id, path } = await buildPaper();
    await MockExam.updateOne({ _id: id }, { 'organisationAudience.batches': [] });
    await request(app).get(path).set(headers).expect(200);
    await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(403);
    await request(app)
      .patch(path)
      .set(headers)
      .send({ batches: ['Morning'] })
      .expect(200);
    await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(200);
    await MockExam.updateOne({ _id: id }, { 'organisationAudience.batches': [] });
    await request(app).get(path).set(headers).expect(404);
  });

  it('hides a question moved to an unassigned subject and blocks publication', async () => {
    const { path } = await buildPaper();
    const science = await createSubject({ code: 'SCI', name: 'Science' });
    await Question.updateOne({ _id: question.id }, { subjectId: science.id });
    const details = await request(app).get(path).set(headers).expect(200);
    assert.equal(details.body.data.sections[0].questions[0].question, null);
    assert.equal(details.body.data.readiness.ready, false);
    await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(400);
  });

  it('allows a batch without a class filter and preserves existing student exclusions', async () => {
    const student = await login({ role: 'student', batch: 'Morning' });
    const { id, path } = await buildPaper();
    await request(app).patch(path).set(headers).send({ classIds: [] }).expect(200);
    await MockExam.updateOne({ _id: id }, { excludedStudentIds: [student.user.id] });
    const published = await request(app)
      .post(path + '/publish')
      .set(headers)
      .expect(200);
    assert.equal(published.body.data.excludedStudentIds, undefined);
    await request(app)
      .post(prefix + '/attempts/mock/' + id + '/enrol')
      .set(student.headers)
      .expect(404);
  });
});
