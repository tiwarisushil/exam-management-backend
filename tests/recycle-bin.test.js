import assert from 'node:assert/strict';
import { after, before, describe, it } from './helpers/tenant.js';

import { Types } from 'mongoose';
import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { Question } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { User } from '#modules/users/user.model.js';
import { createSubject, createUser } from './helpers/factories.js';
import {
  app,
  expectStatus,
  prefix,
  readRefreshCookie,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

const HOUR = 3_600_000;
const auth = (token) => ({ authorization: `Bearer ${token}` });

describe('recycle bin', () => {
  after(teardownTestEnv);

  let admin;
  let teacher;

  async function login(role, options) {
    const { user, email, password } = await createUser({ role, ...options });
    const response = expectStatus(
      await request(app).post(`${prefix}/auth/login`).send({ email, password }),
      200,
    );
    return { user, email, password, token: response.body.data.accessToken };
  }

  const as = (token) => ({
    get: (path) => request(app).get(`${prefix}${path}`).set(auth(token)),
    post: (path, body) => request(app).post(`${prefix}${path}`).set(auth(token)).send(body),
    del: (path) => request(app).delete(`${prefix}${path}`).set(auth(token)),
  });

  // Everything below is done as the admin unless a test says otherwise.
  const api = () => as(admin.token);

  /** Titles currently in the bin for one type. */
  async function inBin(type) {
    const response = expectStatus(await api().get(`/recycle-bin/${type}?limit=100`), 200);
    return response.body.data;
  }

  const newQuestion = (subject, createdBy, extra = {}) =>
    Question.create({
      subjectId: subject.id,
      type: 'true_false',
      stem: `A question ${Math.random()}`,
      stemText: `A question ${Math.random()}`,
      options: [
        { key: 'true', text: 'True' },
        { key: 'false', text: 'False' },
      ],
      correctAnswer: true,
      createdBy,
      ...extra,
    });

  const newExam = (createdBy, extra = {}) =>
    Exam.create({
      title: `Unit test ${Math.random()}`,
      scheduleStart: new Date(Date.now() + 24 * HOUR),
      scheduleEnd: new Date(Date.now() + 27 * HOUR),
      durationMinutes: 60,
      createdBy,
      ...extra,
    });

  before(async () => {
    await setupTestEnv();
    admin = await login(ROLES.ADMIN);
    teacher = await login(ROLES.TEACHER);
  });

  it('is for admins only', async () => {
    expectStatus(await as(teacher.token).get('/recycle-bin/summary'), 403);
    expectStatus(await as(teacher.token).get('/recycle-bin/question'), 403);
  });

  it('refuses a type it does not know, and an item that is not in the bin', async () => {
    expectStatus(await api().get('/recycle-bin/unicorn'), 422);

    const board = await Board.create({ code: 'BIN-NOT', name: 'Not deleted' });
    expectStatus(await api().post(`/recycle-bin/board/${board.id}/restore`), 404);
    expectStatus(await api().del(`/recycle-bin/board/${board.id}`), 404);
    assert.ok(await Board.exists({ _id: board.id }), 'a live item is never removed from here');
  });

  describe('boards', () => {
    it('hides a deleted board, lists it in the bin, and brings it back with its tags', async () => {
      const board = await Board.create({ code: 'BIN-B1', name: 'Board one' });
      const subject = await createSubject({ code: 'BIN-BS', name: 'Board subject' });
      const question = await newQuestion(subject, admin.user.id, { boardIds: [board._id] });

      expectStatus(await api().del(`/boards/${board.id}`), 204);

      expectStatus(await api().get(`/boards/${board.id}`), 404);
      const listed = expectStatus(await api().get('/boards?limit=100'), 200);
      assert.ok(!listed.body.data.some((item) => item.id === board.id));

      const binned = (await inBin('board')).find((item) => item.id === board.id);
      assert.equal(binned.title, 'BIN-B1 · Board one');
      assert.equal(binned.deletedBy.id, admin.user.id);

      const hidden = expectStatus(await api().get(`/questions/${question.id}`), 200);
      assert.deepEqual(hidden.body.data.boardIds, [], 'the tag is hidden while the board is');

      expectStatus(await api().post(`/recycle-bin/board/${board.id}/restore`), 200);

      expectStatus(await api().get(`/boards/${board.id}`), 200);
      const back = expectStatus(await api().get(`/questions/${question.id}`), 200);
      assert.equal(back.body.data.boardIds[0].id, board.id, 'the tag came back with the board');
      assert.ok(!(await inBin('board')).some((item) => item.id === board.id));
    });

    it('takes the tag off every question when deleted for good', async () => {
      const board = await Board.create({ code: 'BIN-B2', name: 'Board two' });
      const subject = await createSubject({ code: 'BIN-BS2', name: 'Board subject two' });
      const question = await newQuestion(subject, admin.user.id, { boardIds: [board._id] });

      expectStatus(await api().del(`/boards/${board.id}`), 204);
      expectStatus(await api().del(`/recycle-bin/board/${board.id}`), 204);

      assert.equal(
        await Board.exists({ _id: board.id }).setOptions({ includeDeleted: true }),
        null,
      );
      assert.deepEqual((await Question.findById(question.id)).boardIds, []);
    });
  });

  describe('classes', () => {
    it('can be deleted while an exam targets it, but not deleted for good', async () => {
      const item = await SchoolClass.create({ code: 'BIN-C1', name: 'Targeted class' });
      await newExam(admin.user.id, { classIds: [item._id] });

      expectStatus(await api().del(`/classes/${item.id}`), 204);

      const blocked = expectStatus(await api().del(`/recycle-bin/class/${item.id}`), 409);
      assert.equal(blocked.body.error.code, 'CLASS_IN_USE');
      assert.equal(blocked.body.error.details.exams, 1);

      expectStatus(await api().post(`/recycle-bin/class/${item.id}/restore`), 200);
      assert.ok(await SchoolClass.exists({ _id: item.id }));
    });

    it('takes the class off questions and teachers when deleted for good', async () => {
      const item = await SchoolClass.create({ code: 'BIN-C2', name: 'Unused class' });
      const subject = await createSubject({ code: 'BIN-CS', name: 'Class subject' });
      const question = await newQuestion(subject, admin.user.id, { classIds: [item._id] });
      const { user: other } = await createUser({ role: ROLES.TEACHER, classes: [item._id] });

      expectStatus(await api().del(`/classes/${item.id}`), 204);
      expectStatus(await api().del(`/recycle-bin/class/${item.id}`), 204);

      assert.deepEqual((await Question.findById(question.id)).classIds, []);
      assert.deepEqual((await User.findById(other.id)).classes, []);
    });
  });

  describe('subjects', () => {
    it('cannot be deleted while it still has questions or exams', async () => {
      const subject = await createSubject({ code: 'BIN-S1', name: 'Subject in use' });
      await newQuestion(subject, admin.user.id);
      await newExam(admin.user.id, { subjectIds: [subject._id] });

      const blocked = expectStatus(await api().del(`/subjects/${subject.id}`), 409);
      assert.equal(blocked.body.error.code, 'SUBJECT_IN_USE');
      assert.deepEqual(blocked.body.error.details, { questions: 1, exams: 1 });
      assert.ok(await Subject.exists({ _id: subject.id }));
    });

    it('keeps its teachers assigned in the bin, and restores them with it', async () => {
      const subject = await createSubject({ code: 'BIN-S2', name: 'Empty subject' });
      const { user: assigned } = await createUser({ role: ROLES.TEACHER, subjects: [subject._id] });

      expectStatus(await api().del(`/subjects/${subject.id}`), 204);
      assert.deepEqual(
        (await User.findById(assigned.id)).subjects.map(String),
        [subject.id],
        'the assignment is kept',
      );

      expectStatus(await api().post(`/recycle-bin/subject/${subject.id}/restore`), 200);
      const users = expectStatus(await api().get(`/subjects/${subject.id}/teachers`), 200);
      assert.deepEqual(
        users.body.data.map((entry) => entry.id),
        [assigned.id],
      );
    });

    it('is not deleted for good while anything, even in the bin, points at it', async () => {
      const subject = await createSubject({
        code: 'BIN-S3',
        name: 'Subject with a binned question',
      });
      const question = await newQuestion(subject, admin.user.id);

      expectStatus(await api().del(`/questions/${question.id}`), 204);
      expectStatus(await api().del(`/subjects/${subject.id}`), 204);

      const blocked = expectStatus(await api().del(`/recycle-bin/subject/${subject.id}`), 409);
      assert.equal(blocked.body.error.code, 'SUBJECT_IN_USE');
      assert.ok(await Question.exists({ _id: question.id }).setOptions({ includeDeleted: true }));
    });

    it('must be restored before the questions and exams that belong to it', async () => {
      const subject = await createSubject({ code: 'BIN-S4', name: 'Parent subject' });
      const question = await newQuestion(subject, admin.user.id);
      const exam = await newExam(admin.user.id, { subjectIds: [subject._id] });

      expectStatus(await api().del(`/questions/${question.id}`), 204);
      expectStatus(await api().del(`/exams/${exam.id}`), 204);
      expectStatus(await api().del(`/subjects/${subject.id}`), 204);

      const blockedQuestion = expectStatus(
        await api().post(`/recycle-bin/question/${question.id}/restore`),
        409,
      );
      assert.equal(blockedQuestion.body.error.code, 'PARENT_IN_BIN');
      expectStatus(await api().post(`/recycle-bin/exam/${exam.id}/restore`), 409);

      expectStatus(await api().post(`/recycle-bin/subject/${subject.id}/restore`), 200);
      expectStatus(await api().post(`/recycle-bin/question/${question.id}/restore`), 200);
      expectStatus(await api().post(`/recycle-bin/exam/${exam.id}/restore`), 200);
    });
  });

  describe('users', () => {
    it('refuses to delete your own account', async () => {
      const blocked = expectStatus(await api().del(`/users/${admin.user.id}`), 400);
      assert.equal(blocked.body.error.code, 'SELF_LOCKOUT');
      assert.ok(await User.exists({ _id: admin.user.id }));
    });

    it('signs a deleted account out and blocks login until it is restored', async () => {
      const { user: victim, email, password } = await createUser({ role: ROLES.TEACHER });
      const signedIn = expectStatus(
        await request(app).post(`${prefix}/auth/login`).send({ email, password }),
        200,
      );
      const refreshToken = readRefreshCookie(signedIn);

      expectStatus(await api().del(`/users/${victim.id}`), 204);

      // The session they already had cannot be renewed either.
      expectStatus(await request(app).post(`${prefix}/auth/refresh`).send({ refreshToken }), 401);

      expectStatus(await request(app).post(`${prefix}/auth/login`).send({ email, password }), 401);
      expectStatus(await api().get(`/users/${victim.id}`), 404);

      expectStatus(await api().post(`/recycle-bin/user/${victim.id}/restore`), 200);
      expectStatus(await request(app).post(`${prefix}/auth/login`).send({ email, password }), 200);
    });

    it('keeps what a deleted teacher created, and returns it with them', async () => {
      const { user: author } = await createUser({ role: ROLES.TEACHER });
      const subject = await createSubject({ code: 'BIN-U1', name: 'Teacher subject' });
      const question = await newQuestion(subject, author.id);

      expectStatus(await api().del(`/users/${author.id}`), 204);
      assert.equal(String((await Question.findById(question.id)).createdBy), author.id);

      expectStatus(await api().post(`/recycle-bin/user/${author.id}/restore`), 200);
      const shown = expectStatus(await api().get(`/questions/${question.id}`), 200);
      assert.equal(shown.body.data.createdBy.id, author.id);
    });

    it('does not let an email in the bin be used again', async () => {
      const { user: gone, email } = await createUser({ role: ROLES.TEACHER });
      expectStatus(await api().del(`/users/${gone.id}`), 204);

      const clash = expectStatus(
        await api().post('/users', {
          fullName: 'Someone Else',
          email,
          password: 'Passw0rd!Strong',
          role: 'teacher',
        }),
        409,
      );
      assert.equal(clash.body.error.code, 'EMAIL_TAKEN');
    });

    it('hands a teacher\u2019s work to the admin when deleted for good', async () => {
      const { user: author } = await createUser({ role: ROLES.TEACHER });
      const subject = await createSubject({ code: 'BIN-U2', name: 'Handover subject' });
      const question = await newQuestion(subject, author.id, { updatedBy: author.id });
      const exam = await newExam(author.id, { updatedBy: author.id });

      expectStatus(await api().del(`/users/${author.id}`), 204);
      expectStatus(await api().del(`/recycle-bin/user/${author.id}`), 204);

      assert.equal(
        await User.exists({ _id: author.id }).setOptions({ includeDeleted: true }),
        null,
      );
      const moved = await Question.findById(question.id);
      assert.equal(String(moved.createdBy), admin.user.id);
      assert.equal(String(moved.updatedBy), admin.user.id);
      assert.equal(String((await Exam.findById(exam.id)).createdBy), admin.user.id);
    });

    it('refuses to delete a student with attempts for good', async () => {
      const { user: attempted } = await createUser({ role: ROLES.STUDENT });
      const { user: fresh } = await createUser({ role: ROLES.STUDENT });
      const exam = await newExam(admin.user.id);
      await ExamAttempt.create({
        examId: exam.id,
        studentId: attempted.id,
        snapshotVersion: 1,
        startAt: new Date(),
        serverEndAt: new Date(Date.now() + HOUR),
        shuffleSeed: 'seed',
      });

      expectStatus(await api().del(`/users/${attempted.id}`), 204);
      expectStatus(await api().del(`/users/${fresh.id}`), 204);

      const blocked = expectStatus(await api().del(`/recycle-bin/user/${attempted.id}`), 409);
      assert.equal(blocked.body.error.code, 'STUDENT_HAS_ATTEMPTS');

      expectStatus(await api().del(`/recycle-bin/user/${fresh.id}`), 204);
      assert.equal(await User.exists({ _id: fresh.id }).setOptions({ includeDeleted: true }), null);
    });
  });

  describe('questions', () => {
    it('lets a teacher delete their own question; an admin can restore it', async () => {
      const subject = await createSubject({ code: 'BIN-Q1', name: 'Question subject' });
      const { user: owner, token } = await login(ROLES.TEACHER, { subjects: [] });
      await User.updateOne({ _id: owner.id }, { $set: { subjects: [subject._id] } });
      // Subjects travel in the access token, so sign in again to pick the new one up.
      const refreshed = await request(app)
        .post(`${prefix}/auth/login`)
        .send({ email: owner.email, password: 'Passw0rd!Strong' });
      const teacherToken = refreshed.body.data.accessToken ?? token;
      const question = await newQuestion(subject, owner.id);

      expectStatus(await as(teacherToken).del(`/questions/${question.id}`), 204);
      expectStatus(await as(teacherToken).get(`/questions/${question.id}`), 404);

      const listed = expectStatus(await api().get('/questions?limit=100'), 200);
      assert.ok(!listed.body.data.some((item) => item.id === question.id));

      expectStatus(await as(teacherToken).get('/recycle-bin/question'), 403);
      expectStatus(await api().post(`/recycle-bin/question/${question.id}/restore`), 200);
      expectStatus(await api().get(`/questions/${question.id}`), 200);
    });

    it('is not deleted for good while an exam paper uses it', async () => {
      const subject = await createSubject({ code: 'BIN-Q2', name: 'Paper subject' });
      const question = await newQuestion(subject, admin.user.id);
      await newExam(admin.user.id, {
        subjectIds: [subject._id],
        questions: [{ questionId: question._id, sectionId: new Types.ObjectId(), order: 0 }],
      });

      expectStatus(await api().del(`/questions/${question.id}`), 204);
      const blocked = expectStatus(await api().del(`/recycle-bin/question/${question.id}`), 409);
      assert.equal(blocked.body.error.code, 'QUESTION_IN_USE');
    });

    it('is deleted for good when nothing uses it', async () => {
      const subject = await createSubject({ code: 'BIN-Q3', name: 'Lonely subject' });
      const question = await newQuestion(subject, admin.user.id);

      expectStatus(await api().del(`/questions/${question.id}`), 204);
      expectStatus(await api().del(`/recycle-bin/question/${question.id}`), 204);
      assert.equal(
        await Question.exists({ _id: question.id }).setOptions({ includeDeleted: true }),
        null,
      );
    });
  });

  describe('exams', () => {
    it('moves a draft to the bin and restores it', async () => {
      const exam = await newExam(admin.user.id);

      expectStatus(await api().del(`/exams/${exam.id}`), 204);
      expectStatus(await api().get(`/exams/${exam.id}`), 404);
      const listed = expectStatus(await api().get('/exams?limit=100'), 200);
      assert.ok(!listed.body.data.some((item) => item.id === exam.id));

      expectStatus(await api().post(`/recycle-bin/exam/${exam.id}/restore`), 200);
      expectStatus(await api().get(`/exams/${exam.id}`), 200);
    });

    it('does not delete a published exam', async () => {
      const exam = await newExam(admin.user.id, { status: 'published' });

      const blocked = expectStatus(await api().del(`/exams/${exam.id}`), 409);
      assert.equal(blocked.body.error.code, 'EXAM_NOT_DRAFT');
    });

    it('is deleted for good from the bin', async () => {
      const exam = await newExam(admin.user.id);

      expectStatus(await api().del(`/exams/${exam.id}`), 204);
      expectStatus(await api().del(`/recycle-bin/exam/${exam.id}`), 204);
      assert.equal(await Exam.exists({ _id: exam.id }).setOptions({ includeDeleted: true }), null);
    });
  });

  it('counts what is in the bin, by type', async () => {
    const before = expectStatus(await api().get('/recycle-bin/summary'), 200).body.data;

    const board = await Board.create({ code: 'BIN-SUM', name: 'Counted board' });
    expectStatus(await api().del(`/boards/${board.id}`), 204);

    const after = expectStatus(await api().get('/recycle-bin/summary'), 200).body.data;
    assert.equal(after.board, before.board + 1);
    assert.equal(after.class, before.class);
    assert.deepEqual(Object.keys(after).sort(), [
      'board',
      'class',
      'exam',
      'mock_exam',
      'question',
      'subject',
      'topic',
      'user',
    ]);
  });
});
