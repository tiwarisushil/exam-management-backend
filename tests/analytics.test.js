import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import request from 'supertest';
import { before, after, it, fixtureId } from './helpers/tenant.js';
import {
  app,
  prefix,
  resetState,
  root,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';
import { createUser, PASSWORDS } from './helpers/factories.js';
import { Organisation, PlatformAdmin } from '#modules/organisations/models.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { withPlatformScope } from '#modules/organisations/platform-scope.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { PlatformQuestion, Question } from '#modules/questions/question.model.js';
import { Result } from '#modules/reports/result.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { hashPassword } from '#utils/password.js';

before(setupTestEnv);
after(teardownTestEnv);

it('scopes analytics, reports platform totals, and supports platform admin drill-downs', async () => {
  const admin = await createUser();
  const student = await createUser({ role: 'student' });
  const mockExamId = new Types.ObjectId();
  const now = new Date();
  const day = 86_400_000;
  const base = {
    studentId: student.user._id,
    startAt: now,
    serverEndAt: now,
    snapshotVersion: 1,
    shuffleSeed: 'analytics',
  };
  const graded = await ExamAttempt.create({
    ...base,
    examId: new Types.ObjectId(),
    status: 'graded',
  });
  await ExamAttempt.create({
    ...base,
    mockExamId,
    sourceType: 'mock_exam',
    status: 'submitted',
    integrityWarningCount: 2,
  });
  await ExamAttempt.create({ ...base, mockExamId, sourceType: 'mock_exam' });
  await Result.create({
    examId: graded.examId,
    attemptId: graded.id,
    studentId: graded.studentId,
    score: 7,
    maxScore: 10,
    gradedAt: now,
  });
  const { subscription } = await Organisation.findById(fixtureId);
  const other = await Organisation.create({
    slug: 'other-school',
    name: 'Other School',
    subscription,
  });
  const foreign = await withOrganisation(other.id, () => createUser({ role: 'student' }));
  const mockPaper = { title: 'Mock paper', durationMinutes: 30, createdBy: admin.user._id };
  const localMock = await MockExam.create(mockPaper);
  await withOrganisation(other.id, () =>
    MockExam.create([mockPaper, { ...mockPaper, createdAt: new Date(+now - 91 * day) }]),
  );
  const examPaper = {
    title: 'Scheduled paper',
    durationMinutes: 30,
    scheduleStart: new Date(+now - 3_600_000),
    scheduleEnd: now,
    createdBy: admin.user._id,
  };
  await Exam.create([
    {
      ...examPaper,
      status: 'published',
      scheduleStart: new Date(+examPaper.scheduleStart - 7 * day),
      scheduleEnd: new Date(+now - 7 * day),
    },
    { ...examPaper, firstPublishedAt: examPaper.scheduleStart },
    { ...examPaper, status: 'published', scheduleEnd: new Date(+now + 3_600_000) },
  ]);
  await Promise.all([createUser({ role: 'teacher' }), createUser({ role: 'moderator' })]);
  const question = {
    type: 'fill_blank',
    stem: 'Example question',
    correctAnswer: ['test'],
    createdBy: admin.user._id,
  };
  const localSubject = await Subject.create({ code: 'ENG', name: 'English' });
  await Question.create({ ...question, subjectId: localSubject._id });
  const localClass = await SchoolClass.create({ code: 'C10', name: 'Class 10' });
  await SchoolClass.create({ code: 'C11', name: 'Class 11' });
  const localBoard = await Board.create({ code: 'STATE', name: 'State Board' });
  student.user.academicProfile = { boardId: localBoard._id };
  await student.user.save();
  await withOrganisation(other.id, () =>
    SchoolClass.create({ code: 'FOREIGN', name: 'Foreign class' }),
  );
  await createUser({ role: 'student', classes: [localClass._id], batch: 'C10' });
  const firstAttemptAt = new Date(+now - day);
  const enrolledAt = new Date(+now - 2 * day);
  const individual = await withPlatformScope(async () => {
    const { user } = await createUser({ role: 'individual' });
    const [board, course, subject, mock] = await Promise.all([
      Board.create({ code: 'CBSE', name: 'CBSE' }),
      SchoolClass.create({ code: '10', name: 'Class 10' }),
      Subject.create({ code: 'MATH', name: 'Mathematics', organisationIds: [fixtureId] }),
      MockExam.create(mockPaper),
    ]);
    user.academicProfile = { boardId: board._id, classId: course._id };
    await user.save();
    await Promise.all([
      Topic.create({ name: 'Algebra', subjectId: subject._id, createdBy: admin.user._id }),
      PlatformQuestion.create([
        { ...question, subjectId: subject._id },
        { ...question, subjectId: subject._id, deletedAt: now },
      ]),
      MockExam.create({ ...mockPaper, ownerId: user._id }),
      MockExam.create([
        { ...mockPaper, status: 'archived', createdAt: new Date(+now - 91 * day) },
        { ...mockPaper, deletedAt: now },
      ]),
      MockExamEnrolment.create({ studentId: user._id, mockExamId: mock._id, enrolledAt }),
      ExamAttempt.create([
        {
          ...base,
          studentId: user._id,
          mockExamId: mock._id,
          sourceType: 'mock_exam',
          status: 'submitted',
          submittedAt: now,
          integrityWarningCount: 3,
        },
        {
          ...base,
          studentId: user._id,
          mockExamId: mock._id,
          sourceType: 'mock_exam',
          startAt: firstAttemptAt,
        },
      ]),
    ]);
    return user;
  });

  async function token(path, credentials) {
    const { email, password } = credentials;
    return (await request(app).post(path).send({ email, password }).expect(200)).body.data
      .accessToken;
  }
  const adminToken = await token(prefix + '/auth/login', admin);
  const learnerToken = await token(prefix + '/auth/login', student);
  const path = prefix + '/admin/analytics';
  const read = (query) =>
    request(app)
      .get(path)
      .query(query)
      .set('Authorization', 'Bearer ' + adminToken);
  await request(app)
    .get(path)
    .set('Authorization', 'Bearer ' + learnerToken)
    .expect(403);
  await read({ days: 14 }).expect(422);
  await read({ view: 'students', id: foreign.user.id }).expect(404);
  const { data } = (await read({ days: 7 }).expect(200)).body;
  const expectedStart = new Date(now);
  expectedStart.setUTCHours(0, 0, 0, 0);
  expectedStart.setUTCDate(expectedStart.getUTCDate() - 6);
  assert.equal(data.periodStart, expectedStart.toISOString());
  const { exams: schedule } = (
    await request(app)
      .get(prefix + '/admin/overview')
      .set('Authorization', 'Bearer ' + adminToken)
      .expect(200)
  ).body.data;
  assert.deepEqual(
    schedule.openNow.map((exam) => exam.scheduleEnd),
    [new Date(+now + 3_600_000).toISOString()],
  );
  assert.equal(schedule.upcoming.length, 0);
  assert.deepEqual([data.questions, data.mocks, data.exams, data.learners], [1, 1, 3, 2]);
  assert.deepEqual(
    data.classes.map(({ code, studentCount }) => [code, studentCount]),
    [
      ['C10', 1],
      ['C11', 0],
    ],
  );
  assert.deepEqual(
    data.batches.map(({ name, studentCount }) => [name, studentCount]),
    [['BATCH-A', 1]],
  );
  assert.deepEqual(
    data.boards.map(({ name, studentCount }) => [name, studentCount]),
    [['State Board', 1]],
  );
  assert.equal(data.unassignedBoards, 1);
  assert.equal(data.unassignedClasses, 1);
  assert.ok(data.subjects.some(({ name }) => name === 'English'));
  const mockListForOrg = (await read({ view: 'exams', source: 'mock_exam' }).expect(200)).body.data;
  assert.deepEqual(
    mockListForOrg.items.map(({ _id }) => _id),
    [localMock.id],
  );
  await read({ view: 'exams', source: 'mock_exam', id: localMock.id }).expect(200);
  const scheduledExams = (await read({ view: 'exams', source: 'exam' }).expect(200)).body.data;
  assert.equal(scheduledExams.total, 3);
  await read({ view: 'exams', source: 'exam', id: scheduledExams.items[0]._id }).expect(200);
  assert.equal(data.attempts.uniqueLearners, 1);
  assert.equal(
    data.attempts.status.reduce((total, row) => total + row.attempts, 0),
    3,
  );
  assert.equal(data.results.average, 70);
  assert.equal(data.results.published, 0);
  const first = (await read({ view: 'students', id: student.user.id, limit: 1 }).expect(200)).body
    .data;
  const second = (
    await read({ view: 'students', id: student.user.id, limit: 1, page: 2 }).expect(200)
  ).body.data;
  assert.equal(first.total, 3);
  assert.equal(first.items.length, 1);
  assert.notEqual(first.items[0].attemptId, second.items[0].attemptId);
  assert.equal(first.scoreTrend[0].count, 70);
  const mock = (await read({ source: 'mock_exam', batch: 'BATCH-A' }).expect(200)).body.data;
  assert.equal(mock.attempts.status[0].attempts, 2);
  assert.equal(mock.attempts.status[0].completed, 1);
  assert.equal(mock.attempts.status[0].warnings, 2);
  assert.equal(mock.results.average, null);
  const empty = (await read({ batch: 'unknown' }).expect(200)).body.data;
  assert.equal(empty.attempts.uniqueLearners, 0);
  const platformPath = root + '/platform/analytics/dashboard';
  await request(app)
    .get(platformPath)
    .set('Authorization', 'Bearer ' + adminToken)
    .expect(403);
  const email = 'platform-analytics@example.test';
  await PlatformAdmin.create({ email, passwordHash: await hashPassword(PASSWORDS.valid) });
  const platformToken = await token(root + '/platform/login', { email, password: PASSWORDS.valid });
  const platformRead = (query) =>
    request(app)
      .get(platformPath)
      .query(query)
      .set('Authorization', 'Bearer ' + platformToken);
  const platform = (await platformRead({}).expect(200)).body.data;
  assert.deepEqual(Object.keys(platform).sort(), ['coverage', 'growth', 'participation', 'totals']);
  for (const cohort of Object.values(platform.participation)) {
    assert.equal(cohort.enrolled, 1);
    assert.equal(cohort.started, 1);
    assert.equal(cohort.submitted, 1);
    assert.equal(cohort.papers.length, 1);
    const [paper] = cohort.papers;
    assert.deepEqual([paper.enrolled, paper.started, paper.submitted], [1, 1, 1]);
  }
  assert.ok(!JSON.stringify(platform).includes(student.email));
  assert.ok(!JSON.stringify(platform).includes(individual.email));
  const mockList = await request(app)
    .get(root + '/platform/learning/mock-exams')
    .set('Authorization', 'Bearer ' + platformToken)
    .expect(200);
  assert.equal(platform.totals.mocks, mockList.body.meta.total);
  assert.deepEqual(platform.totals, {
    mocks: 2,
    questions: 1,
    subjects: 1,
    topics: 1,
    boards: 1,
    classes: 1,
    organisations: 2,
    individuals: 1,
  });
  assert.equal(platform.growth.days, 90);
  for (const [key, total] of Object.entries({
    mocks: 1,
    questions: 1,
    organisations: 2,
    individuals: 1,
  })) {
    assert.equal(
      platform.growth[key].reduce((sum, row) => sum + row.count, 0),
      total,
    );
  }

  const organisations = (await platformRead({ view: 'organisations', limit: 1 }).expect(200)).body
    .data;
  const nextOrganisations = (
    await platformRead({ view: 'organisations', limit: 1, page: 2 }).expect(200)
  ).body.data;
  assert.equal(organisations.total, 2);
  assert.equal(organisations.items.length, 1);
  assert.equal(nextOrganisations.items.length, 1);
  assert.deepEqual(Object.keys(organisations.items[0]).sort(), ['_id', 'name']);
  assert.notEqual(organisations.items[0]._id, nextOrganisations.items[0]._id);
  const managedOrganisations = await request(app)
    .get(root + '/platform/organisations')
    .query({ search: 'Test School' })
    .set('Authorization', 'Bearer ' + platformToken)
    .expect(200);
  assert.deepEqual(
    managedOrganisations.body.data.map((row) => row._id),
    [fixtureId],
  );
  const matched = (await platformRead({ view: 'organisations', search: 'oTHER' }).expect(200)).body
    .data;
  assert.deepEqual(
    matched.items.map((row) => row.name),
    ['Other School'],
  );
  const unmatched = (await platformRead({ view: 'organisations', search: '.*' }).expect(200)).body
    .data;
  assert.equal(unmatched.total, 0);
  await platformRead({ id: fixtureId }).expect(422);

  const orgDetails = (await platformRead({ view: 'organisations', id: fixtureId }).expect(200)).body
    .data;
  assert.equal(orgDetails.organisation.name, 'Test School');
  assert.deepEqual(orgDetails.totals, {
    mocks: 1,
    exams: 3,
    examsHeld: 1,
    students: 2,
    teachers: 1,
    moderators: 1,
    questions: 1,
    subjects: 2,
  });
  assert.equal(orgDetails.examActivity.weeks, 12);
  assert.equal(new Date(orgDetails.examActivity.start).getUTCDay(), 1);
  assert.equal(orgDetails.examActivity.created[0].count, 3);
  assert.equal(orgDetails.examActivity.held[0].count, 1);
  assert.equal(
    +new Date(orgDetails.examActivity.created[0]._id) -
      +new Date(orgDetails.examActivity.held[0]._id),
    7 * day,
  );
  await platformRead({ view: 'organisations', id: localMock.id }).expect(404);

  const directory = (
    await platformRead({ view: 'individuals', search: 'individual', limit: 1 }).expect(200)
  ).body.data;
  assert.equal(directory.total, 1);
  assert.equal(directory.items[0]._id, individual.id);
  const managedIndividuals = await request(app)
    .get(root + '/platform/learning/accounts')
    .query({ search: 'INDIVIDUAL' })
    .set('Authorization', 'Bearer ' + platformToken)
    .expect(200);
  assert.deepEqual(
    managedIndividuals.body.data.map((row) => row._id),
    [individual.id],
  );
  const unmatchedIndividuals = await request(app)
    .get(root + '/platform/learning/accounts')
    .query({ search: '.*' })
    .set('Authorization', 'Bearer ' + platformToken)
    .expect(200);
  assert.equal(unmatchedIndividuals.body.meta.total, 0);
  const details = (await platformRead({ view: 'individuals', id: individual.id }).expect(200)).body
    .data;
  assert.equal(details.individual.fullName, individual.fullName);
  assert.equal(details.individual.email, individual.email);
  assert.equal(details.individual.board, 'CBSE');
  assert.equal(details.individual.course, 'Class 10');
  assert.ok(!Object.hasOwn(details.individual, 'passwordHash'));
  assert.deepEqual(details.totals, { mocksEnrolled: 1, mocksAttempted: 1 });
  assert.deepEqual(
    details.activity.map(({ type, at, title }) => [type, at, title]),
    [
      ['first_attempt', firstAttemptAt.toISOString(), mockPaper.title],
      ['enrolled', enrolledAt.toISOString(), mockPaper.title],
    ],
  );
  await platformRead({ view: 'individuals', id: student.user.id }).expect(404);

  await withPlatformScope(async () => {
    const subject = await Subject.findOne({ code: 'MATH' });
    const algebra = await Topic.findOne({ name: 'Algebra' });
    const [geometry, calculus] = await Topic.create(
      ['Geometry', 'Calculus'].map((name) => ({
        name,
        subjectId: subject._id,
        createdBy: admin.user._id,
      })),
    );
    await Subject.create({ code: 'NONE', name: 'No topics' });
    await PlatformQuestion.create([
      { ...question, subjectId: subject._id, topicIds: [algebra._id, geometry._id] },
      { ...question, subjectId: subject._id, topicIds: [algebra._id] },
      { ...question, subjectId: subject._id, topicIds: [calculus._id], deletedAt: now },
      { ...question, subjectId: subject._id, topicIds: [calculus._id], isActive: false },
    ]);
    const [paper, personal, recycled] = await Promise.all([
      MockExam.findOne({ status: 'archived' }),
      MockExam.findOne({ ownerId: individual._id }),
      MockExam.findOne({ deletedAt: now }).setOptions({ includeDeleted: true }),
    ]);
    const midnight = new Date(now).setUTCHours(0, 0, 0, 0);
    for (const date of [
      midnight - 29 * day,
      midnight - 29 * day - 1,
      midnight - 89 * day,
      midnight - 89 * day - 1,
      +now + day,
    ]) {
      await MockExamEnrolment.create({
        mockExamId: paper._id,
        studentId: new Types.ObjectId(),
        enrolledAt: new Date(date),
      });
    }
    for (const mockExamId of [personal._id, recycled._id, localMock._id]) {
      await MockExamEnrolment.create({ mockExamId, studentId: individual._id, enrolledAt: now });
    }
  });
  const updated = (await platformRead({}).expect(200)).body.data;
  assert.equal(updated.participation[30].enrolled, 2);
  assert.equal(updated.participation[90].enrolled, 4);
  assert.equal(updated.participation[90].papers[0].enrolled, 3);
  assert.deepEqual(
    updated.coverage.map(({ name, topics, covered, uncovered }) => [
      name,
      topics,
      covered,
      uncovered,
    ]),
    [
      ['Mathematics', 3, 2, 1],
      ['No topics', 0, 0, 0],
    ],
  );
  for (const { href, name } of updated.coverage) {
    const subject = await withPlatformScope(() => Subject.findOne({ name }).exec());
    assert.equal(href, '/question-bank?subjectId=' + subject.id);
    const questions = await request(app)
      .get(root + '/platform/learning/questions' + new URL(href, 'http://localhost').search)
      .set('Authorization', 'Bearer ' + platformToken)
      .expect(200);
    if (name === 'No topics') assert.equal(questions.body.data.length, 0);
    else assert.ok(questions.body.data.length > 0);
    for (const question of questions.body.data) assert.equal(question.subjectId.id, subject.id);
  }

  await withPlatformScope(async () => {
    const papers = await MockExam.create(
      Array.from({ length: 6 }, (_, index) => ({ ...mockPaper, title: 'Practice ' + index })),
    );
    await MockExamEnrolment.create(
      papers.map(({ _id }) => ({
        studentId: individual._id,
        mockExamId: _id,
        enrolledAt,
      })),
    );
    await ExamAttempt.create([
      { ...base, sourceType: 'mock_exam', studentId: individual._id, mockExamId: papers[0]._id },
      {
        ...base,
        sourceType: 'mock_exam',
        studentId: individual._id,
        mockExamId: papers[1]._id,
        status: 'graded',
        submittedAt: now,
      },
    ]);
  });
  const ranked = (await platformRead({}).expect(200)).body.data.participation[90];
  assert.deepEqual([ranked.enrolled, ranked.started, ranked.submitted], [10, 3, 2]);
  assert.equal(ranked.papers.length, 5);
  assert.equal(ranked.papers[0].enrolled, 3);

  const resultsId = details.activity[0].mockExamId;
  const readResults = (days) => platformRead({ view: 'mock-results', id: resultsId, days });
  assert.equal(
    platform.participation[30].papers[0].href,
    '/analytics/mocks/' + resultsId + '/results?days=30',
  );
  const { items } = (await readResults(30).expect(200)).body.data;
  assert.equal(items.length, 1);
  assert.equal(items[0].name, individual.fullName);
  assert.equal(items[0].status, 'submitted');
  const subjectId = new Types.ObjectId();
  await withPlatformScope(async () => {
    const paper = [1, 2, 3].map((order) => ({
      questionId: new Types.ObjectId(),
      subjectId,
      subjectName: 'Algebra',
      sectionId: subjectId,
      order,
      type: 'fill_blank',
      marks: 1,
    }));
    await MockExamSnapshot.create({
      mockExamId: resultsId,
      version: 1,
      markingScheme: 'question',
      paper,
      totalMarks: 3,
      durationMinutes: 30,
      publishedBy: individual._id,
    });
    await ExamAttempt.updateOne({ _id: items[0]._id }, { status: 'graded' });
    await AttemptAnswer.create(
      paper.slice(0, 2).map(({ questionId }, index) => ({
        attemptId: items[0]._id,
        examId: resultsId,
        questionId,
        savedAt: now,
        isCorrect: index === 0,
      })),
    );
    await MockExamEnrolment.updateOne(
      { mockExamId: resultsId, studentId: individual._id },
      { enrolledAt: new Date(+now - 45 * day) },
    );
  });
  assert.equal((await readResults(30).expect(200)).body.data.total, 0);
  const report = (await readResults(90).expect(200)).body.data;
  assert.equal(report.total, 1);
  assert.deepEqual(report.subjects, [{ id: String(subjectId), name: 'Algebra' }]);
  assert.deepEqual(report.items[0].bySubject[subjectId], { right: 1, wrong: 1, total: 3 });
  await platformRead({ view: 'mock-results', id: localMock.id }).expect(404);
  const activityQuery = { view: 'individuals', id: individual.id, mockExamId: resultsId };
  const otherLearner = await withPlatformScope(async () => {
    const { user } = await createUser({ role: 'individual' });
    await MockExamEnrolment.create({ studentId: user._id, mockExamId: resultsId, enrolledAt: now });
    return user;
  });
  const enrolledOnly = (await platformRead({ ...activityQuery, id: otherLearner.id }).expect(200))
    .body.data;
  assert.equal(enrolledOnly.enrolledAt, now.toISOString());
  assert.equal(enrolledOnly.attempt, null);
  await withPlatformScope(() =>
    ExamAttempt.create({
      ...base,
      sourceType: 'mock_exam',
      studentId: otherLearner._id,
      mockExamId: resultsId,
    }),
  );
  const firstMock = (await platformRead(activityQuery).expect(200)).body.data;
  assert.equal(firstMock.attempt.status, 'in_progress');
  assert.equal(firstMock.result, null);
  await withPlatformScope(() =>
    Result.create({
      sourceType: 'mock_exam',
      mockExamId: resultsId,
      studentId: individual._id,
      attemptId: items[0]._id,
      score: 1,
      maxScore: 3,
      correctCount: 1,
      wrongCount: 1,
      unansweredCount: 1,
      isPublished: true,
      gradedAt: now,
    }),
  );
  const learnerMock = (await platformRead({ ...activityQuery, page: 2 }).expect(200)).body.data;
  assert.equal(learnerMock.title, details.activity[0].title);
  assert.equal(learnerMock.learnerName, individual.fullName);
  assert.equal(learnerMock.total, 2);
  assert.equal(learnerMock.attempt._id, items[0]._id);
  assert.ok(learnerMock.attempt.submitReason);
  assert.equal(learnerMock.result.score, 1);
  assert.equal(learnerMock.result.subjectPerformance[0].name, 'Algebra');
  assert.equal(learnerMock.result.items.length, 3);
  await platformRead({ ...activityQuery, mockExamId: new Types.ObjectId().toString() }).expect(404);
});

it('counts exact percentages and inclusive ranges within the selected score scope', async () => {
  await resetState();
  const admin = await createUser();
  const first = await createUser({ role: 'student', batch: 'BATCH-A' });
  const second = await createUser({ role: 'student', batch: 'BATCH-B' });
  const decimal = await createUser({ role: 'student', batch: 'BATCH-A' });
  const zero = await createUser({ role: 'student', batch: 'BATCH-A' });
  const now = new Date();
  const mock = await MockExam.create({
    title: 'Range scores',
    durationMinutes: 30,
    createdBy: admin.user._id,
  });
  const base = {
    sourceType: 'mock_exam',
    mockExamId: mock._id,
    studentId: first.user._id,
    maxScore: 10,
    gradedAt: now,
  };
  await Result.create(
    [
      { ...base, score: 6 },
      { ...base, score: 8, studentId: second.user._id },
      { ...base, score: 1, maxScore: 3, studentId: decimal.user._id },
      { ...base, score: 0, studentId: zero.user._id },
      { ...base, score: 0, maxScore: 0, studentId: new Types.ObjectId() },
      {
        ...base,
        score: 7,
        gradedAt: new Date(+now - 8 * 86_400_000),
        studentId: new Types.ObjectId(),
      },
      { ...base, score: 7, mockExamId: new Types.ObjectId(), studentId: new Types.ObjectId() },
    ].map((result) => ({ ...result, attemptId: new Types.ObjectId() })),
  );

  const { body } = await request(app)
    .post(prefix + '/auth/login')
    .send({ email: admin.email, password: admin.password })
    .expect(200);
  const read = (query) =>
    request(app)
      .get(prefix + '/admin/analytics/score-range')
      .set('Authorization', 'Bearer ' + body.data.accessToken)
      .query({ days: 7, id: mock.id, source: 'mock_exam', ...query });

  const count = async (query) => (await read(query).expect(200)).body.data;
  assert.deepEqual(await count({ min: 60, max: 80 }), { count: 2, total: 4 });
  assert.deepEqual(await count({ min: 33.33, max: 33.33 }), { count: 1, total: 4 });
  assert.deepEqual(await count({ min: 0, max: 0 }), { count: 1, total: 4 });
  assert.deepEqual(await count({ min: 60, max: 80, batch: 'BATCH-A' }), { count: 1, total: 3 });
  assert.deepEqual(await count({ min: 60, max: 80, id: undefined }), { count: 3, total: 5 });
  assert.deepEqual(await count({ min: 90, max: 100 }), { count: 0, total: 4 });
  await read({ min: 80, max: 60 }).expect(422);
  await read({ min: 0, max: 101 }).expect(422);
  await read({ min: 0, max: 100, id: new Types.ObjectId().toString() }).expect(404);
});

it('reports published performance for a single individual and filters by attempt date', async () => {
  await resetState();
  const started = new Date('2026-10-15T18:00:00Z');
  const submitted = new Date('2026-10-15T18:20:00Z');
  const { learner, otherLearner, attempt, subject } = await withPlatformScope(async () => {
    const { user: learner } = await createUser({ role: 'individual' });
    const { user: otherLearner } = await createUser({ role: 'individual' });
    const mock = await MockExam.create({
      title: 'Individual practice',
      durationMinutes: 30,
      createdBy: learner._id,
    });
    const subject = new Types.ObjectId();
    const question = new Types.ObjectId();
    await MockExamSnapshot.create({
      mockExamId: mock._id,
      version: 1,
      markingScheme: 'question',
      paper: [
        {
          questionId: question,
          subjectId: subject,
          subjectName: 'Algebra',
          sectionId: new Types.ObjectId(),
          order: 1,
          type: 'fill_blank',
          marks: 2,
        },
      ],
      totalMarks: 2,
      durationMinutes: 30,
      publishedBy: learner._id,
    });
    const entry = {
      mockExamId: mock._id,
      sourceType: 'mock_exam',
      status: 'graded',
      startAt: started,
      serverEndAt: submitted,
      submittedAt: submitted,
      snapshotVersion: 1,
      shuffleSeed: 'individual-performance',
    };
    const attempt = await ExamAttempt.create({ ...entry, studentId: learner._id });
    const unpublished = await ExamAttempt.create({ ...entry, studentId: otherLearner._id });
    const result = {
      sourceType: 'mock_exam',
      mockExamId: mock._id,
      gradedAt: submitted,
      score: 1,
      maxScore: 2,
      correctCount: 1,
      unansweredCount: 1,
    };
    await Result.create([
      { ...result, attemptId: attempt._id, studentId: learner._id, isPublished: true },
      { ...result, attemptId: unpublished._id, studentId: otherLearner._id, score: 2 },
    ]);
    await AttemptAnswer.create({
      attemptId: attempt._id,
      examId: mock._id,
      questionId: question,
      awardedMarks: 1,
      savedAt: submitted,
    });
    return { learner, otherLearner, attempt, subject };
  });

  const email = 'individual-performance@example.test';
  await PlatformAdmin.create({ email, passwordHash: await hashPassword(PASSWORDS.valid) });
  const session = await request(app)
    .post(root + '/platform/login')
    .send({ email, password: PASSWORDS.valid })
    .expect(200);
  const read = async (query = {}) =>
    (
      await request(app)
        .get(root + '/platform/analytics/dashboard')
        .set('Authorization', 'Bearer ' + session.body.data.accessToken)
        .query({ view: 'individuals', id: learner.id, ...query })
        .expect(200)
    ).body.data.performance;

  const performance = await read();
  assert.deepEqual(performance.summary, {
    started: 1,
    completed: 1,
    scored: 1,
    average: 50,
    best: 50,
    correct: 1,
    wrong: 0,
    unanswered: 1,
  });
  assert.deepEqual(performance.trend, [
    { _id: attempt.id, startAt: started.toISOString(), percentage: 50 },
  ]);
  assert.deepEqual(performance.distribution, [{ _id: 40, count: 1 }]);
  assert.equal(performance.items[0].attemptId, attempt.id);
  assert.equal(performance.items[0].percent, 50);
  assert.equal(performance.subjects[0].subjectId, String(subject));
  assert.equal(performance.subjects[0].proficiencyPercent, 50);
  assert.equal((await read({ dateFrom: '2026-10-15', dateTo: '2026-10-15' })).summary.started, 1);
  assert.deepEqual((await read({ dateFrom: '2026-10-16' })).items, []);
  const pending = await read({ id: otherLearner.id });
  assert.equal(pending.summary.scored, 0);
  assert.equal(pending.items[0].percent, null);
  assert.deepEqual(pending.subjects, []);
  assert.deepEqual(pending.trend, []);

  const ownAnalyticsPath = root + '/individual/analytics';
  await request(app).get(ownAnalyticsPath).expect(401);
  const challenge = await request(app)
    .post(root + '/individual/auth/otp/request')
    .send({ email: learner.email })
    .expect(202);
  const learnerLogin = await request(app)
    .post(root + '/individual/auth/login')
    .send({ challengeId: challenge.body.data.challengeId, code: '654321' })
    .expect(200);
  const learnerAuth = 'Bearer ' + learnerLogin.body.data.accessToken;
  const own = async (filters, expectedStatus = 200) =>
    request(app)
      .get(ownAnalyticsPath)
      .set('Authorization', learnerAuth)
      .query(filters)
      .expect(expectedStatus);

  const ownPerformance = (await own({ id: otherLearner.id })).body.data;
  assert.deepEqual(ownPerformance.summary, performance.summary);
  assert.deepEqual(
    ownPerformance.items.map(({ attemptId }) => attemptId),
    [attempt.id],
  );
  assert.deepEqual(ownPerformance.subjects, performance.subjects);
  assert.deepEqual((await own({ dateFrom: '2026-10-16' })).body.data.items, []);
  await own({ dateFrom: '2026-10-16', dateTo: '2026-10-15' }, 422);
});
