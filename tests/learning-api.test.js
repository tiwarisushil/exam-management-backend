import { User } from '#modules/users/user.model.js';
import { Batch } from '#modules/batches/batch.model.js';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import request from 'supertest';
import { before, after, it } from './helpers/tenant.js';
import { app, prefix, setupTestEnv, teardownTestEnv } from './helpers/test-env.js';
import { createUser, createSubject } from './helpers/factories.js';
import { Topic } from '#modules/topics/topic.model.js';
import { Question } from '#modules/questions/question.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { Result } from '#modules/reports/result.model.js';
import { LearningAttempt, Performance, rebuild } from '#modules/learning/performance.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { buildMockSnapshot } from '#modules/mock-exams/mock-exam-publish.service.js';
import { loadQuestionSubjectSnapshots } from '#modules/exams/paper-questions.service.js';
import { withOrganisation } from '#modules/organisations/context.js';
before(setupTestEnv);
after(teardownTestEnv);

it('preserves a published mock snapshot, replaces performance rows and gates student and teacher reads', async () => {
  const subject = await createSubject();
  const classId = new Types.ObjectId();
  const student = await createUser({ role: 'student', classes: [classId] });
  const teacher = await createUser({ role: 'teacher', subjects: [subject.id] });
  const topic = await Topic.create({
    subjectId: subject.id,
    createdBy: teacher.user.id,
    name: 'Algebra',
  });
  const q = await Question.create({
    subjectId: subject.id,
    topicIds: [topic.id],
    primaryTopicId: topic.id,
    classIds: [classId],
    type: 'fill_blank',
    stem: '2 + 2',
    correctAnswer: ['4'],
    createdBy: teacher.user.id,
  });
  const targets = [{ subjectId: subject._id, topicId: topic._id, questionCount: 1 }];
  const sectionId = new Types.ObjectId();
  const mock = await MockExam.create({
    title: 'Teacher-assigned mock',
    subjectIds: [subject.id],
    durationMinutes: 2,
    snapshotVersion: 1,
    status: 'published',
    publishedAt: new Date(),
    totalMarks: 1,
    sections: [{ _id: sectionId, title: 'Section A', marksPerQuestion: 1 }],
    questions: [{ questionId: q.id, sectionId, order: 0 }],
    createdBy: teacher.user.id,
  });
  const { id } = mock;
  const snapshot = await MockExamSnapshot.create({
    ...buildMockSnapshot(mock, [q], await loadQuestionSubjectSnapshots([q])),
    mockExamId: id,
    version: 1,
    markingScheme: mock.markingScheme,
    durationMinutes: mock.durationMinutes,
    settings: mock.settings.toObject(),
    publishedBy: teacher.user.id,
  });
  assert.equal(snapshot.paper[0].topicName, 'Algebra');
  await Topic.updateOne({ _id: topic.id }, { $set: { name: 'Renamed' } });
  const now = new Date();
  const batch = await Batch.create({ name: 'Group A' });
  const attempt = await ExamAttempt.create({
    batchIds: [batch.id],
    classIds: [classId],
    mockExamId: id,
    studentId: student.user.id,
    sourceType: 'mock_exam',
    startAt: now,
    serverEndAt: now,
    submittedAt: now,
    gradedAt: now,
    status: 'graded',
    score: 1,
    maxScore: 1,
    snapshotVersion: 1,
    shuffleSeed: 'test',
  });
  await AttemptAnswer.create({
    attemptId: attempt.id,
    examId: id,
    questionId: q.id,
    savedAt: now,
    answer: '4',
    isCorrect: true,
    awardedMarks: 1,
  });
  await rebuild(attempt);
  await rebuild(attempt);
  assert.equal(await Performance.countDocuments(), 1);
  assert.equal((await Performance.findOne()).topicName, 'Algebra');
  assert.equal(
    await withOrganisation(new Types.ObjectId(), async () => Performance.countDocuments()),
    0,
  );
  const token = async ({ email, password }) =>
    (
      await request(app)
        .post(prefix + '/auth/login')
        .send({ email, password })
        .expect(200)
    ).body.data.accessToken;
  const auth = 'Bearer ' + (await token(student));
  const read = () =>
    request(app)
      .get(prefix + '/analytics/me/learning?paperKind=mock_exam')
      .set('Authorization', auth)
      .expect(200);
  assert.equal((await read()).body.data.overview.totalQuestions, 0);
  await Result.create({
    attemptId: attempt.id,
    studentId: student.user.id,
    mockExamId: id,
    sourceType: 'mock_exam',
    score: 1,
    maxScore: 1,
    gradedAt: now,
    isPublished: true,
  });
  assert.equal((await read()).body.data.overview.totalQuestions, 1);
  const readInsights = () =>
    request(app)
      .get(prefix + '/insights/me?kind=mock')
      .set('Authorization', auth)
      .expect(200);
  const projected = (await readInsights()).body.data;
  await LearningAttempt.deleteOne({ attemptId: attempt.id });
  const recovered = (await readInsights()).body.data;
  assert.equal(recovered.summary.attempts, 1);
  assert.deepEqual(recovered.subjects, projected.subjects);
  assert.deepEqual(recovered.topicPerformance, projected.topicPerformance);
  assert.equal(recovered.topicPerformance[0].name, 'Algebra');
  assert.equal(await LearningAttempt.countDocuments({ attemptId: attempt.id }), 0);
  await Result.updateOne({ attemptId: attempt.id }, { $set: { isPublished: false } });
  assert.deepEqual((await readInsights()).body.data.topicPerformance, []);
  await Result.updateOne({ attemptId: attempt.id }, { $set: { isPublished: true } });
  await rebuild(attempt);
  await request(app)
    .get(prefix + '/analytics/heatmap')
    .set('Authorization', auth)
    .expect(403);
  const teacherRes = await request(app)
    .get(prefix + '/analytics/heatmap?paperKind=mock_exam')
    .set('Authorization', 'Bearer ' + (await token(teacher)))
    .expect(200);
  assert.equal(teacherRes.body.data.overview.totalQuestions, 0);
  await User.updateOne({ _id: teacher.user.id }, { $set: { teacherBatchIds: [batch.id] } });
  const header = 'Bearer ' + (await token(teacher));
  const paperResults = async () => {
    const response = await request(app)
      .get(prefix + '/insights/papers/mock/' + id)
      .set('Authorization', header)
      .expect(200);
    return response.body.data.students[0].bySubject;
  };
  const expected = { [subject.id]: { right: 1, wrong: 0, total: 1 } };
  assert.deepEqual(await paperResults(), expected);
  await Performance.deleteMany({ attemptId: attempt.id });
  assert.deepEqual(await paperResults(), expected);
  await rebuild(attempt);
  const report = await request(app)
    .get(prefix + '/analytics/batches/' + batch.id + '/learning?paperKind=mock_exam')
    .set('Authorization', header)
    .expect(200);
  assert.equal(report.body.data.overview.totalQuestions, 1);
  const action = await request(app)
    .post(prefix + '/analytics/review')
    .set('Authorization', header)
    .send({ action: 'acknowledged', topicId: topic.id, batchId: batch.id, paperKind: 'mock_exam' })
    .expect(200);
  assert.equal(action.body.data.curriculum.find((r) => r.level === 'topic').review, 'acknowledged');
  await request(app)
    .post(prefix + '/analytics/me/practice')
    .set('Authorization', auth)
    .send({ count: 1, paperKind: 'mock_exam' })
    .expect(404);
  const blueprint = { studentId: student.user.id, count: 1, paperKind: 'mock_exam' };
  await request(app)
    .post(prefix + '/analytics/recommended-blueprint')
    .set('Authorization', auth)
    .send(blueprint)
    .expect(403);
  const recommendation = await request(app)
    .post(prefix + '/analytics/recommended-blueprint')
    .set('Authorization', header)
    .send(blueprint)
    .expect(200);
  assert.equal(recommendation.body.data.targets[0].topicId, topic.id);
  const moderator = await createUser({ role: 'moderator' });
  const staff = 'Bearer ' + (await token(moderator));
  const start = Date.now() + 86400000;
  const draft = await request(app)
    .post(prefix + '/exams')
    .set('Authorization', staff)
    .send({
      title: 'Mathematics test',
      subjectIds: [subject.id],
      subjectQuestionTargets: [{ subjectId: subject.id, count: 1 }],
      durationMinutes: 10,
      scheduleStart: new Date(start),
      scheduleEnd: new Date(start + 3600000),
    })
    .expect(201);
  const url = prefix + '/exams/' + draft.body.data.id + '/paper/coverage-preview';
  const draw = await request(app)
    .post(url)
    .set('Authorization', staff)
    .send({ difficulties: ['medium'], curriculumTargets: targets, generate: true })
    .expect(200);
  assert.equal(draw.body.data.questions[0].id, q.id);
  assert.equal(draw.body.data.questions[0].correctAnswer, undefined);
  const saveBlueprint = async (questionCount) => {
    const saved = await request(app)
      .put(prefix + '/exams/' + draft.body.data.id + '/paper')
      .set('Authorization', staff)
      .send({
        markingScheme: 'paper',
        marksPerQuestion: 1,
        sections: [{ title: 'Section A', questionLimit: 1, questions: [{ questionId: q.id }] }],
        curriculumTargets: [{ ...targets[0], questionCount }],
      })
      .expect(200);
    return saved.body.data.readiness.checks.find((check) => check.code === 'CURRICULUM_READY');
  };
  assert.equal((await saveBlueprint(2)).passed, false);
  assert.equal((await saveBlueprint(1)).passed, true);
  await request(app)
    .post(url)
    .set('Authorization', staff)
    .send({ difficulties: ['hard'], curriculumTargets: targets, generate: true })
    .expect(422);

  const filtered = async (mode) => {
    const res = await request(app)
      .get(prefix + '/insights/papers/mock/' + id)
      .query({ attempt: mode, batchId: batch.id })
      .set('Authorization', header)
      .expect(200);
    return res.body.data;
  };
  for (const mode of ['first', 'latest', 'best', 'all']) {
    const single = await filtered(mode);
    assert.equal(single.students.length, 1);
    assert.equal(single.students[0].attemptId, attempt.id);
    assert.equal(single.students[0].attemptNumber, 1);
    assert.equal(single.students[0].percent, 100);
    assert.deepEqual(single.students[0].bySubject, expected);
  }

  const retake = await ExamAttempt.create({
    ...attempt.toObject(), _id: new Types.ObjectId(), startAt: new Date(+now + 1000), score: 0,
  });
  await Result.create({
    studentId: student.user.id, mockExamId: id, sourceType: 'mock_exam', attemptId: retake.id,
    score: 0, maxScore: 1, gradedAt: now, wrongCount: 1, isPublished: true,
  });
  await AttemptAnswer.create({
    attemptId: retake.id, examId: id, questionId: q.id, savedAt: now,
    answer: '5', isCorrect: false, awardedMarks: 0, outcome: 'incorrect',
  });
  assert.equal((await filtered('first')).students[0].attemptId, attempt.id);
  assert.equal((await filtered('latest')).students[0].attemptId, retake.id);
  assert.equal((await filtered('best')).students[0].attemptId, attempt.id);
  const all = await filtered('all');
  assert.equal(all.summary.average, 50);
  assert.equal(all.students[1].percent, 0);
  assert.equal(all.students[1].wrong, 1);
  assert.equal(all.summary.students, 1);
  assert.equal(all.funnel.graded, 1);
  assert.equal(all.questions[0].responses, 2);
  assert.deepEqual(all.students.map((row) => row.bySubject[subject.id]), [
    { right: 1, wrong: 0, total: 1 },
    { right: 0, wrong: 1, total: 1 },
  ]);
});
