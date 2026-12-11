import assert from 'node:assert/strict';

import { Types } from 'mongoose';
import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { User } from '#modules/users/user.model.js';

import { createSubject, createUser, PASSWORDS } from './helpers/factories.js';
import { after, before, describe, it } from './helpers/tenant.js';
import { app, expectStatus, prefix, setupTestEnv, teardownTestEnv } from './helpers/test-env.js';

const path = prefix + '/batches';
const data = (response) => response.body.data;
const expect = (code) => (response) => expectStatus(response, code);

async function signIn(role, batch) {
  const account = await createUser({ role, batch });
  const response = await request(app)
    .post(prefix + '/auth/login')
    .send({ email: account.email, password: account.password })
    .expect(expect(200));
  return { user: account.user, auth: { authorization: 'Bearer ' + data(response).accessToken } };
}

describe('organisation batch management', () => {
  before(setupTestEnv);
  after(teardownTestEnv);

  it('lists legacy groups, supports empty batches and moves multiple students atomically', async () => {
    const { auth } = await signIn(ROLES.ADMIN);
    const { auth: moderator } = await signIn(ROLES.MODERATOR);
    const first = (await createUser({ role: ROLES.STUDENT, batch: 'Legacy' })).user;
    const second = (await createUser({ role: ROLES.STUDENT, batch: 'Legacy' })).user;
    await SchoolClass.create({ code: 'CLASS-10', name: 'Class 10' });
    await createUser({ role: ROLES.STUDENT, batch: 'CLASS-10' });

    await request(app).get(path).set(moderator).expect(expect(403));
    await request(app).post(path).set(auth).send({ name: 'CLASS-10' }).expect(expect(409));
    const initial = data(await request(app).get(path).set(auth).expect(expect(200)));
    assert.deepEqual(initial, [{ name: 'Legacy', studentCount: 2, activeStudentCount: 2 }]);

    const created = data(
      await request(app).post(path).set(auth).send({ name: 'Studio / 10' }).expect(expect(201)),
    );
    assert.equal(created.studentCount, 0);
    await request(app).post(path).set(auth).send({ name: created.name }).expect(expect(409));
    const options = data(
      await request(app)
        .get(prefix + '/exams/batches')
        .set(auth)
        .expect(expect(200)),
    );
    assert.ok(options.some((option) => option.batch === created.name && option.studentCount === 0));

    const assign = (studentIds) =>
      request(app)
        .put(path + '/students')
        .query({ name: created.name })
        .set(auth)
        .send({ studentIds });
    await assign([first.id, new Types.ObjectId().toHexString()]).expect(expect(400));
    assert.equal((await User.findById(first.id)).batch, 'Legacy');
    assert.equal(data(await assign([first.id, second.id]).expect(expect(200))).assignedCount, 2);
    assert.equal(data(await assign([first.id, second.id]).expect(expect(200))).assignedCount, 0);
    assert.equal(await User.countDocuments({ batch: created.name }), 2);
    const afterMove = data(await request(app).get(path).set(auth).expect(expect(200)));
    assert.ok(afterMove.some((batch) => batch.name === 'Legacy' && batch.studentCount === 0));
    await request(app).delete(path).query({ name: 'Legacy' }).set(auth).expect(expect(204));

    const subject = await createSubject();
    const scheduleStart = new Date(Date.now() + 86_400_000);
    const paper = {
      title: 'Batch practice',
      subjectIds: [subject.id],
      subjectQuestionTargets: [{ subjectId: subject.id, count: 1 }],
      scheduleStart,
      scheduleEnd: new Date(+scheduleStart + 3_600_000),
      durationMinutes: 20,
    };
    const exam = data(
      await request(app)
        .post(prefix + '/exams')
        .set(auth)
        .send(paper)
        .expect(expect(201)),
    );
    const mock = data(
      await request(app)
        .post(prefix + '/mock-exams')
        .set(auth)
        .send(paper)
        .expect(expect(201)),
    );
    const assignments = prefix + '/exams/' + exam.id + '/assignments';
    const audience = prefix + '/mock-exams/' + mock.id + '/metadata';
    await request(app)
      .put(assignments)
      .set(auth)
      .send({ batches: [created.name] })
      .expect(expect(200));
    await request(app)
      .patch(audience)
      .set(auth)
      .send({ batches: [created.name] })
      .expect(expect(200));
    await request(app)
      .patch(path)
      .query({ name: created.name })
      .set(auth)
      .send({ name: 'Studio 10' })
      .expect(expect(200));
    assert.equal(await User.countDocuments({ batch: 'Studio 10' }), 2);
    assert.equal(await ExamAssignment.countDocuments({ examId: exam.id, batch: 'Studio 10' }), 1);
    assert.deepEqual((await MockExam.findById(mock.id)).organisationAudience.batches, [
      'Studio 10',
    ]);

    await request(app).post(path).set(auth).send({ name: 'Other group' }).expect(expect(201));
    await request(app)
      .put(path + '/students')
      .query({ name: 'Other group' })
      .set(auth)
      .send({ studentIds: [first.id, second.id] })
      .expect(expect(200));
    await request(app).delete(path).query({ name: 'Studio 10' }).set(auth).expect(expect(409));
    await request(app)
      .put(assignments)
      .set(auth)
      .send({ batches: [], studentIds: [] })
      .expect(expect(200));
    await request(app).patch(audience).set(auth).send({ batches: [] }).expect(expect(200));
    await request(app).delete(path).query({ name: 'Studio 10' }).set(auth).expect(expect(204));
    const remaining = data(await request(app).get(path).set(auth).expect(expect(200)));
    assert.equal(remaining.length, 1);
    const { createdAt, ...remainingBatch } = remaining[0];
    assert.ok(Number.isFinite(Date.parse(createdAt)));
    assert.deepEqual(remainingBatch, { name: 'Other group', studentCount: 2, activeStudentCount: 2 });
    await request(app).delete(path).query({ name: 'Other group' }).set(auth).expect(expect(204));
    assert.equal(
      await User.countDocuments({ _id: { $in: [first.id, second.id] }, batch: { $exists: false } }),
      2,
    );
  });

  it('paginates available students with search, batch and status filters', async () => {
    const { auth } = await signIn(ROLES.ADMIN);
    const add = async (email, batch) =>
      (
        await createUser({
          role: ROLES.STUDENT,
          fullName: 'Assignment candidate',
          email: email + '@exam.test',
          batch,
        })
      ).user;
    const first = await add('candidate.a', 'Filter source');
    const second = await add('candidate.b', 'Filter source');
    const disabled = await add('candidate.c', 'Filter source');
    await add('candidate.d', 'Filter target');
    await User.updateOne({ _id: disabled.id }, { $set: { status: 'disabled' } });

    const list = (query) =>
      request(app)
        .get(prefix + '/users')
        .set(auth)
        .query({ role: 'student', search: 'candidate.', excludeBatch: 'Filter target', ...query })
        .expect(expect(200));

    assert.equal((await list()).body.meta.total, 3);
    const options = { batch: 'Filter source', status: 'active', limit: 1, sort: 'fullName email' };
    const pageOne = await list(options);
    assert.equal(pageOne.body.meta.totalPages, 2);
    assert.deepEqual(
      data(pageOne).map(({ id }) => id),
      [first.id],
    );
    assert.deepEqual(
      data(await list({ ...options, page: 2 })).map(({ id }) => id),
      [second.id],
    );
    assert.deepEqual(data(await list({ batch: 'Filter target' })), []);
  });

  it('assigns and unassigns batches without changing class membership', async () => {
    const { auth } = await signIn(ROLES.ADMIN);
    const schoolClass = await SchoolClass.create({ code: 'CLASS-11', name: 'Class 11' });
    const legacy = (await createUser({ role: ROLES.STUDENT, batch: schoolClass.code })).user;
    const roster = await request(app)
      .post(path)
      .set(auth)
      .send({ name: 'Workshop' })
      .expect(expect(201));
    const batch = data(roster).name;
    const added = data(
      await request(app)
        .post(prefix + '/users')
        .set(auth)
        .send({
          role: ROLES.STUDENT,
          email: 'workshop-student@example.test',
          fullName: 'Workshop student',
          password: PASSWORDS.valid,
          classes: [schoolClass.id],
        })
        .expect(expect(201)),
    );
    assert.equal(added.batch, undefined);

    const list = (filters) =>
      request(app)
        .get(prefix + '/users')
        .set(auth)
        .query({ role: ROLES.STUDENT, classId: schoolClass.id, ...filters })
        .expect(expect(200));
    const initial = data(await list({ unassignedBatch: 'true' }));
    assert.deepEqual(new Set(initial.map(({ id }) => id)), new Set([legacy.id, added.id]));
    assert.ok(initial.every((user) => !user.batch && user.classes[0].id === schoolClass.id));

    const save = (body) =>
      request(app)
        .put(path + '/students')
        .query({ name: batch })
        .set(auth)
        .send(body);
    await save({ studentIds: [added.id] }).expect(expect(200));
    await save({ studentIds: [added.id], removeStudentIds: [added.id.toUpperCase()] }).expect(
      expect(422),
    );
    await save({
      studentIds: [legacy.id],
      removeStudentIds: [new Types.ObjectId().toString()],
    }).expect(expect(400));
    assert.equal((await User.findById(legacy.id)).batch, schoolClass.code);

    const changes = { studentIds: [legacy.id], removeStudentIds: [added.id] };
    assert.deepEqual(data(await save(changes).expect(expect(200))), {
      name: batch,
      assignedCount: 1,
      unassignedCount: 1,
    });
    assert.deepEqual(data(await save(changes).expect(expect(200))), {
      name: batch,
      assignedCount: 0,
      unassignedCount: 0,
    });
    assert.deepEqual(
      data(await list({ batch })).map(({ id }) => id),
      [legacy.id],
    );
    assert.deepEqual(
      data(await list({ unassignedBatch: 'true' })).map(({ id }) => id),
      [added.id],
    );
    assert.equal(String((await User.findById(legacy.id)).classes[0]), schoolClass.id);
    const picker = data(
      await request(app)
        .get(prefix + '/exams/batches')
        .set(auth)
        .expect(expect(200)),
    );
    assert.equal(picker.find((option) => option.batch === schoolClass.code).studentCount, 2);

    await request(app)
      .patch(prefix + '/users/' + legacy.id)
      .set(auth)
      .send({ batch: '' })
      .expect(expect(200));
    const account = data(
      await request(app)
        .get(prefix + '/users/' + legacy.id)
        .set(auth)
        .expect(expect(200)),
    );
    assert.equal(account.batch, undefined);
    assert.equal(account.classes[0].id, schoolClass.id);
  });
  it('checks Class/Course eligibility for batch membership', async () => {
    const { auth } = await signIn(ROLES.ADMIN);
    const a = await SchoolClass.create({ code: 'BATCH-CLASS-A', name: 'Batch Class A' });
    const b = await SchoolClass.create({ code: 'BATCH-CLASS-B', name: 'Batch Class B' });
    const eligible = (await createUser({ role: ROLES.STUDENT, classes: [b.id] })).user;
    const outsider = (await createUser({ role: ROLES.STUDENT })).user;
    const restricted = 'Multi-class test batch';
    const created = data(
      await request(app)
        .post(path)
        .set(auth)
        .send({ name: restricted, classIds: [a.id, b.id] })
        .expect(expect(201)),
    );
    assert.deepEqual(created.classIds, [a.id, b.id]);
    const assign = (ids) =>
      request(app)
        .put(path + '/students')
        .set(auth)
        .query({ name: restricted })
        .send({ studentIds: ids });
    await assign([eligible.id, outsider.id]).expect(expect(400));
    assert.notEqual((await User.findById(eligible.id)).batch, restricted);
    await assign([eligible.id]).expect(expect(200));
    await request(app)
      .patch(path)
      .query({ name: restricted })
      .set(auth)
      .send({ name: restricted, classIds: [a.id] })
      .expect(expect(409));
    await request(app)
      .patch(path)
      .query({ name: restricted })
      .set(auth)
      .send({ name: restricted, classIds: [b.id] })
      .expect(expect(200));
    const list = data(await request(app).get(path).set(auth).expect(expect(200)));
    assert.deepEqual(list.find(({ name }) => name === restricted).classIds, [b.id]);
    await request(app)
      .patch(prefix + '/users/' + eligible.id)
      .set(auth)
      .send({ classes: [] })
      .expect(expect(400));
    await request(app)
      .post(prefix + '/users')
      .set(auth)
      .send({
        fullName: 'Outside learner',
        email: 'outside-restricted@exam.test',
        password: PASSWORDS.valid,
        role: 'student',
        batch: restricted,
      })
      .expect(expect(400));
  });
});
