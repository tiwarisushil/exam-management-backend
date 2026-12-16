import { execFile } from 'node:child_process';
import process from 'node:process';
import { promisify } from 'node:util';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { Types } from 'mongoose';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withOrganisation } from '#modules/organisations/context.js';
import { gradingProcessor } from '#jobs/processors/grading.processor.js';
import { Worker } from 'bullmq';
import { bullConnection, queuePrefix } from '#jobs/connection.js';
import { flushAnswersToMongo } from '#modules/attempts/attempt.service.js';
import { cleanOrphanedQuestionImages } from './helpers/legacy-media-cleanup.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Result } from '#modules/reports/result.model.js';
import { writeLiveAnswers } from '#modules/attempts/attempt-redis.js';
import { billingSummary } from '#modules/organisations/billing.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, fixtureId, it } from './helpers/tenant.js';

import request from 'supertest';

import { ATTEMPT_SOURCE, QUEUES, REDIS_KEYS, ROLES } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { Question } from '#modules/questions/question.model.js';
import { Topic } from '#modules/topics/topic.model.js';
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

const HOUR = 3_600_000;
const auth = (token) => ({ authorization: `Bearer ${token}` });

describe('exam builder', () => {
  before(setupTestEnv);
  after(teardownTestEnv);

  let token;
  let math;
  let questions;

  beforeEach(async () => {
    await resetState();

    const { email, password, user } = await createUser({ role: ROLES.MODERATOR });
    const login = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );
    token = login.body.data.accessToken;

    math = await createSubject();
    await createUser({ role: ROLES.STUDENT, batch: 'BATCH-A' });
    await createUser({ role: ROLES.STUDENT, batch: 'BATCH-A' });

    const primary = await Topic.create({subjectId:math.id,name:'Foundations',createdBy:user.id});
    questions = await Question.create([
      {
        subjectId: math.id,
        primaryTopicId: primary.id,
        topicIds:[primary.id],
        type: 'mcq_single',
        stem: 'Two plus two?',
        options: [
          { key: 'a', text: '3' },
          { key: 'b', text: '4' },
        ],
        correctAnswer: 'b',
        createdBy: user.id,
      },
      {
        subjectId: math.id,
        primaryTopicId: primary.id,
        topicIds:[primary.id],
        type: 'fill_blank',
        stem: 'Seven ____ three is ten.',
        correctAnswer: ['plus'],
        createdBy: user.id,
      },
      {
        subjectId: math.id,
        primaryTopicId: primary.id,
        topicIds:[primary.id],
        type: 'true_false',
        stem: '',
        media: [
          {
            url: 'https://ik.imagekit.io/ems-test/exams/questions/610000000000000000000001/triangle.png',
            fileId: 'tri',
          },
        ],
        options: [
          { key: 'true', text: 'True' },
          { key: 'false', text: 'False' },
        ],
        correctAnswer: true,
        createdBy: user.id,
      },
    ]);
  });

  async function createDraft(overrides = {}) {
    const start = new Date(Date.now() + 24 * HOUR);
    const response = expectStatus(
      await request(app)
        .post(`${prefix}/exams`)
        .set(auth(token))
        .send({
          title: 'Term 1 Mathematics',
          subjectIds: [math.id],
          subjectQuestionTargets: [{ subjectId: math.id, count: 3 }],
          scheduleStart: start.toISOString(),
          scheduleEnd: new Date(start.getTime() + 2 * HOUR).toISOString(),
          durationMinutes: 90,
          ...overrides,
        }),
      201,
    );
    return response.body.data;
  }

  it('bulk-selects exact topic counts across subjects without reusing or saving questions', async () => {
    const science = await createSubject({ code: 'SCI', name: 'Science' });
    const createdBy = questions[0].createdBy;
    const [first, second, third] = await Topic.create([
      { subjectId: math.id, name: 'Arithmetic', createdBy },
      { subjectId: math.id, name: 'Equations', createdBy },
      { subjectId: science.id, name: 'Motion', createdBy },
    ]);
    await Question.updateOne(
      { _id: questions[0].id },
      { $set: { topicIds: [first.id, second.id], aiGenerated: true } },
    );
    await Question.updateOne({ _id: questions[1].id }, { $set: { topicIds: [first.id] } });
    const scienceQuestions = await Question.create(
      ['Velocity', 'Acceleration'].map((stem) => ({
        subjectId: science.id,
        topicIds: [third.id],
        type: 'fill_blank',
        stem,
        correctAnswer: ['Answer'],
        createdBy,
      })),
    );
    const exam = await createDraft({
      subjectIds: [math.id, science.id],
      subjectQuestionTargets: [
        { subjectId: math.id, count: 2 },
        { subjectId: science.id, count: 2 },
      ],
    });
    const select = (payload) =>
      request(app)
        .post(`${prefix}/exams/${exam.id}/paper/random-questions`)
        .set(auth(token))
        .send(payload);
    const input = {
      difficulties: ['medium'],
      count: 4,
      topicIds: [first.id, second.id, third.id],
      topicCounts: [
        { topicId: first.id, count: 1 },
        { topicId: second.id, count: 1 },
        { topicId: third.id, count: 2 },
      ],
    };
    const selected = (await select(input).expect(200)).body.data;
    assert.equal(selected.length, 4);
    assert.equal(selected[0].id, questions[1].id);
    assert.equal(selected[1].id, questions[0].id);
    assert.equal(selected[1].aiGenerated, true);
    assert.deepEqual(
      new Set(selected.slice(2).map(({ id }) => id)),
      new Set(scienceQuestions.map(({ id }) => id)),
    );
    assert.ok(selected.every((question) => question.correctAnswer === undefined));
    assert.equal((await Exam.findById(exam.id)).questions.length, 0);

    await Question.updateOne({ _id: questions[1].id }, { $set: { isActive: false } });
    const unavailable = await select(input).expect(422);
    assert.equal(unavailable.body.error.code, 'INSUFFICIENT_TOPIC_QUESTIONS');
    await Question.updateOne({ _id: questions[1].id }, { $set: { isActive: true } });
    const overTarget = await select({
      ...input,
      topicCounts: [
        { topicId: first.id, count: 2 },
        { topicId: second.id, count: 1 },
        { topicId: third.id, count: 1 },
      ],
    }).expect(422);
    assert.equal(overTarget.body.error.code, 'SUBJECT_TARGET_REACHED');
    await select({ ...input, topicCounts: input.topicCounts.slice(1) }).expect(422);

    const { topicCounts, ...subjectSelection } = input;
    const subjectDraw = {
      ...subjectSelection,
      subjectCounts: [
        { subjectId: math.id, count: 2 },
        { subjectId: science.id, count: 2 },
      ],
    };
    const bySubject = await select(subjectDraw).expect(200);
    assert.equal(bySubject.body.data.length, 4);
    assert.equal(bySubject.body.data.filter(({ subjectId }) => subjectId === math.id).length, 2);
    assert.equal(bySubject.body.data.filter(({ subjectId }) => subjectId === science.id).length, 2);

    const shortage = await select({ ...subjectDraw, topicIds: [second.id, third.id] }).expect(422);
    assert.equal(shortage.body.error.code, 'INSUFFICIENT_SUBJECT_QUESTIONS');
  });

  it('lists and exports one row for each filtered attempt, including students still taking the exam', async () => {
    const exam = await createDraft();
    const { user: first } = await createUser({ role: ROLES.STUDENT, fullName: 'Matrix First' });
    const { user: second } = await createUser({ role: ROLES.STUDENT, fullName: 'Matrix Second' });
    const { user: third } = await createUser({
      role: ROLES.STUDENT,
      fullName: 'Other Student',
      batch: 'BATCH-B',
    });
    const startAt = new Date();
    const submittedAt = new Date(+startAt + 60_000);
    const [graded] = await ExamAttempt.create(
      [first, second, third].map((student, index) => ({
        examId: exam.id,
        studentId: student.id,
        startAt,
        serverEndAt: new Date(+startAt + HOUR),
        snapshotVersion: 1,
        shuffleSeed: 'merged-results',
        status: ['graded', 'in_progress', 'submitted'][index],
        ...(index !== 1 ? { submittedAt } : {}),
      })),
    );
    await Result.create({
      examId: exam.id,
      attemptId: graded.id,
      studentId: first.id,
      score: 2,
      maxScore: 3,
      gradedAt: submittedAt,
      isPublished: true,
    });
    const path = prefix + '/exams/' + exam.id + '/results';
    const query = { includeAttempts: true, search: 'Matrix', batch: 'BATCH-A' };
    const list = () => request(app).get(path).set(auth(token));
    const response = await list().query(query).expect(200);
    assert.equal(response.body.meta.total, 2);
    const [complete, active] = response.body.data;
    assert.equal(complete.student.fullName, 'Matrix First');
    assert.equal(complete.status, 'graded');
    assert.equal(complete.startAt, startAt.toISOString());
    assert.equal(complete.submittedAt, submittedAt.toISOString());
    assert.equal(complete.score, 2);
    assert.equal(complete.isPublished, true);
    assert.equal(active.student.fullName, 'Matrix Second');
    assert.equal(active.status, 'in_progress');
    assert.equal(active.score, null);
    assert.equal(active.isPublished, null);
    assert.equal(
      (
        await list()
          .query({ ...query, publishedOnly: true })
          .expect(200)
      ).body.meta.total,
      1,
    );
    assert.equal(
      (
        await list()
          .query({ ...query, limit: 1, page: 2 })
          .expect(200)
      ).body.data[0].id,
      active.id,
    );
    const exported = await request(app)
      .get(path + '/export')
      .query(query)
      .set(auth(token))
      .expect(200);
    const csvRows = exported.text.trimEnd().split('\n');
    assert.equal(csvRows.length, 3);
    assert.match(csvRows[0], /attemptStatus,startedAt,submittedAt$/);
    assert.match(csvRows[1], /Matrix First.*graded/);
    assert.match(csvRows[2], /Matrix Second.*in_progress/);
  });

  it('exports every matching result beyond the old 10,000 row limit', async () => {
    const exam = await createDraft();
    const gradedAt = new Date();
    const rows = Array.from({ length: 10002 }, (_, i) => ({
      organisationId: new Types.ObjectId(fixtureId),
      examId: new Types.ObjectId(exam.id),
      studentId: new Types.ObjectId(),
      attemptId: new Types.ObjectId(),
      score: i,
      maxScore: 10002,
      isPublished: i > 0,
      gradedAt,
    }));
    await Result.collection.insertMany(rows);
    const response = await request(app)
      .get(prefix + '/exams/' + exam.id + '/results/export')
      .query({ publishedOnly: true })
      .set(auth(token))
      .expect(200);
    const scores = response.text
      .trimEnd()
      .split('\n')
      .slice(1)
      .map((line) => Number(line.split(',')[3]));
    assert.deepEqual(
      scores,
      Array.from({ length: 10001 }, (_, i) => 10001 - i),
    );
  });

  it('migrates and merges paper targets including aliases from previous runs', async () => {
    const canonical = new Types.ObjectId();
    const org = new Types.ObjectId(fixtureId);
    await Subject.collection.insertOne({
      _id: canonical,
      organisationId: new Types.ObjectId(PLATFORM_LEARNER_SCOPE),
      // Exercise name matching with distinct codes so the fixture also works with the legacy index.
      code: 'MATH-CATALOG',
      name: math.name,
    });
    const alias = new Types.ObjectId();
    await Subject.collection.insertOne({
      _id: alias,
      organisationId: org,
      code: 'OLD',
      catalogSubjectId: canonical,
    });
    const paper = {
      organisationId: org,
      subjectIds: [math._id, canonical],
      subjectQuestionTargets: [
        { subjectId: math._id, count: 2 },
        { subjectId: canonical, count: 3 },
        { subjectId: alias, count: 4 },
      ],
    };
    const exam = await Exam.collection.insertOne({ ...paper });
    const mock = await MockExam.collection.insertOne({ ...paper });
    for (let run = 0; run < 2; run++) {
      await promisify(execFile)(process.execPath, ['src/scripts/migrate-shared-subjects.js']);
      for (const [model, id] of [
        [Exam, exam.insertedId],
        [MockExam, mock.insertedId],
      ]) {
        const migrated = await model.collection.findOne({ _id: id });
        assert.deepEqual(migrated.subjectIds.map(String), [String(canonical)]);
        assert.deepEqual(migrated.subjectQuestionTargets, [{ subjectId: canonical, count: 9 }]);
      }
    }
  });

  const putPaper = (examId, body) =>
    request(app).put(`${prefix}/exams/${examId}/paper`).set(auth(token)).send(body);

  /** Two sections: A has two questions, B has the diagram question. */
  const sectionPaper = (overrides = {}) => ({
    markingScheme: 'section',
    sections: [
      {
        title: 'Section A',
        marksPerQuestion: 4,
        negativeMarksPerQuestion: 1,
        questions: [{ questionId: questions[0].id }, { questionId: questions[1].id }],
      },
      {
        title: 'Section B: Diagrams',
        instructions: 'Refer to the figure.',
        marksPerQuestion: 2,
        negativeMarksPerQuestion: 0,
        questions: [{ questionId: questions[2].id }],
      },
    ],
    ...overrides,
  });

  it('enforces section question limits and the combined subject budget in both paper types', async () => {
    const sections = [
      { title: 'Section A', questionLimit: 1 },
      { title: 'Section B', questionLimit: 2 },
    ];
    const exam = await createDraft({ markingScheme: 'paper', sections });
    const mock = expectStatus(
      await request(app)
        .post(`${prefix}/mock-exams`)
        .set(auth(token))
        .send({
          title: 'Section limits mock',
          durationMinutes: 45,
          subjectIds: [math.id],
          subjectQuestionTargets: [{ subjectId: math.id, count: 3 }],
          initialPaper: { markingScheme: 'paper', marksPerQuestion: 1, sections },
        }),
      201,
    ).body.data;
    for (const [kind, draft] of [
      ['exams', exam],
      ['mock-exams', mock],
    ]) {
      assert.deepEqual(
        draft.sections.map(({ questionLimit }) => questionLimit),
        [1, 2],
      );
      const save = (first, second) =>
        request(app)
          .put(`${prefix}/${kind}/${draft.id}/paper`)
          .set(auth(token))
          .send({
            markingScheme: 'paper',
            marksPerQuestion: 1,
            sections: [first, second].map(({ items, ...changes }, index) => ({
              id: draft.sections[index].id,
              title: sections[index].title,
              questions: items.map((question) => ({ questionId: question.id })),
              ...changes,
            })),
          });
      const blocked = expectStatus(
        await save({ items: questions.slice(0, 2) }, { items: [] }),
        422,
      );
      assert.equal(blocked.body.error.code, 'SECTION_QUESTION_LIMIT_REACHED');
      assert.equal(blocked.body.error.details[0].field, 'sections.0.questionLimit');
      const saved = expectStatus(
        await save({ items: questions.slice(0, 1) }, { items: questions.slice(1) }),
        200,
      ).body.data;
      assert.deepEqual(
        saved.sections.map(({ questionCount, questionLimit }) => [questionCount, questionLimit]),
        [
          [1, 1],
          [2, 2],
        ],
      );
      expectStatus(
        await save(
          { items: questions.slice(0, 2), questionLimit: null },
          { items: questions.slice(2) },
        ),
        422,
      );
      const overBudget = expectStatus(
        await save(
          { items: questions.slice(0, 1), questionLimit: 2 },
          { items: questions.slice(1), questionLimit: 2 },
        ),
        422,
      );
      assert.equal(overBudget.body.error.code, 'SECTION_QUESTION_TOTAL_EXCEEDED');
      const reduced = expectStatus(
        await request(app)
          .patch(`${prefix}/${kind}/${draft.id}`)
          .set(auth(token))
          .send({ subjectQuestionTargets: [{ subjectId: math.id, count: 2 }] }),
        422,
      );
      assert.equal(reduced.body.error.code, 'SECTION_QUESTION_TOTAL_EXCEEDED');
    }
  });

  it('freezes the whole-paper award and penalty across sections for exams and mocks', async () => {
    const exam = await createDraft();
    const mock = await request(app)
      .post(prefix + '/mock-exams')
      .set(auth(token))
      .send({
        title: 'Practice paper',
        subjectIds: [math.id],
        subjectQuestionTargets: [{ subjectId: math.id, count: 3 }],
        durationMinutes: 30,
      })
      .expect(201);
    await request(app)
      .put(prefix + '/exams/' + exam.id + '/assignments')
      .set(auth(token))
      .send({ batches: ['BATCH-A'] })
      .expect(200);
    for (const [path, model, filter] of [
      [prefix + '/exams/' + exam.id, ExamSnapshot, { examId: exam.id }],
      [
        prefix + '/mock-exams/' + mock.body.data.id,
        MockExamSnapshot,
        { mockExamId: mock.body.data.id },
      ],
    ]) {
      const payload = sectionPaper({
        markingScheme: 'paper',
        marksPerQuestion: 3,
        negativeMarksPerQuestion: 0.75,
      });
      await request(app)
        .put(path + '/paper')
        .set(auth(token))
        .send({ ...payload, negativeMarksPerQuestion: 4 })
        .expect(422);
      const saved = await request(app)
        .put(path + '/paper')
        .set(auth(token))
        .send(payload)
        .expect(200);
      assert.equal(saved.body.data.totalMarks, 9);
      assert.equal(saved.body.data.marksPerQuestion, 3);
      assert.equal(saved.body.data.negativeMarksPerQuestion, 0.75);
      await request(app)
        .post(path + '/publish')
        .set(auth(token))
        .expect(200);
      const snapshot = await model.findOne(filter);
      assert.equal(snapshot.markingScheme, 'paper');
      assert.deepEqual(
        snapshot.paper.map((q) => [q.marks, q.negativeMarks]),
        [
          [3, 0.75],
          [3, 0.75],
          [3, 0.75],
        ],
      );
      assert.deepEqual(
        snapshot.paper.map((question) => [
          question.subjectId.toString(),
          question.subjectName,
          question.subjectCode,
        ]),
        Array.from({ length: 3 }, () => [math.id, math.name, math.code]),
      );
    }
  });

  for (const resource of ['exams', 'mock-exams']) {
    it(
      'requires exactly one question count per selected subject when creating ' + resource,
      async () => {
        const physics = await createSubject({ code: 'PHY', name: 'Physics' });
        const start = Date.now() + 24 * HOUR;
        const body = {
          title: 'Two-subject paper',
          subjectIds: [math.id, physics.id],
          durationMinutes: 30,
          ...(resource === 'exams' && {
            scheduleStart: new Date(start),
            scheduleEnd: new Date(start + HOUR),
          }),
        };
        const path = prefix + '/' + resource;
        const create = (fields) =>
          request(app)
            .post(path)
            .set(auth(token))
            .send({ ...body, ...fields });
        const missing = await create({}).expect(422);
        assert.ok(
          missing.body.error.details.some((issue) => issue.field === 'body.subjectQuestionTargets'),
        );

        const first = { subjectId: math.id, count: 2 };
        const second = { subjectId: physics.id, count: 3 };
        for (const targets of [
          [],
          [first, { ...second, count: 0 }],
          [first, { ...second, count: 1.5 }],
        ]) {
          await create({ subjectQuestionTargets: targets }).expect(422);
        }
        for (const targets of [
          [first],
          [first, first],
          [first, { ...second, subjectId: new Types.ObjectId().toString() }],
          [first, { ...second, count: 10000 }],
        ]) {
          const rejected = await create({ subjectQuestionTargets: targets }).expect(400);
          assert.equal(rejected.body.error.code, 'INVALID_SUBJECT_QUESTION_TARGETS');
        }
        const targets = [second, first];
        const created = await create({ subjectQuestionTargets: targets }).expect(201);
        assert.deepEqual(created.body.data.subjectQuestionTargets, targets);
        const edited = await request(app)
          .patch(path + '/' + created.body.data.id)
          .set(auth(token))
          .send({ title: 'Revised title' })
          .expect(200);
        assert.deepEqual(edited.body.data.subjectQuestionTargets, targets);
      },
    );
  }

  it('creates a draft with one empty section and explains what is missing', async () => {
    const exam = await createDraft();

    assert.equal(exam.status, 'draft');
    assert.equal(exam.markingScheme, 'paper');
    assert.equal(exam.sections.length, 1);
    const failing = exam.readiness.checks
      .filter((check) => !check.passed)
      .map((check) => check.code);
    assert.deepEqual(failing.sort(), [
      'HAS_QUESTIONS',
      'HAS_STUDENTS',
      'MARKS_POSITIVE',
      'NO_EMPTY_SECTIONS',
      'SUBJECT_QUESTION_TARGETS',
    ]);
  });

  it('rejects a duration longer than the window', async () => {
    const start = new Date(Date.now() + 24 * HOUR);
    const response = await request(app)
      .post(`${prefix}/exams`)
      .set(auth(token))
      .send({
        title: 'Too long',
        subjectIds: [math.id],
        subjectQuestionTargets: [{ subjectId: math.id, count: 3 }],
        scheduleStart: start.toISOString(),
        scheduleEnd: new Date(start.getTime() + HOUR).toISOString(),
        durationMinutes: 90,
      })
      .expect(400);

    assert.equal(response.body.error.code, 'DURATION_EXCEEDS_WINDOW');
  });

  it('applies section-wise marks to every question in a section', async () => {
    const exam = await createDraft();
    const response = expectStatus(await putPaper(exam.id, sectionPaper()), 200);
    const [a, b] = response.body.data.sections;

    assert.equal(a.title, 'Section A');
    assert.deepEqual(
      a.questions.map((entry) => [entry.effectiveMarks, entry.effectiveNegativeMarks]),
      [
        [4, 1],
        [4, 1],
      ],
    );
    assert.equal(b.questions[0].effectiveMarks, 2);
    assert.equal(b.instructions, 'Refer to the figure.');
    assert.equal(response.body.data.totalMarks, 10);
    assert.equal(response.body.data.paperSummary.withImages, 1);
    assert.equal(a.questions[0].question.correctAnswer, undefined, 'no answer keys in the builder');
  });

  it('rejects question-wise rules for new paper edits', async () => {
    const exam = await createDraft();
    await putPaper(exam.id, sectionPaper({ markingScheme: 'question' })).expect(422);
  });

  it('reports every missing or invalid mark for the chosen scheme', async () => {
    const exam = await createDraft();

    const missing = expectStatus(
      await putPaper(exam.id, {
        markingScheme: 'section',
        sections: [{ title: 'A', questions: [{ questionId: questions[0].id }] }],
      }),
      422,
    );
    assert.equal(missing.body.error.code, 'INVALID_MARKING');
    assert.equal(missing.body.error.details[0].field, 'sections.0.marksPerQuestion');

    const negative = expectStatus(
      await putPaper(
        exam.id,
        sectionPaper({
          sections: [
            {
              title: 'A',
              marksPerQuestion: 1,
              negativeMarksPerQuestion: 2,
              questions: [{ questionId: questions[0].id }],
            },
          ],
        }),
      ),
      422,
    );
    assert.equal(negative.body.error.details[0].field, 'sections.0.negativeMarksPerQuestion');
  });

  it('rejects a question used twice across sections and out-of-subject questions', async () => {
    const exam = await createDraft();

    const duplicate = await putPaper(exam.id, {
      markingScheme: 'section',
      sections: [
        { title: 'A', marksPerQuestion: 1, questions: [{ questionId: questions[0].id }] },
        { title: 'B', marksPerQuestion: 1, questions: [{ questionId: questions[0].id }] },
      ],
    }).expect(400);
    assert.equal(duplicate.body.error.code, 'DUPLICATE_QUESTION');

    const physics = await createSubject({ code: 'PHY', name: 'Physics' });
    const outsider = await Question.create({
      subjectId: physics.id,
      type: 'fill_blank',
      stem: 'Unit of force?',
      correctAnswer: ['newton'],
      createdBy: questions[0].createdBy,
    });

    const mismatch = await putPaper(exam.id, {
      markingScheme: 'section',
      sections: [{ title: 'A', marksPerQuestion: 1, questions: [{ questionId: outsider.id }] }],
    }).expect(400);
    assert.equal(mismatch.body.error.code, 'QUESTION_SUBJECT_MISMATCH');
  });

  it('publishes to batches and classes and updates bulk bans on both published paper types', async () => {
    const group = await SchoolClass.create({ code: 'CLASSONE', name: 'Class One' });
    const banned = await createUser({
      role: ROLES.STUDENT,
      batch: 'BATCH-A',
      classes: [group._id],
    });
    const included = await createUser({
      role: ROLES.STUDENT,
      batch: 'BATCH-B',
      classes: [group._id],
    });
    const outsider = await createUser({ role: ROLES.STUDENT, batch: 'BATCH-C' });
    const disabled = await createUser({ role: ROLES.STUDENT, batch: 'BATCH-A' });
    await User.updateOne({ _id: disabled.user.id }, { $set: { status: 'disabled' } });
    const audience = {
      mode: 'groups',
      batches: ['BATCH-A'],
      classIds: [group.id],
      excludedStudentIds: [banned.user.id],
    };

    const exam = await createDraft();
    const mock = (
      await request(app)
        .post(prefix + '/mock-exams')
        .set(auth(token))
        .send({
          title: 'Practice paper',
          subjectIds: [math.id],
          subjectQuestionTargets: [{ subjectId: math.id, count: 3 }],
          durationMinutes: 30,
        })
        .expect(201)
    ).body.data;

    for (const [resource, paper] of [
      ['exams', exam],
      ['mock-exams', mock],
    ]) {
      const path = `${prefix}/${resource}/${paper.id}`;
      const roster = await request(app)
        .post(`${prefix}/${resource}/audience-students`)
        .set(auth(token))
        .send({ batches: audience.batches, classIds: audience.classIds })
        .expect(200);
      const ids = roster.body.data.map(({ id }) => id);
      assert.equal(ids.filter((id) => id === banned.user.id).length, 1);
      assert.ok(ids.includes(included.user.id));
      assert.ok(!ids.includes(outsider.user.id));
      assert.equal(roster.body.data.find(({ id }) => id === disabled.user.id)?.status, 'disabled');

      await request(app)
        .put(path + '/paper')
        .set(auth(token))
        .send(sectionPaper())
        .expect(200);
      await request(app)
        .post(path + '/publish')
        .set(auth(token))
        .send({
          audience: { ...audience, excludedStudentIds: [outsider.user.id] },
        })
        .expect(400);
      const published = await request(app)
        .post(path + '/publish')
        .set(auth(token))
        .field('audience', JSON.stringify(audience))
        .expect(200);
      assert.deepEqual(published.body.data.excludedStudentIds, [banned.user.id]);
      const publishedRoster = (
        await request(app)
          .get(path + '/audience')
          .set(auth(token))
          .expect(200)
      ).body.data;
      assert.equal(publishedRoster.students.find(({ id }) => id === banned.user.id)?.banned, true);
      assert.equal(
        publishedRoster.students.find(({ id }) => id === included.user.id)?.banned,
        false,
      );
      assert.deepEqual(publishedRoster.classes, [{ code: group.code, name: group.name }]);
      assert.ok(!publishedRoster.students.some(({ id }) => id === outsider.user.id));
    }

    async function studentAuth({ email, password }) {
      const login = await request(app)
        .post(prefix + '/auth/login')
        .send({ email, password })
        .expect(200);
      return auth(login.body.data.accessToken);
    }

    const bannedAuth = await studentAuth(banned);
    const includedAuth = await studentAuth(included);
    const mine = async (headers) =>
      (
        await request(app)
          .get(prefix + '/attempts/mine')
          .set(headers)
          .expect(200)
      ).body.data.items;
    assert.equal((await mine(bannedAuth)).length, 0);
    assert.equal((await mine(includedAuth)).length, 1);

    // Audience membership controls entry. The retired application routes cannot bypass a ban.
    await request(app)
      .patch(`${prefix}/exams/${exam.id}/applications-open`)
      .set(auth(token))
      .send({ applicationsOpen: true })
      .expect(404)
      .expect(({ body }) => assert.equal(body.error.code, 'ROUTE_NOT_FOUND'));
    await request(app)
      .post(`${prefix}/attempts/applications/${exam.id}`)
      .set(bannedAuth)
      .send({})
      .expect(404)
      .expect(({ body }) => assert.equal(body.error.code, 'ROUTE_NOT_FOUND'));
    await Exam.updateOne(
      { _id: exam.id },
      { $set: { scheduleStart: new Date(Date.now() - HOUR) } },
    );
    await request(app).post(`${prefix}/attempts/${exam.id}/start`).set(bannedAuth).expect(403);
    const examAttempt = await request(app)
      .post(`${prefix}/attempts/${exam.id}/start`)
      .set(includedAuth)
      .expect(201);

    const mockPath = `${prefix}/attempts/mock/${mock.id}`;
    await request(app)
      .post(mockPath + '/enrol')
      .set(bannedAuth)
      .expect(404);
    await request(app)
      .post(mockPath + '/start')
      .set(bannedAuth)
      .expect(404);
    await request(app)
      .post(mockPath + '/enrol')
      .set(includedAuth)
      .expect(201);
    const mockAttempt = await request(app)
      .post(mockPath + '/start')
      .set(includedAuth)
      .expect(201);

    for (const [resource, paper, attempt] of [
      ['exams', exam, examAttempt],
      ['mock-exams', mock, mockAttempt],
    ]) {
      const audiencePath = `${prefix}/${resource}/${paper.id}/audience`;
      const banPath = `${audiencePath}/students`;
      const attemptPath = `${prefix}/attempts/${attempt.body.data.id}`;
      const selected = [included.user.id, disabled.user.id];
      const setBan = (banned, studentIds = selected, headers = auth(token)) =>
        request(app).patch(banPath).set(headers).send({ banned, studentIds });

      await setBan(true, selected, includedAuth).expect(403);
      const invalid = new Types.ObjectId().toString();
      await setBan(true, [...selected, invalid]).expect(404);
      const unchanged = await request(app).get(audiencePath).set(auth(token)).expect(200);
      assert.deepEqual(
        unchanged.body.data.students.filter(({ banned }) => banned).map(({ id }) => id),
        [banned.user.id],
      );

      const bulk = await setBan(true, [...selected, included.user.id.toUpperCase()]).expect(200);
      assert.deepEqual(bulk.body.data, { studentIds: selected, banned: true });
      const updatedRoster = await request(app).get(audiencePath).set(auth(token)).expect(200);
      const bannedIds = updatedRoster.body.data.students
        .filter(({ banned }) => banned)
        .map(({ id }) => id);
      assert.deepEqual(new Set(bannedIds), new Set([...selected, banned.user.id]));
      const [read, status, save] = await Promise.all([
        request(app)
          .get(attemptPath + '/paper')
          .set(includedAuth)
          .expect(403),
        request(app)
          .get(attemptPath + '/status')
          .set(includedAuth)
          .expect(403),
        request(app)
          .put(attemptPath + '/answers')
          .set(includedAuth)
          .send({
            answers: [{ questionId: questions[0].id, value: 'b' }],
            clientSavedAt: new Date().toISOString(),
          })
          .expect(403),
      ]);
      for (const response of [read, status, save]) {
        assert.equal(response.body.error.code, 'PAPER_ACCESS_REVOKED');
      }
      await request(app)
        .post(attemptPath + '/submit')
        .set(includedAuth)
        .send({})
        .expect(403);

      await setBan(false).expect(200);
      const reopened = await request(app)
        .get(attemptPath + '/status')
        .set(includedAuth)
        .expect(200);
      assert.equal(reopened.body.data.status, 'in_progress');
      await request(app)
        .get(attemptPath + '/paper')
        .set(includedAuth)
        .expect(200);
      const detail = await request(app)
        .get(`${prefix}/${resource}/${paper.id}`)
        .set(auth(token))
        .expect(200);
      assert.equal(detail.body.data.snapshotVersion, 1);
      assert.deepEqual(detail.body.data.excludedStudentIds, [banned.user.id]);
    }

    // An admin can still clear an earlier ban after a student leaves the selected audience.
    await User.updateOne({ _id: banned.user.id }, { $set: { batch: 'BATCH-C', classes: [] } });
    const mockAudiencePath = `${prefix}/mock-exams/${mock.id}/audience`;
    const changed = await request(app).get(mockAudiencePath).set(auth(token)).expect(200);
    assert.deepEqual(
      changed.body.data.outsideAudience.map(({ id }) => id),
      [banned.user.id],
    );
    await request(app)
      .patch(`${mockAudiencePath}/students/${banned.user.id}`)
      .set(auth(token))
      .send({ banned: false })
      .expect(200);
    const updated = await request(app).get(mockAudiencePath).set(auth(token)).expect(200);
    assert.deepEqual(updated.body.data.outsideAudience, []);
  });

  it('publishes a sectioned snapshot with resolved marks and image URLs', async () => {
    const explanation = { html: '<p>Adding <strong>two and two</strong> gives four.</p>' };
    await Question.updateOne({ _id: questions[0].id }, { $set: { explanation } });
    const exam = await createDraft();
    await putPaper(exam.id, sectionPaper()).expect(200);

    const batches = expectStatus(
      await request(app).get(`${prefix}/exams/batches`).set(auth(token)),
      200,
    );
    assert.deepEqual(batches.body.data, [{ batch: 'BATCH-A', label: 'BATCH-A', studentCount: 2 }]);

    await request(app)
      .put(`${prefix}/exams/${exam.id}/assignments`)
      .set(auth(token))
      .send({ batches: ['BATCH-A'] })
      .expect(200);

    const published = expectStatus(
      await request(app).post(`${prefix}/exams/${exam.id}/publish`).set(auth(token)),
      200,
    );
    assert.equal(published.body.data.status, 'published');
    assert.equal(published.body.data.snapshotVersion, 1);

    const snapshot = await ExamSnapshot.findOne({ examId: exam.id, version: 1 }).select(
      '+answerKey',
    );
    assert.equal(snapshot.markingScheme, 'section');
    assert.deepEqual(
      snapshot.sections.map((section) => [section.title, section.questionCount]),
      [
        ['Section A', 2],
        ['Section B: Diagrams', 1],
      ],
    );
    assert.deepEqual(
      snapshot.paper.map((entry) => [entry.marks, entry.negativeMarks]),
      [
        [4, 1],
        [4, 1],
        [2, 0],
      ],
    );
    assert.equal(snapshot.paper[2].media[0].fileId, 'tri');
    assert.equal(snapshot.answerKey.length, 3);
    assert.equal(
      snapshot.answerKey.find((entry) => String(entry.questionId) === questions[0].id).explanation
        .html,
      explanation.html,
    );

    const redis = getRedis();
    const cachedPaper = JSON.parse(await redis.get(REDIS_KEYS.examSnapshot(exam.id, 1)));
    assert.equal(cachedPaper.sections.length, 2);
    assert.ok(
      cachedPaper.questions.every(
        (question) => question.correctAnswer === undefined && question.explanation === undefined,
      ),
      'student paper never carries answer keys or explanations',
    );
    assert.ok(await redis.get(REDIS_KEYS.examAnswerKey(exam.id, 1)));

    const locked = await request(app)
      .patch(`${prefix}/exams/${exam.id}`)
      .set(auth(token))
      .send({ title: 'Renamed' })
      .expect(409);
    assert.equal(locked.body.error.code, 'EXAM_LOCKED');

    await request(app).post(`${prefix}/exams/${exam.id}/unpublish`).set(auth(token)).expect(200);
    const republished = expectStatus(
      await request(app).post(`${prefix}/exams/${exam.id}/publish`).set(auth(token)),
      200,
    );
    assert.equal(republished.body.data.snapshotVersion, 2);
    const mock = await request(app)
      .post(prefix + '/mock-exams')
      .set(auth(token))
      .send({
        title: 'Practice paper',
        subjectIds: [math.id],
        subjectQuestionTargets: [{ subjectId: math.id, count: 3 }],
        durationMinutes: 30,
        scheduleStart: exam.scheduleStart,
        scheduleEnd: exam.scheduleEnd,
      })
      .expect(201);
    const path = prefix + '/mock-exams/' + mock.body.data.id;
    await request(app)
      .put(path + '/paper')
      .set(auth(token))
      .send(sectionPaper())
      .expect(200);
    await request(app)
      .post(path + '/publish')
      .set(auth(token))
      .expect(200);
    const mockSnapshot = await MockExamSnapshot.findOne({ mockExamId: mock.body.data.id }).select(
      '+answerKey',
    );
    assert.equal(
      mockSnapshot.answerKey.find((entry) => String(entry.questionId) === questions[0].id)
        .explanation.html,
      explanation.html,
    );
    assert.equal((await billingSummary()).exams, 1);

    const { user: student, email, password } = await createUser({ role: ROLES.STUDENT });
    const studentLogin = await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email, password })
      .expect(200);
    const attempt = await ExamAttempt.create({
      examId: exam.id,
      studentId: student.id,
      snapshotVersion: 1,
      status: 'submitted',
      startAt: new Date(),
      serverEndAt: new Date(),
      shuffleSeed: 'test',
    });
    const savedAt = new Date();
    await writeLiveAnswers(
      attempt.id,
      [
        {
          questionId: questions[0].id,
          value: snapshot.answerKey.find((entry) => String(entry.questionId) === questions[0].id)
            .correctAnswer,
          savedAt,
        },
      ],
      60,
    );
    await writeLiveAnswers(
      attempt.id,
      [{ questionId: questions[0].id, value: 'a', savedAt: new Date(savedAt.getTime() - 1000) }],
      60,
    );
    const job = { data: { attemptId: attempt.id } };
    const foreign = await withOrganisation(new Types.ObjectId(), () => gradingProcessor(job));
    assert.equal(foreign.reason, 'missing');
    await redis.del(REDIS_KEYS.examAnswerKey(exam.id, 1));
    await flushAnswersToMongo(attempt.id, { enqueueGrade: true });
    const completion = Promise.withResolvers();
    let tries = 0;
    const worker = new Worker(
      QUEUES.GRADING,
      async (queued) => {
        assert.equal(queued.data.attemptId, attempt.id);
        if (++tries < 3) throw new Error('Temporary grading interruption');
        return withOrganisation(queued.data.organisationId, () => gradingProcessor(queued));
      },
      { prefix: queuePrefix, connection: { ...bullConnection } },
    );
    worker.on('completed', (_, result) => completion.resolve(result));
    worker.on('error', completion.reject);
    const timer = setTimeout(() => completion.reject(new Error('Grading retry timed out')), 12000);
    let graded;
    try {
      graded = await completion.promise;
      assert.equal(tries, 3);
    } finally {
      clearTimeout(timer);
      await worker.close();
    }
    assert.equal(graded.graded, true);
    assert.equal(graded.score, 4, 'the late-arriving older edit does not change the score');
    assert.equal((await gradingProcessor(job)).reason, 'already_graded');
    assert.equal(await Result.countDocuments({ attemptId: attempt.id }), 1);
    const resultPath = `${prefix}/attempts/${attempt.id}/result`;
    const studentAuth = auth(studentLogin.body.data.accessToken);
    await request(app).get(resultPath).set(studentAuth).expect(403);
    const myResults = () =>
      request(app).get(`${prefix}/attempts/results/mine`).set(studentAuth).expect(200);
    const pendingHistory = (await myResults()).body.data;
    assert.equal(pendingHistory.items[0].score, null);
    assert.equal(pendingHistory.items[0].isPublished, false);
    assert.equal(pendingHistory.items[0].publishedAt, null);
    const myAnalytics = (query = {}) =>
      request(app)
        .get(`${prefix}/attempts/analytics/mine`)
        .query(query)
        .set(studentAuth)
        .expect(200);
    const pendingAnalytics = (await myAnalytics()).body.data;
    assert.equal(pendingAnalytics.summary.started, 1);
    assert.equal(pendingAnalytics.summary.scored, 0);
    assert.equal(pendingAnalytics.items[0].score, null);
    assert.deepEqual(pendingAnalytics.trend, []);
    assert.deepEqual(pendingAnalytics.distribution, []);
    assert.deepEqual(pendingAnalytics.subjects, []);
    const publishedAt = new Date(Date.now() + HOUR);
    await Result.updateOne({ attemptId: attempt.id }, { $set: { isPublished: true, publishedAt } });
    const publishedHistory = (await myResults()).body.data;
    assert.equal(publishedHistory.items[0].publishedAt, publishedAt.toISOString());
    assert.equal(publishedHistory.items[0].score, 4);
    assert.equal(publishedHistory.items[0].isPublished, true);
    const mockAttempt = await ExamAttempt.create({
      sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
      mockExamId: mock.body.data.id,
      studentId: student.id,
      snapshotVersion: 1,
      startAt: new Date(),
      serverEndAt: new Date(Date.now() + HOUR),
      shuffleSeed: 'student-analytics-mock',
    });
    const combined = (await myAnalytics()).body.data;
    assert.equal(combined.summary.started, 2);
    assert.equal(combined.summary.scored, 1);
    assert.equal(combined.subjects.length, 1);
    assert.equal(combined.trend[0]._id, attempt.id);
    const mockAnalytics = (await myAnalytics({ sourceType: ATTEMPT_SOURCE.MOCK_EXAM })).body.data;
    assert.deepEqual(
      mockAnalytics.items.map((row) => row.attemptId),
      [mockAttempt.id],
    );
    const exams = (await myAnalytics({ sourceType: ATTEMPT_SOURCE.EXAM })).body.data;
    assert.deepEqual(
      exams.items.map((row) => row.attemptId),
      [attempt.id],
    );
    assert.equal((await myAnalytics({ dateFrom: '2099-01-01' })).body.data.summary.started, 0);
    await Question.updateOne(
      { _id: questions[0].id },
      { $set: { explanation: { text: 'Later edit.' } } },
    );
    const review = await request(app).get(resultPath).set(studentAuth).expect(200);
    assert.equal(
      review.body.data.items.find((item) => item.questionId === questions[0].id).explanation.html,
      explanation.html,
    );
    await User.updateOne({ _id: student.id }, { $set: { status: 'disabled' } });
    const blocked = await request(app).get(resultPath).set(studentAuth).expect(403);
    assert.equal(blocked.body.error.code, 'ACCOUNT_DISABLED');
  });

  it('changes assignments by difference and leaves unchanged ones alone', async () => {
    const exam = await createDraft();
    const { user: extra } = await createUser({ role: ROLES.STUDENT, batch: 'BATCH-B' });

    const assign = async (body) =>
      expectStatus(
        await request(app)
          .put(`${prefix}/exams/${exam.id}/assignments`)
          .set(auth(token))
          .send(body),
        200,
      );
    const count = () => ExamAssignment.countDocuments({ examId: exam.id });

    await assign({ batches: ['BATCH-A'] });
    const [original] = await ExamAssignment.find({ examId: exam.id });

    await assign({ batches: ['BATCH-A'], studentIds: [extra.id] });
    assert.ok(await ExamAssignment.findById(original.id), 'the unchanged batch is the same record');
    assert.equal(await count(), 2);

    await assign({ batches: [], studentIds: [extra.id] });
    assert.equal(await ExamAssignment.findById(original.id), null, 'the dropped batch is removed');
    assert.equal(await count(), 1);
  });

  it('preserves started scheduled exams when a student is unassigned from a batch', async () => {
    const exam = await createDraft();
    await putPaper(exam.id, sectionPaper()).expect(200);
    await request(app)
      .put(`${prefix}/exams/${exam.id}/assignments`)
      .set(auth(token))
      .send({ batches: ['BATCH-A'] })
      .expect(200);
    await request(app).post(`${prefix}/exams/${exam.id}/publish`).set(auth(token)).expect(200);
    await Exam.updateOne(
      { _id: exam.id },
      {
        $set: {
          scheduleStart: new Date(Date.now() - HOUR / 4),
          scheduleEnd: new Date(Date.now() + HOUR * 2),
        },
      },
    );
    const loginAs = async ({ email, password }) =>
      auth(
        (await request(app).post(`${prefix}/auth/login`).send({ email, password }).expect(200)).body
          .data.accessToken,
      );
    const student = await createUser({ role: ROLES.STUDENT });
    const other = await createUser({ role: ROLES.STUDENT });
    const studentAuth = await loginAs(student);
    const otherAuth = await loginAs(other);
    const admin = await loginAs(await createUser({ role: ROLES.ADMIN }));
    const start = (headers) =>
      request(app).post(`${prefix}/attempts/${exam.id}/start`).set(headers);
    const first = (await start(studentAuth).expect(201)).body.data;

    await request(app)
      .put(`${prefix}/batches/students`)
      .query({ name: 'BATCH-A' })
      .set(admin)
      .send({ removeStudentIds: [student.user.id, other.user.id] })
      .expect(200);
    const mine = await request(app).get(`${prefix}/attempts/mine`).set(studentAuth).expect(200);
    assert.equal(
      mine.body.data.items.find((item) => item.id === exam.id)?.attempt?.attemptId,
      first.id,
    );
    assert.equal((await start(studentAuth).expect(201)).body.data.id, first.id);
    await start(otherAuth).expect(403);
  });

  it('removes old orphaned uploads while preserving images on questions and snapshots', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'exam-question-images-'));
    try {
      const folder = join(directory, fixtureId, 'unsorted');
      await mkdir(folder, { recursive: true });
      const ids = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(24));
      const [orphan, recent, recycled, snapshotOnly] = ids.map((id) => `${id}-image.png`);
      for (const file of [orphan, recent, recycled, snapshotOnly]) {
        await writeFile(join(folder, file), '');
        if (file === recent) continue;
        const old = new Date(Date.now() - 8 * 24 * HOUR);
        await utimes(join(folder, file), old, old);
      }
      const reference = (file, index) => ({
        fileId: ids[index],
        url: `https://example.test/${file}`,
      });
      await Question.updateOne(
        { _id: questions[0].id },
        {
          $set: { explanation: { media: [reference(snapshotOnly, 3)] } },
        },
      );
      const exam = await createDraft();
      await putPaper(exam.id, sectionPaper()).expect(200);
      await request(app)
        .put(`${prefix}/exams/${exam.id}/assignments`)
        .set(auth(token))
        .send({ batches: ['BATCH-A'] })
        .expect(200);
      await request(app).post(`${prefix}/exams/${exam.id}/publish`).set(auth(token)).expect(200);
      await Question.updateOne(
        { _id: questions[0].id },
        {
          $set: { deletedAt: new Date(), explanation: { media: [reference(recycled, 2)] } },
        },
      );
      assert.equal(await cleanOrphanedQuestionImages(directory), 1);
      assert.deepEqual((await readdir(folder)).sort(), [recent, recycled, snapshotOnly].sort());
    } finally {
      // All files are owned by this test and the folder is created by mkdtemp.
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('records concurrent integrity strikes in order and submits on the third strike', async () => {
    const exam = await createDraft();
    const { user, email, password } = await createUser({ role: ROLES.STUDENT });
    const login = await request(app)
      .post(`${prefix}/auth/login`)
      .send({ email, password })
      .expect(200);
    const attempt = await ExamAttempt.create({
      examId: exam.id,
      studentId: user.id,
      snapshotVersion: 1,
      status: 'in_progress',
      startAt: new Date(),
      serverEndAt: new Date(Date.now() + HOUR),
      shuffleSeed: 'integrity',
    });
    const warnings = `${prefix}/attempts/${attempt.id}/integrity-warnings`;
    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(app)
          .post(warnings)
          .set(auth(login.body.data.accessToken))
          .send({ type: 'fullscreen_exit' })
          .expect(200),
      ),
    );
    assert.equal(responses.filter((response) => response.body.data.shouldSubmit).length, 1);
    const stored = await ExamAttempt.findById(attempt.id);
    assert.deepEqual(
      stored.integrityLogs.map((entry) => entry.warningNumber),
      [1, 2, 3],
    );
    assert.equal(stored.status, 'submitted');
  });

  it('publishes again after an interrupted publish left a snapshot behind', async () => {
    const exam = await createDraft();
    await putPaper(exam.id, sectionPaper()).expect(200);
    await request(app)
      .put(`${prefix}/exams/${exam.id}/assignments`)
      .set(auth(token))
      .send({ batches: ['BATCH-A'] })
      .expect(200);
    await request(app).post(`${prefix}/exams/${exam.id}/publish`).set(auth(token)).expect(200);
    await request(app).post(`${prefix}/exams/${exam.id}/unpublish`).set(auth(token)).expect(200);

    // Version 1 is stored, but the exam never recorded it, as if a publish died half way.
    await Exam.updateOne({ _id: exam.id }, { $set: { snapshotVersion: 0 } });

    const republished = expectStatus(
      await request(app).post(`${prefix}/exams/${exam.id}/publish`).set(auth(token)),
      200,
    );
    assert.equal(republished.body.data.snapshotVersion, 2, 'skips the version already taken');
  });

  it('summarises exams by stage and lists only published exams that have not ended', async () => {
    await createDraft();
    const published = await createDraft({ title: 'Ready to run' });
    await putPaper(published.id, sectionPaper()).expect(200);
    await request(app)
      .put(`${prefix}/exams/${published.id}/assignments`)
      .set(auth(token))
      .send({ batches: ['BATCH-A'] })
      .expect(200);
    await request(app).post(`${prefix}/exams/${published.id}/publish`).set(auth(token)).expect(200);

    const summary = expectStatus(
      await request(app).get(`${prefix}/exams/summary`).set(auth(token)),
      200,
    ).body.data;

    assert.equal(summary.counts.draft, 1);
    assert.equal(summary.counts.published, 1);
    assert.equal(summary.counts.archived, 0);
    assert.deepEqual(
      summary.upcoming.map((exam) => exam.title),
      ['Ready to run'],
    );
    assert.equal(summary.upcoming[0].assignmentCount, 1, 'one batch assigned');
  });

  it('refuses to publish while a section is empty', async () => {
    const exam = await createDraft();
    await putPaper(exam.id, {
      markingScheme: 'section',
      sections: [
        { title: 'A', marksPerQuestion: 1, questions: [{ questionId: questions[0].id }] },
        { title: 'Empty', marksPerQuestion: 1, questions: [] },
      ],
    }).expect(200);

    const response = await request(app)
      .post(`${prefix}/exams/${exam.id}/publish`)
      .set(auth(token))
      .expect(400);
    assert.equal(response.body.error.code, 'EXAM_NOT_READY');
    assert.ok(response.body.error.details.some((check) => check.code === 'NO_EMPTY_SECTIONS'));
  });

  it('lists exams with counts but without the paper', async () => {
    const exam = await createDraft();
    await putPaper(exam.id, sectionPaper()).expect(200);

    const list = expectStatus(await request(app).get(`${prefix}/exams`).set(auth(token)), 200);
    assert.equal(list.body.data[0].questionCount, 3);
    assert.equal(list.body.data[0].sectionCount, 2);
    assert.equal(list.body.data[0].questions, undefined);
    assert.equal(list.body.data[0].sections, undefined);
  });

  it('keeps teachers out of the exam builder', async () => {
    const { email, password } = await createUser({ role: ROLES.TEACHER });
    const teacher = await request(app).post(`${prefix}/auth/login`).send({ email, password });

    await request(app).get(`${prefix}/exams`).set(auth(teacher.body.data.accessToken)).expect(403);
  });
});
