import {Topic} from '#modules/topics/topic.model.js';
import { reserveIndividualQuota, consumeQuestionQuota, releaseQuestionQuota } from '#modules/questions/question-generation.quota.js';
import { Exam } from '#modules/exams/exam.model.js';
import { getRedis } from '#loaders/redis.js';
import assert from 'node:assert/strict';
import process from 'node:process';
import { createHmac,randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Types } from 'mongoose';
import request from 'supertest';

import { ROLES } from '#config/constants.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Board } from '#modules/boards/board.model.js';
import { recoverAttempts } from '#jobs/attempt-recovery.js';
import { cleanOrphanedQuestionImages } from './helpers/legacy-media-cleanup.js';
import { gradingProcessor } from '#jobs/processors/grading.processor.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { writeLiveAnswers } from '#modules/attempts/attempt-redis.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { PaperQuestionSnapshot } from '#modules/exams/paper-question-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { PlatformAdmin } from '#modules/organisations/models.js';
import {
  PLATFORM_LEARNER_SCOPE,
  withPlatformScope,
} from '#modules/organisations/platform-scope.js';
import { PlatformQuestion, Question } from '#modules/questions/question.model.js';
import { hashPassword } from '#utils/password.js';

import { createSubject, createUser, PASSWORDS } from './helpers/factories.js';
import { after, before, beforeEach, describe, it } from './helpers/tenant.js';
import {
  app,
  prefix,
  root,
  resetState,
  setupTestEnv,
  teardownTestEnv,
} from './helpers/test-env.js';

const individual = root + '/individual';
const platform = root + '/platform';
const learning = platform + '/learning';
const bearer = (token) => ({ authorization: 'Bearer ' + token });
const data = (response) => response.body.data;
const status = (expected) => (response) =>
  assert.equal(response.status, expected, JSON.stringify(response.body));

function paper(...questions) {
  return {
    markingScheme: 'section',
    sections: [{ title: 'Section A', marksPerQuestion: 1, questions }],
  };
}

const window = () => ({
  scheduleStart: new Date(Date.now() + 86_400_000).toISOString(),
  scheduleEnd: new Date(Date.now() + 86_400_000 + 3_600_000).toISOString(),
  durationMinutes: 20,
});

describe('Individual learning and the Global bank', () => {
  before(setupTestEnv);
  after(teardownTestEnv);

  let superAdmin;
  let organisation;
  let subject;
  let topic;
  let question;

  beforeEach(async () => {
    await resetState();
    const password = PASSWORDS.valid;
    await PlatformAdmin.create({
      email: 'platform@exam.test',
      passwordHash: await hashPassword(password),
    });
    superAdmin = bearer(
      data(
        await request(app)
          .post(platform + '/login')
          .send({ email: 'platform@exam.test', password })
          .expect(status(200)),
      ).accessToken,
    );

    const staff = await createUser();
    organisation = bearer(
      data(
        await request(app)
          .post(prefix + '/auth/login')
          .send({ email: staff.email, password })
          .expect(status(200)),
      ).accessToken,
    );

    subject = data(
      await request(app)
        .post(learning + '/subjects')
        .set(superAdmin)
        .send({ code: 'GLOBAL', name: 'Global curriculum' })
        .expect(status(201)),
    );
    topic = data(
      await request(app)
        .post(learning + '/topics')
        .set(superAdmin)
        .send({ subjectId: subject.id, name: 'Energy' })
        .expect(status(201)),
    );
    const schoolClass = data(
      await request(app)
        .post(learning + '/classes')
        .set(superAdmin)
        .send({ code: 'GCLASS', name: 'Global class' })
        .expect(status(201)),
    );
    const board = data(
      await request(app)
        .post(learning + '/boards')
        .set(superAdmin)
        .send({ code: 'GBOARD', name: 'Global board' })
        .expect(status(201)),
    );
    question = data(
      await request(app)
        .post(learning + '/questions')
        .set(superAdmin)
        .send({
          subjectId: subject.id,
          topicIds: [topic.id],
          boardIds: [board.id],
          classIds: [schoolClass.id],
          difficulty: 'easy',
          type: 'mcq_single',
          stem: 'Original Global question',
          options: [
            { key: 'a', text: 'One' },
            { key: 'b', text: 'Two' },
          ],
          correctAnswer: 'a',
        })
        .expect(status(201)),
    );
  });

  async function signup(email, academicProfile = {}) {
    const challenge = await request(app)
      .post(individual + '/auth/register')
      .send({
        fullName: 'Individual Learner',
        email,
        academicProfile,
      })
      .expect(status(202));
    assert.equal(challenge.headers['set-cookie'], undefined);
    const session = await request(app)
      .post(individual + '/auth/login')
      .send({ challengeId: data(challenge).challengeId, code: '654321' })
      .expect(status(200));
    assert.equal(data(session).user.role, 'individual');
    assert.match(session.headers['set-cookie'][0], /Path=\/api\/v1\/individual\/auth/);
    return { session, token: bearer(data(session).accessToken) };
  }

  it('lets only platform admins suspend and re-enable individuals', async () => {
    const { token, session } = await signup('suspend@exam.test');
    const accounts = learning + '/accounts';
    const account = async () =>
      data(await request(app).get(accounts).set(superAdmin).expect(status(200)))[0];
    const path = accounts + '/' + (await account())._id + '/status';
    const change = (value, actor = superAdmin) =>
      request(app).patch(path).set(actor).send({ status: value });
    await change('disabled', token).expect(status(403));
    await change('invalid').expect(status(422));
    await change('disabled').expect(status(200));
    assert.equal((await account()).status, 'disabled');
    const filtered = async (value) =>
      (await request(app).get(accounts).set(superAdmin).query({ status: value }).expect(status(200)))
        .body.meta.total;
    assert.equal(await filtered('suspended'), 1);
    assert.equal(await filtered('enabled'), 0);
    await request(app)
      .get(individual + '/profile')
      .set(token)
      .expect(status(403));
    await change('active').expect(status(200));
    assert.equal((await account()).status, 'active');
    assert.equal(await filtered('enabled'), 1);
    assert.equal(await filtered('suspended'), 0);
    await request(app)
      .post(individual + '/auth/refresh')
      .set('Cookie', session.headers['set-cookie'][0].split(';')[0])
      .send({})
      .expect(status(401));
    // Simulate the end of the signup OTP cooldown for this test account.
    await getRedis().del('individual:auth:otp-resend:suspend@exam.test');
    const challenge = await request(app)
      .post(individual + '/auth/otp/request')
      .send({ email: 'suspend@exam.test' })
      .expect(status(202));
    await request(app)
      .post(individual + '/auth/login')
      .send({ challengeId: data(challenge).challengeId, code: '654321' })
      .expect(status(200));
  });

  it('lets only platform admins permanently delete an individual', async () => {
    const { token } = await signup('remove@exam.test');
    const accounts = learning + '/accounts';
    const list = async () =>
      data(await request(app).get(accounts).set(superAdmin).expect(status(200)));
    const [{ _id: id }] = await list();
    const path = accounts + '/' + id;
    await request(app).delete(path).set(token).expect(status(403));
    await request(app).delete(path).set(superAdmin).expect(status(204));
    assert.deepEqual(await list(), []);
    await request(app)
      .get(individual + '/profile')
      .set(token)
      .expect(status(403));
    await request(app).delete(path).set(superAdmin).expect(status(404));
    await request(app)
      .post(learning + '/recycle-bin/user/' + id + '/restore')
      .set(superAdmin)
      .expect(status(422));
    assert.deepEqual(await list(), []);
  });

  it('protects bundle trials and verifies one-time purchases across shared tests and archives', async (t) => {
    const previous = process.env.FREE_INDIVIDUAL_BUNDLES;
    t.after(() => {
      if (previous === undefined) delete process.env.FREE_INDIVIDUAL_BUNDLES;
      else process.env.FREE_INDIVIDUAL_BUNDLES = previous;
    });
    process.env.FREE_INDIVIDUAL_BUNDLES = 'true';
    const { token } = await signup('bundle@exam.test');
    const other = await signup('other@exam.test');
    const admin = learning + '/bundles',
      store = individual + '/bundles';
    const createMock = async (title) => {
      const mock = data(
        await request(app)
          .post(learning + '/mock-exams')
          .set(superAdmin)
          .send({
            title,
            subjectIds: [subject.id],
            subjectQuestionTargets: [{ subjectId: subject.id, count: 1 }],
            durationMinutes: 20,
          })
          .expect(status(201)),
      );
      const path = learning + '/mock-exams/' + mock.id;
      await request(app)
        .put(path + '/paper')
        .set(superAdmin)
        .send(paper({ questionId: question.id }))
        .expect(status(200));
      await request(app)
        .post(path + '/publish')
        .set(superAdmin)
        .expect(status(200));
      return mock.id;
    };
    const trial = await createMock('Bundle trial'),
      paid = await createMock('Paid mock'),
      free = await createMock('Free mock');
    const body = {
      name: 'Bundle A',
      tests: [
        { mockId: trial, trial: true },
        { mockId: paid, trial: false },
      ],
      amountMinor: 49900,
      status: 'published',
    };
    await request(app).post(admin).set(token).send(body).expect(status(403));
    await request(app)
      .post(admin)
      .set(superAdmin)
      .send({ ...body, amountMinor: 0 })
      .expect(status(400));
    await request(app)
      .post(admin)
      .set(superAdmin)
      .send({ ...body, tests: body.tests.slice(1) })
      .expect(status(400));
    const bundle = data(
      await request(app).post(admin).set(superAdmin).send(body).expect(status(201)),
    );
    const second = data(
      await request(app)
        .post(admin)
        .set(superAdmin)
        .send({ ...body, name: 'Bundle B' })
        .expect(status(201)),
    );
    const publicSeries = async () =>
      data(
        await request(app)
          .get(individual + '/catalog')
          .expect(status(200)),
      ).series;
    const freeListings = await publicSeries();
    assert.equal(freeListings.length, 2);
    assert.ok(freeListings.every((b) => b.amountMinor === 0 && b.tests.every((t) => !t.trial)));
    process.env.FREE_INDIVIDUAL_BUNDLES = 'false';
    const listings = await publicSeries();
    assert.equal(listings.length, 2);
    assert.deepEqual(
      listings[0].tests.map((row) => row.trial),
      [true, false],
    );
    assert.deepEqual(Object.keys(listings[0].tests[0]).sort(), [
      'duration',
      'id',
      'marks',
      'subjectIds',
      'title',
      'trial',
    ]);
    assert.equal(listings[0].protectedIds, undefined);
    const path = store + '/' + bundle._id;
    const detail = async () => data(await request(app).get(path).set(token).expect(status(200)));
    const categoriesPath = learning + '/exam-categories';
    const addCategory = (args) => request(app).post(categoriesPath).set(superAdmin).send(args);
    await request(app).post(categoriesPath).set(token).send({ name: 'JEE' }).expect(status(403));
    const jee = data(
      await addCategory({
        name: 'JEE',
        icon: 'engineering',
        bundleIds: [bundle._id, second._id],
      }).expect(status(201)),
    );
    const neet = data(await addCategory({ name: 'NEET', icon: 'medical' }).expect(status(201)));
    await addCategory({ name: ' jee ' }).expect(status(409));
    await addCategory({ name: 'Invalid', bundleIds: [new Types.ObjectId().toString()] }).expect(
      status(400),
    );
    const publicCategories = async () =>
      data(
        await request(app)
          .get(individual + '/catalog')
          .expect(status(200)),
      ).categories;
    assert.deepEqual(
      (await publicCategories()).map((c) => c.name),
      ['JEE', 'NEET'],
    );
    assert.ok((await publicSeries()).every((b) => b.categoryIds.includes(jee._id)));
    await request(app)
      .patch(admin + '/' + bundle._id)
      .set(superAdmin)
      .send({ ...body, categoryIds: [jee._id, neet._id] })
      .expect(status(200));
    assert.deepEqual(
      (await detail()).categories.map((c) => c.name),
      ['JEE', 'NEET'],
    );
    await request(app)
      .patch(categoriesPath + '/' + jee._id)
      .set(superAdmin)
      .send({ bundleIds: [second._id] })
      .expect(status(200));
    assert.deepEqual(
      (await detail()).categories.map((c) => c.name),
      ['NEET'],
    );
    await request(app)
      .patch(categoriesPath + '/' + neet._id)
      .set(superAdmin)
      .send({ active: false })
      .expect(status(200));
    assert.deepEqual(
      (await publicCategories()).map((c) => c.name),
      ['JEE'],
    );
    assert.deepEqual((await detail()).categories, []);
    process.env.FREE_INDIVIDUAL_BUNDLES = 'true';
    assert.equal((await detail()).amountMinor, 0);
    assert.deepEqual((await detail()).tests.map((x) => x.access), ['available', 'available']);
    await request(app).post(path + '/checkout').set(token).expect(status(409));
    process.env.FREE_INDIVIDUAL_BUNDLES = 'false';
    assert.deepEqual(
      (await detail()).tests.map((x) => x.access),
      ['trial', 'bundle_required'],
    );
    const attempt = (id, action = 'start') =>
      request(app)
        .post(individual + '/attempts/mock/' + id + '/' + action)
        .set(token);
    await attempt(free, 'enrol').expect(status(201));
    await attempt(paid, 'enrol').expect(status(403));
    await attempt(paid).expect(status(403));
    await attempt(trial, 'enrol').expect(status(201));
    const starts = await Promise.all([attempt(trial), attempt(trial)]);
    assert.ok(starts.every((r) => [201, 409].includes(r.status)));
    const started = data(starts.find((r) => r.status === 201));
    assert.equal(data(await attempt(trial).expect(status(201))).id, started.id);
    assert.equal((await detail()).tests[0].access, 'resume');
    const attemptPath = individual + '/attempts/' + started.id;
    await request(app)
      .post(attemptPath + '/submit')
      .set(token)
      .send({})
      .expect(status(200));
    await attempt(trial).expect(status(403));
    assert.equal(
      data(
        await request(app)
          .get(attemptPath + '/status')
          .set(token)
          .expect(status(200)),
      ).trialBundleId,
      bundle._id,
    );
    const env = {
      RAZORPAY_KEY_ID: 'rzp_test_fake',
      RAZORPAY_KEY_SECRET: 'testSecret',
      RAZORPAY_WEBHOOK_SECRET: 'testWebhook',
    };
    for (const [k, v] of Object.entries(env)) {
      const old = process.env[k];
      t.after(() => {
        if (old === undefined) delete process.env[k];
        else process.env[k] = old;
      });
      process.env[k] = v;
    }
    const payment = {
      id: 'pay_123',
      order_id: 'order_123',
      amount: 49900,
      currency: 'INR',
      status: 'failed',
    };
    let orders = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.endsWith('/orders')) {
        orders++;
        const order = JSON.parse(options.body);
        return Response.json({ ...order, id: orders === 1 ? 'order_123' : 'order_456' });
      }
      assert.ok(url.endsWith('/payments/pay_123'));
      return Response.json(payment);
    });
    for (let i = 0; i < 2; i++) {
      const order = data(
        await request(app)
          .post(path + '/checkout')
          .set(token)
          .send({ amount: 1 })
          .expect(status(200)),
      );
      assert.equal(order.amount, 49900);
    }
    assert.equal(orders, 1);
    const sign = (payload, key) => createHmac('sha256', key).update(payload).digest('hex');
    const callback = {
      razorpay_payment_id: 'pay_123',
      razorpay_order_id: 'order_123',
      razorpay_signature: sign('order_123|pay_123', env.RAZORPAY_KEY_SECRET),
    };
    const verify = () =>
      request(app)
        .post(path + '/verify')
        .set(token);
    await verify()
      .send({ ...callback, razorpay_signature: 'bad' })
      .expect(status(403));
    await verify().send(callback).expect(status(409));
    await attempt(paid).expect(status(403));
    payment.status = 'captured';
    await verify().send(callback).expect(status(200));
    await verify().send(callback).expect(status(200));
    const event = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: payment } },
    });
    const webhook = (signature) =>
      request(app)
        .post(store + '/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signature)
        .send(event);
    await webhook('bad').expect(status(403));
    await webhook(sign(event, env.RAZORPAY_WEBHOOK_SECRET)).expect(status(200));
    await request(app)
      .post(path + '/checkout')
      .set(token)
      .expect(status(409));
    await request(app)
      .post(learning + '/mock-exams/' + paid + '/unpublish')
      .set(superAdmin)
      .expect(status(409));
    await attempt(paid, 'enrol').expect(status(201));
    await attempt(trial).expect(status(201));
    assert.deepEqual(
      data(
        await request(app)
          .get(store + '/' + second._id)
          .set(token)
          .expect(status(200)),
      ).tests.map((t) => t.access),
      ['bundle_required', 'bundle_required'],
    );
    for (const id of [trial, paid]) {
      await attempt(id, 'enrol').send({ bundleId: second._id }).expect(status(403));
      await attempt(id).send({ bundleId: second._id }).expect(status(403));
    }
    const sales = data(
      await request(app)
        .get(admin + '/sales')
        .set(superAdmin)
        .expect(status(200)),
    );
    assert.deepEqual(sales.stats[bundle._id], {
      participants: 1,
      purchases: 1,
      revenue: 49900,
      converted: 1,
    });

    const otherPath = store + '/' + second._id;
    await request(app)
      .post(individual + '/attempts/mock/' + trial + '/enrol')
      .set(other.token)
      .expect(status(201));
    const otherTrial = data(
      await request(app)
        .post(individual + '/attempts/mock/' + trial + '/start')
        .set(other.token)
        .send({ bundleId: second._id })
        .expect(status(201)),
    );
    assert.equal(
      data(
        await request(app)
          .get(individual + '/attempts/' + otherTrial.id + '/status')
          .set(other.token),
      ).trialBundleId,
      second._id,
    );
    await request(app)
      .post(otherPath + '/checkout')
      .set(other.token)
      .expect(status(200));
    const notify = (amount) => {
      const payload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: { entity: { ...payment, id: 'pay_456', order_id: 'order_456', amount } },
        },
      });
      return request(app)
        .post(store + '/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sign(payload, env.RAZORPAY_WEBHOOK_SECRET))
        .send(payload);
    };
    await notify(1).expect(status(409));
    await notify(49900).expect(status(200));
    await notify(49900).expect(status(200));
    assert.equal(
      data(await request(app).get(otherPath).set(other.token)).purchase.paymentId,
      'pay_456',
    );
    const outsider = await signup('outside@exam.test');
    for (const id of [bundle._id, second._id])
      await request(app)
        .patch(admin + '/' + id)
        .set(superAdmin)
        .send({ ...body, status: 'archived' })
        .expect(status(200));
    assert.equal(
      data(
        await request(app)
          .get(store + '/owned')
          .set(token)
          .expect(status(200)),
      ).length,
      1,
    );
    assert.deepEqual(await publicSeries(), []);
    await request(app).get(path).set(other.token).expect(status(404));
    await request(app)
      .post(individual + '/attempts/mock/' + paid + '/enrol')
      .set(outsider.token)
      .expect(status(403));
    await attempt(paid).expect(status(201));
  });

  it('gives Super Admin curriculum screens counts from the Global bank', async () => {
    for (const catalog of ['subjects', 'classes', 'boards']) {
      const metrics = data(
        await request(app)
          .get(learning + '/admin/' + catalog)
          .set(superAdmin)
          .expect(status(200)),
      );
      assert.equal(metrics.length, 1);
      assert.equal(metrics[0].activeQuestionCount, 1);

      const local = data(
        await request(app)
          .get(prefix + '/admin/' + catalog)
          .set(organisation)
          .expect(status(200)),
      );
      assert.deepEqual(local, []);
      await request(app)
        .get(learning + '/admin/' + catalog)
        .set(organisation)
        .expect(status(403));
    }
  });

  it('limits organisation mocks by batch or class and keeps plan metadata platform-only', async () => {
    await request(app)
      .post(prefix + '/subjects/' + subject.id + '/membership')
      .set(organisation)
      .expect(status(200));
    const [paperClass, audienceClass] = await SchoolClass.create([
      { code: 'CLASS-9', name: 'Class 9' },
      { code: 'CLASS-10', name: 'Class 10' },
    ]);
    const students = await Promise.all(
      ['BATCH-A', 'CLASS-10', 'CLASS-9'].map((batch) => createUser({ role: ROLES.STUDENT, batch })),
    );
    const [batchStudent, classStudent, outsider] = await Promise.all(
      students.map(async ({ email, password }) =>
        bearer(
          data(
            await request(app)
              .post(prefix + '/auth/login')
              .send({ email, password })
              .expect(status(200)),
          ).accessToken,
        ),
      ),
    );

    const mock = data(
      await request(app)
        .post(prefix + '/mock-exams')
        .set(organisation)
        .send({
          title: 'School practice',
          subjectIds: [subject.id],
          subjectQuestionTargets: [{ subjectId: subject.id, count: 1 }],
          classIds: [paperClass.id],
          durationMinutes: 20,
        })
        .expect(status(201)),
    );
    const mockPath = prefix + '/mock-exams/' + mock.id;
    const attemptPath = prefix + '/attempts/mock/' + mock.id;
    assert.equal(mock.scheduleStart, undefined);
    assert.equal(mock.scheduleEnd, undefined);
    await request(app)
      .patch(mockPath)
      .set(organisation)
      .send({ durationMinutes: 12 })
      .expect(status(200));
    const catalog = async (student) =>
      data(
        await request(app)
          .get(prefix + '/attempts/catalog')
          .set(student)
          .expect(status(200)),
      ).mocks;

    await request(app)
      .put(mockPath + '/paper')
      .set(organisation)
      .send(paper({ questionId: question.id, source: 'global' }))
      .expect(status(200));

    // Previously stored commercial fields never affect or appear on organisation mock responses.
    await MockExam.updateOne(
      { _id: mock.id },
      {
        $set: {
          price: { amountMinor: 5000, currency: 'INR' },
          planIds: [new Types.ObjectId()],
        },
      },
    );
    // Existing mocks can still have legacy timing metadata in storage.
    await MockExam.collection.updateOne(
      { _id: new Types.ObjectId(mock.id) },
      { $set: { ...window(), durationMinutes: 12, 'settings.graceSeconds': 120 } },
    );
    const published = data(
      await request(app)
        .post(mockPath + '/publish')
        .set(organisation)
        .expect(status(200)),
    );
    assert.equal(published.price, undefined);
    assert.equal(published.planIds, undefined);
    assert.equal(published.scheduleStart, undefined);
    assert.equal(published.scheduleEnd, undefined);
    assert.equal(published.settings.graceSeconds, undefined);
    assert.equal((await catalog(outsider))[0].id, mock.id);
    assert.equal((await catalog(outsider))[0].price, undefined);
    assert.equal((await catalog(outsider))[0].scheduleStart, undefined);

    await request(app)
      .get(prefix + '/mock-exams/plans')
      .set(organisation)
      .expect(status(422));
    await request(app)
      .patch(mockPath + '/metadata')
      .set(organisation)
      .send({ batches: ['BATCH-A'], price: null, planIds: [] })
      .expect(status(422));
    await request(app)
      .patch(mockPath + '/metadata')
      .set(organisation)
      .send({ batches: ['UNKNOWN'] })
      .expect(status(400));
    await request(app)
      .patch(mockPath + '/metadata')
      .set(organisation)
      .send({ classIds: [new Types.ObjectId().toHexString()] })
      .expect(status(400));
    await request(app)
      .patch(mockPath + '/metadata')
      .set(organisation)
      .send({ batches: ['BATCH-A'], classIds: [audienceClass.id] })
      .expect(status(200));

    assert.equal((await catalog(batchStudent))[0].id, mock.id);
    assert.equal((await catalog(classStudent))[0].id, mock.id);
    assert.deepEqual(await catalog(outsider), []);
    for (const changes of [
      { studentIds: [students[1].user.id] },
      { removeStudentIds: [students[1].user.id] },
    ]) {
      await request(app)
        .put(prefix + '/batches/students')
        .query({ name: 'BATCH-A' })
        .set(organisation)
        .send(changes)
        .expect(status(200));
      assert.equal((await catalog(classStudent))[0].id, mock.id);
    }
    await request(app)
      .post(attemptPath + '/enrol')
      .set(outsider)
      .expect(status(404));
    await request(app)
      .post(attemptPath + '/start')
      .set(outsider)
      .expect(status(404));

    await request(app)
      .post(attemptPath + '/enrol')
      .set(batchStudent)
      .expect(status(201));
    const attempt = data(
      await request(app)
        .post(attemptPath + '/start')
        .set(batchStudent)
        .expect(status(201)),
    );
    assert.equal(Date.parse(attempt.serverEndAt) - Date.parse(attempt.startAt), 12 * 60_000);
    await request(app)
      .patch(mockPath + '/metadata')
      .set(organisation)
      .send({ batches: [] })
      .expect(status(200));
    assert.equal((await catalog(classStudent))[0].id, mock.id);
    assert.deepEqual(await catalog(batchStudent), []);

    const mine = data(
      await request(app)
        .get(prefix + '/attempts/mine')
        .set(batchStudent)
        .expect(status(200)),
    ).items[0];
    assert.equal(mine.locked, true);
    assert.equal(mine.canRetake, false);
    assert.equal(
      data(
        await request(app)
          .post(attemptPath + '/start')
          .set(batchStudent)
          .expect(status(201)),
      ).id,
      attempt.id,
    );
    await request(app)
      .post(prefix + '/attempts/' + attempt.id + '/submit')
      .set(batchStudent)
      .send({})
      .expect(status(200));
    await request(app)
      .post(attemptPath + '/start')
      .set(batchStudent)
      .expect(status(404));

    await request(app)
      .patch(mockPath + '/metadata')
      .set(organisation)
      .send({ classIds: [] })
      .expect(status(200));
    assert.equal((await catalog(outsider))[0].id, mock.id);
  });

  it('isolates signup, sessions and plans, and pins open attempts after plan removal', async () => {
    await request(app)
      .get(learning + '/academic-options')
      .set(superAdmin)
      .expect(status(404));
    const course = data(
      await request(app)
        .post(learning + '/classes')
        .set(superAdmin)
        .send({ code: 'NEET-2027', name: 'NEET 2027' })
        .expect(status(201)),
    );
    const plan = data(
      await request(app)
        .post(learning + '/plans')
        .set(superAdmin)
        .send({ name: 'Individual Plus', monthlyAiQuestionLimit: 5 })
        .expect(status(201)),
    );
    const { token, session } = await signup('individual@exam.test', { classId: course.id });
    await request(app)
      .patch(individual + '/academic-profile')
      .set(token)
      .send({ batchId: course.id })
      .expect(status(422));
    const other = await signup('other@exam.test');
    const curriculum = data(
      await request(app)
        .get(individual + '/curriculum')
        .expect(status(200)),
    );
    assert.deepEqual(Object.keys(curriculum).sort(), ['boards', 'classes']);
    await request(app)
      .get(prefix + '/profile')
      .set(token)
      .expect(status(401));
    await request(app)
      .get(individual + '/profile')
      .set(organisation)
      .expect(status(401));
    await request(app)
      .get(learning + '/accounts')
      .set(token)
      .expect(status(403));
    await request(app)
      .get(individual + '/attempts/mine')
      .set(token)
      .expect(200, { success: true, data: { items: [] } });
    assert.equal(
      data(
        await request(app)
          .get(platform + '/plans')
          .set(superAdmin)
          .expect(status(200)),
      ).some((row) => row._id === plan._id),
      false,
    );

    const mock = data(
      await request(app)
        .post(learning + '/mock-exams')
        .set(superAdmin)
        .send({
          title: 'Super Admin mock',
          subjectIds: [subject.id],
          subjectQuestionTargets: [{ subjectId: subject.id, count: 1 }],
          durationMinutes: 20,
        })
        .expect(status(201)),
    );
    const mockPath = learning + '/mock-exams/' + mock.id;
    await request(app)
      .put(mockPath + '/paper')
      .set(superAdmin)
      .send(paper({ questionId: question.id }))
      .expect(status(200));
    await request(app)
      .post(mockPath + '/publish')
      .set(superAdmin)
      .expect(status(200));
    await request(app)
      .patch(mockPath + '/metadata')
      .set(superAdmin)
      .send({
        eligibility: { classIds: [course.id] },
        planIds: [plan._id],
        price: { amountMinor: 12900, currency: 'INR' },
      })
      .expect(status(200));

    const catalog = () => request(app).get(individual + '/attempts/catalog');
    assert.equal(data(await catalog().set(other.token).expect(status(200))).mocks.length, 0);
    assert.equal(data(await catalog().set(token).expect(status(200))).mocks[0].locked, true);
    const mockAttempt = individual + '/attempts/mock/' + mock.id;
    await request(app)
      .post(mockAttempt + '/enrol')
      .set(token)
      .expect(status(403));
    const learnerProfile = data(
      await request(app)
        .get(individual + '/profile')
        .set(token)
        .expect(status(200)),
    );
    assert.equal(plan.monthlyAiQuestionLimit, 5);
    const planPath = learning + '/accounts/' + learnerProfile.id + '/plan';
    await request(app)
      .patch(planPath)
      .set(superAdmin)
      .send({ planId: plan._id })
      .expect(status(200));
    const reserve = (count) => reserveIndividualQuota(learnerProfile.id, randomUUID(), 'test', count);
    const hold = await reserve(4);
    await assert.rejects(reserve(2), { code: 'AI_QUESTION_LIMIT_REACHED' });
    await releaseQuestionQuota(hold);
    await consumeQuestionQuota(await reserve(5), 'mock_exam');
    await assert.rejects(reserve(1), { code: 'AI_QUESTION_LIMIT_REACHED' });
    const listing = data(await catalog().set(token).expect(status(200))).mocks[0];
    assert.equal(listing.locked, false);
    assert.equal(listing.price.amountMinor, 12900);
    await request(app)
      .post(mockAttempt + '/enrol')
      .set(token)
      .expect(status(201));
    const started = data(
      await request(app)
        .post(mockAttempt + '/start')
        .set(token)
        .expect(status(201)),
    );
    await request(app).patch(planPath).set(superAdmin).send({ planId: null }).expect(status(200));
    const resumed = data(
      await request(app)
        .post(mockAttempt + '/start')
        .set(token)
        .expect(status(201)),
    );
    assert.equal(resumed.id, started.id);
    const attemptPath = individual + '/attempts/' + started.id;
    const audiencePath = mockPath + '/audience';
    const roster = data(await request(app).get(audiencePath).set(superAdmin).expect(status(200)));
    assert.deepEqual(roster.students, []);
    assert.deepEqual(
      roster.outsideAudience.map(({ id, banned }) => [id, banned]),
      [[learnerProfile.id, false]],
    );
    const banPath = audiencePath + '/students/' + learnerProfile.id;
    await request(app).patch(banPath).set(superAdmin).send({ banned: true }).expect(status(200));
    await request(app)
      .get(attemptPath + '/paper')
      .set(token)
      .expect(status(403));
    await request(app).patch(banPath).set(superAdmin).send({ banned: false }).expect(status(200));
    await request(app)
      .get(attemptPath + '/paper')
      .set(token)
      .expect(status(200));
    await request(app)
      .post(attemptPath + '/submit')
      .set(token)
      .send({})
      .expect(status(200));
    await request(app)
      .post(mockAttempt + '/start')
      .set(token)
      .expect(status(403));

    await request(app)
      .post(prefix + '/auth/refresh')
      .set('Cookie', session.headers['set-cookie'][0].split(';')[0])
      .send({})
      .expect(status(401));
    await request(app)
      .post(individual + '/auth/login')
      .send({ email: 'individual@exam.test', password: PASSWORDS.valid })
      .expect(status(422));
    await request(app)
      .post(individual + '/auth/refresh')
      .set('Cookie', session.headers['set-cookie'][0].split(';')[0])
      .send({})
      .expect(status(200));
  });

  it('bulk-adds exact quantities from Global topics while respecting boards and paper targets', async () => {
    await request(app)
      .post(prefix + '/subjects/' + subject.id + '/membership')
      .set(organisation)
      .expect(status(200));
    const localBoard = data(
      await request(app)
        .post(prefix + '/boards')
        .set(organisation)
        .send({ name: 'Equivalent local board', code: 'GBOARD' })
        .expect(status(201)),
    );
    const otherBoard = data(
      await request(app)
        .post(learning + '/boards')
        .set(superAdmin)
        .send({ name: 'Other board', code: 'OTHER' })
        .expect(status(201)),
    );
    const motion = data(
      await request(app)
        .post(learning + '/topics')
        .set(superAdmin)
        .send({ subjectId: subject.id, name: 'Motion' })
        .expect(status(201)),
    );
    const [first, second] = await withPlatformScope(async () => {
      const template = (
        await PlatformQuestion.findById(question.id).select('+correctAnswer')
      ).toObject();
      const { _id, __v, ...fields } = template;
      return PlatformQuestion.create([
        { ...fields, topicIds: [motion.id], stem: 'Motion 1', aiGenerated: true },
        { ...fields, topicIds: [motion.id], stem: 'Motion 2' },
        { ...fields, topicIds: [motion.id], stem: 'Wrong board', boardIds: [otherBoard.id] },
      ]);
    });
    const exam = data(
      await request(app)
        .post(prefix + '/exams')
        .set(organisation)
        .send({
          title: 'Global bulk exam',
          subjectIds: [subject.id],
          subjectQuestionTargets: [{ subjectId: subject.id, count: 3 }],
          boardIds: [localBoard.id],
          ...window(),
        })
        .expect(status(201)),
    );
    const path = prefix + '/exams/' + exam.id + '/paper';
    const filters = { source: 'global', difficulties: ['easy'] };
    const counts = (options = {}) =>
      request(app)
        .post(path + '/random-topics')
        .set(organisation)
        .send({ ...filters, ...options });
    const available = data(await counts().expect(status(200)));
    assert.equal(available.find(({ id }) => id === motion.id).questionCount, 2);
    assert.equal(available.find(({ id }) => id === topic.id).subjectName, subject.name);
    const exclude = data(await counts({ existingQuestionIds: [first.id] }).expect(status(200)));
    assert.equal(exclude.find(({ id }) => id === motion.id).questionCount, 1);

    const draw = (overrides) =>
      request(app)
        .post(path + '/random-questions')
        .set(organisation)
        .send({
          ...filters,
          count: 3,
          topicIds: [topic.id, motion.id],
          topicCounts: [
            { topicId: topic.id, count: 1 },
            { topicId: motion.id, count: 2 },
          ],
          ...overrides,
        });
    const privateQuestion = await Question.create({
      subjectId: subject.id,
      createdBy: new Types.ObjectId(),
      type: 'fill_blank',
      stem: 'Already added from private',
      correctAnswer: ['one'],
    });
    const capped = await draw({ privateQuestionIds: [privateQuestion.id] }).expect(status(422));
    assert.equal(capped.body.error.code, 'SUBJECT_TARGET_REACHED');
    const selected = data(await draw().expect(status(200)));
    assert.equal(selected[0].id, question.id);
    assert.deepEqual(
      new Set(selected.slice(1).map(({ id }) => id)),
      new Set([first.id, second.id]),
    );
    assert.ok(
      selected.every((item) => item.source === 'global' && item.correctAnswer === undefined),
    );
    assert.equal(selected.find(({ id }) => id === first.id).aiGenerated, true);
    assert.equal((await Exam.findById(exam.id)).questions.length, 0);
    await request(app)
      .put(path)
      .set(organisation)
      .send(paper(...selected.map(({ id, source }) => ({ questionId: id, source }))))
      .expect(status(200));
    const remaining = data(await counts().expect(status(200)));
    assert.ok(remaining.every(({ questionCount }) => questionCount === 0));
    assert.equal((await Exam.findById(exam.id)).questions.length, 3);
  });

  it('bulk draws exact counts per subject from the selected topics in both banks', async () => {
    await request(app)
      .post(`${prefix}/subjects/${subject.id}/membership`)
      .set(organisation)
      .expect(status(200));
    const localTopic = data(
      await request(app)
        .post(`${prefix}/topics`)
        .set(organisation)
        .send({ name: topic.name, subjectId: subject.id })
        .expect(status(201)),
    );
    const localQuestions = await Question.create(
      Array.from({ length: 2 }, (_, index) => ({
        subjectId: subject.id,
        topicIds: [localTopic.id],
        createdBy: new Types.ObjectId(),
        type: 'fill_blank',
        difficulty: 'easy',
        stem: `Organisation practice ${index}`,
        correctAnswer: ['one'],
      })),
    );
    const paperDetails = {
      subjectIds: [subject.id],
      subjectQuestionTargets: [{ subjectId: subject.id, count: 3 }],
      durationMinutes: 20,
    };
    const filters = { source: 'all', difficulties: ['easy'] };
    const selection = {
      ...filters,
      count: 3,
      topicIds: [localTopic.id, topic.id],
      subjectCounts: [{ subjectId: subject.id, count: 3 }],
    };
    for (const [kind, schedule] of [
      ['exams', window()],
      ['mock-exams', {}],
    ]) {
      const exam = data(
        await request(app)
          .post(`${prefix}/${kind}`)
          .set(organisation)
          .send({ ...paperDetails, ...schedule, title: 'Mixed bulk paper' })
          .expect(status(201)),
      );
      const path = `${prefix}/${kind}/${exam.id}/paper`;
      const count = (body = filters) =>
        request(app).post(`${path}/random-topics`).set(organisation).send(body).expect(status(200));
      const draw = (body) =>
        request(app).post(`${path}/random-questions`).set(organisation).send(body);
      const available = data(await count());
      assert.equal(available.find(({ id }) => id === localTopic.id).questionCount, 2);
      assert.equal(available.find(({ id }) => id === topic.id).source, 'global');
      assert.equal(
        data(await count({ ...filters, globalQuestionIds: [question.id] })).find(
          ({ id }) => id === topic.id,
        ).questionCount,
        0,
      );
      const over = await draw({ ...selection, existingQuestionIds: [localQuestions[0].id] }).expect(
        status(422),
      );
      assert.equal(over.body.error.code, 'SUBJECT_TARGET_REACHED');
      const shortage = await draw({ ...selection, topicIds: [localTopic.id] }).expect(status(422));
      assert.equal(shortage.body.error.code, 'INSUFFICIENT_SUBJECT_QUESTIONS');

      const drawn = data(await draw(selection).expect(status(200)));
      assert.equal(drawn.length, 3);
      assert.equal(drawn.filter(({ source }) => source !== 'global').length, 2);
      assert.equal(drawn.find(({ source }) => source === 'global').id, question.id);
      assert.ok(drawn.every(({ correctAnswer }) => correctAnswer === undefined));
      const saved = data(
        await request(app)
          .put(path)
          .set(organisation)
          .send(paper(...drawn.map(({ id, source }) => ({ questionId: id, source }))))
          .expect(status(200)),
      );
      assert.equal(saved.sections[0].questions.length, 3);
      assert.equal(
        saved.sections[0].questions.filter(({ source }) => source === 'global').length,
        1,
      );
      assert.equal(data(await count()).find(({ id }) => id === topic.id).questionCount, 0);
    }
  });

  it('lets organisation question readers browse active Global questions without changing them', async () => {
    const staff = await createUser({ role: ROLES.TEACHER });
    const learner = await createUser({ role: ROLES.STUDENT });
    const signIn = async (account) =>
      bearer(
        data(
          await request(app)
            .post(prefix + '/auth/login')
            .send({ email: account.email, password: PASSWORDS.valid })
            .expect(status(200)),
        ).accessToken,
      );
    const [teacher, student] = await Promise.all([signIn(staff), signIn(learner)]);
    const localSubject = await createSubject({ name: 'Organisation curriculum', code: 'ORG' });
    const localQuestion = await Question.create({
      createdBy: staff.user.id,
      subjectId: localSubject.id,
      type: 'fill_blank',
      stem: 'Organisation question for the library',
      correctAnswer: ['local'],
    });
    const library = prefix + '/questions/library';
    const orgLibrary = (query = {}) =>
      request(app).get(library).set(organisation).query(query).expect(status(200));
    const first = await orgLibrary({ sort: '-updatedAt', limit: 1 });
    assert.equal(first.body.meta.total, 2);
    assert.equal(data(first)[0].id, localQuestion.id);
    const second = data(await orgLibrary({ sort: '-updatedAt', page: 2, limit: 1 }));
    assert.equal(second[0].id, question.id);
    assert.equal(second[0].source, 'global');
    assert.equal(second[0].correctAnswer, undefined);
    assert.deepEqual(
      data(await orgLibrary({ search: 'Organisation question' })).map(({ id }) => id),
      [localQuestion.id],
    );
    assert.equal(data(await orgLibrary({ topicId: topic.id }))[0].source, 'global');
    assert.equal(data(await orgLibrary({ onlyMine: true })).length, 0);
    const teacherLibrary = data(
      await request(app)
        .get(library)
        .set(teacher)
        .query({ subjectId: subject.id })
        .expect(status(200)),
    );
    assert.deepEqual(
      teacherLibrary.map(({ id }) => id),
      [question.id],
    );
    await request(app).get(library).set(student).expect(status(403));
    const bank = prefix + '/global-bank';
    const preview = `${bank}/library/questions/${question.id}`;

    await request(app)
      .get(bank + '/questions')
      .set(student)
      .expect(status(403));
    await request(app).get(preview).set(student).expect(status(403));
    const curriculum = data(
      await request(app)
        .get(bank + '/curriculum')
        .set(teacher)
        .expect(status(200)),
    );
    assert.ok(curriculum.subjects.some(({ _id }) => _id === subject.id));
    const listed = data(
      await request(app)
        .get(bank + '/questions')
        .set(teacher)
        .query({ search: 'Original Global', topicId: topic.id })
        .expect(status(200)),
    );
    assert.deepEqual(
      listed.map(({ id }) => id),
      [question.id],
    );
    assert.equal(listed[0].correctAnswer, undefined);
    const seen = data(await request(app).get(preview).set(teacher).expect(status(200)));
    assert.equal(seen.id, question.id);
    assert.equal(seen.correctAnswer, undefined);
    assert.equal(seen.explanation, undefined);
    await request(app).get(`${bank}/questions/${question.id}`).set(teacher).expect(status(403));
    assert.equal(
      data(await request(app).get(preview).set(organisation).expect(status(200))).correctAnswer,
      'a',
    );

    for (const path of [prefix + '/questions/' + question.id, preview]) {
      await request(app)
        .patch(path)
        .set(organisation)
        .send({ stem: 'Changed by an organisation' })
        .expect(status(404));
      await request(app).delete(path).set(organisation).expect(status(404));
    }
    await request(app)
      .patch(`${learning}/questions/${question.id}`)
      .set(superAdmin)
      .send({ isActive: false })
      .expect(status(200));
    assert.deepEqual(
      data(
        await request(app)
          .get(bank + '/questions')
          .set(teacher)
          .expect(status(200)),
      ),
      [],
    );
    await request(app).get(preview).set(organisation).expect(status(404));
    assert.deepEqual(
      data(await orgLibrary()).map(({ id }) => id),
      [localQuestion.id],
    );
  });

  it('lists both paper banks while applying their own board and class filters', async () => {
    const localSubject = await createSubject({ code: 'PICKER', name: 'Organisation subject' });
    const schoolClass = await SchoolClass.create({
      code: 'LOCALCLASS',
      name: 'Organisation class',
    });
    const board = await Board.create({ code: 'GBOARD', name: 'Matching organisation board' });
    const excludedBoard = await Board.create({ code: 'OTHER', name: 'Other organisation board' });
    const staff = await createUser();
    const baseQuestion = {
      createdBy: staff.user.id,
      subjectId: localSubject.id,
      classIds: [schoolClass.id],
      type: 'fill_blank',
      correctAnswer: ['answer'],
    };
    const eligible = await Question.create({
      ...baseQuestion,
      boardIds: [board.id],
      stem: 'Eligible local question',
    });
    await Question.create({
      ...baseQuestion,
      boardIds: [excludedBoard.id],
      stem: 'Question on another board',
    });
    await Question.create({
      ...baseQuestion,
      classIds: [],
      boardIds: [board.id],
      stem: 'Question outside the paper class',
    });
    const globalBoard = question.boardIds[0].id ?? question.boardIds[0];
    const filters = {
      boardIds: board.id,
      localSubjectIds: localSubject.id,
      localClassIds: schoolClass.id,
      globalBoardIds: globalBoard,
      isActive: true,
    };
    const paperBank = (query) =>
      request(app)
        .get(prefix + '/questions/library')
        .set(organisation)
        .query(query)
        .expect(status(200));

    const combined = await paperBank(filters);
    assert.equal(combined.body.meta.total, 2);
    assert.deepEqual(
      new Set(data(combined).map(({ id }) => id)),
      new Set([eligible.id, question.id]),
    );
    assert.equal(data(combined).find(({ id }) => id === question.id).source, 'global');
    assert.deepEqual(
      data(await paperBank({ ...filters, globalBoardIds: 'none' })).map(({ id }) => id),
      [eligible.id],
    );
    assert.deepEqual(
      data(await paperBank({ ...filters, subjectId: subject.id })).map(({ id }) => id),
      [question.id],
    );
  });

  it('freezes Global questions on legacy drafts without subject targets or matching curriculum', async () => {
    const localSubject = await createSubject({ code: 'LOCAL', name: 'Local curriculum' });
    const { user: student } = await createUser({ role: ROLES.STUDENT });
    const localTopic=await Topic.create({name:'Local topic',subjectId:localSubject._id,createdBy:student._id});
    const local = await Question.create({
      createdBy: student._id,
      subjectId: localSubject._id,
      topicIds:[localTopic.id],primaryTopicId:localTopic.id,
      type: 'fill_blank',
      stem: 'Private question',
      correctAnswer: ['private'],
    });
    const bankPath = prefix + '/global-bank/questions';
    const shared = data(await request(app).get(bankPath).set(organisation).expect(status(200)));
    assert.deepEqual(
      shared.map((entry) => entry.id),
      [question.id],
    );
    assert.equal(shared[0].correctAnswer, undefined);
    await request(app)
      .patch(prefix + '/questions/' + question.id)
      .set(organisation)
      .send({ isActive: false })
      .expect(status(404));

    const entries = [{ questionId: local.id }, { questionId: question.id, source: 'global' }];
    const savePaper = (path, ...items) =>
      request(app)
        .put(path + '/paper')
        .set(organisation)
        .send(paper(...items));

    const exam = data(
      await request(app)
        .post(prefix + '/exams')
        .set(organisation)
        .send({
          title: 'Mixed exam',
          subjectIds: [localSubject.id],
          subjectQuestionTargets: [{ subjectId: localSubject.id, count: 2 }],
          ...window(),
        })
        .expect(status(201)),
    );
    // Simulate a stored draft created before per-subject targets were introduced.
    await Exam.updateOne({ _id: exam.id }, { $unset: { subjectQuestionTargets: 1 } });
    const examPath = prefix + '/exams/' + exam.id;
    await request(app)
      .put(examPath + '/assignments')
      .set(organisation)
      .send({ batches: [], studentIds: [student.id] })
      .expect(status(200));
    await savePaper(examPath, ...entries).expect(status(200));

    const mock = data(
      await request(app)
        .post(prefix + '/mock-exams')
        .set(organisation)
        .send({
          title: 'Mixed mock',
          subjectIds: [localSubject.id],
          subjectQuestionTargets: [{ subjectId: localSubject.id, count: 2 }],
          ...window(),
        })
        .expect(status(201)),
    );
    const mockPath = prefix + '/mock-exams/' + mock.id;
    await MockExam.updateOne({ _id: mock.id }, { $unset: { subjectQuestionTargets: 1 } });
    const original = data(await savePaper(mockPath, ...entries).expect(status(200))).sections[0]
      .questions[1];
    assert.equal(original.source, 'global');
    assert.equal(original.question.correctAnswer, undefined);
    await request(app)
      .patch(learning + '/questions/' + question.id)
      .set(superAdmin)
      .send({ stem: 'Edited Global question', correctAnswer: 'b' })
      .expect(status(200));
    const unchanged = data(await savePaper(mockPath, ...entries).expect(status(200))).sections[0]
      .questions[1];
    assert.equal(unchanged.question.stem, original.question.stem);
    assert.equal(unchanged.question.id, original.question.id);
    await savePaper(mockPath, entries[0]).expect(status(200));
    const replaced = data(await savePaper(mockPath, ...entries).expect(status(200))).sections[0]
      .questions[1];
    assert.match(replaced.question.stem, /Edited Global question/);
    assert.notEqual(replaced.question.id, original.question.id);
    await request(app)
      .patch(learning + '/questions/' + question.id)
      .set(superAdmin)
      .send({ isActive: false })
      .expect(status(200));

    await request(app)
      .post(examPath + '/publish')
      .set(organisation)
      .expect(status(200));
    await request(app)
      .post(mockPath + '/publish')
      .set(organisation)
      .expect(status(200));
    const regular = await ExamSnapshot.findOne({ examId: exam.id }).select('+answerKey');
    const practice = await MockExamSnapshot.findOne({ mockExamId: mock.id }).select('+answerKey');
    assert.equal(regular.paper[1].curriculumSource,'global');
    assert.equal(String(regular.paper[1].sourceQuestionId),question.id);
    assert.equal(String(regular.paper[1].topicId),topic.id);
    assert.match(regular.paper[1].stem, /Original Global question/);
    assert.equal(regular.paper[1].subjectId.toString(), subject.id);
    assert.equal(regular.paper[1].subjectName, subject.name);
    assert.equal(regular.paper[1].subjectCode, subject.code);
    assert.equal(
      regular.answerKey.find(
        (entry) => String(entry.questionId) === String(regular.paper[1].questionId),
      ).correctAnswer,
      'a',
    );
    assert.match(practice.paper[1].stem, /Edited Global question/);
    assert.equal(practice.paper[1].subjectId.toString(), subject.id);
    assert.equal(practice.paper[1].subjectName, subject.name);
    assert.equal(practice.paper[1].subjectCode, subject.code);
    assert.equal(
      practice.answerKey.find(
        (entry) => String(entry.questionId) === String(practice.paper[1].questionId),
      ).correctAnswer,
      'b',
    );
    assert.equal(await PaperQuestionSnapshot.countDocuments(), 2);
    assert.equal(await Question.countDocuments(), 1);

    for (const [sourceType, snapshot, paperId] of [
      ['exam', regular, exam.id],
      ['mock_exam', practice, mock.id],
    ]) {
      const attempt = await ExamAttempt.create({
        sourceType,
        ...(sourceType === 'exam' ? { examId: paperId } : { mockExamId: paperId }),
        studentId: student.id,
        snapshotVersion: snapshot.version,
        status: 'submitted',
        startAt: new Date(Date.now() - 60_000),
        serverEndAt: new Date(Date.now() + 60_000),
        submittedAt: new Date(),
        shuffleSeed: 'test',
        maxScore: 2,
      });
      await writeLiveAnswers(
        attempt.id,
        [
          {
            questionId: String(snapshot.paper[0].questionId),
            value: 'private',
            savedAt: new Date().toISOString(),
          },
          {
            questionId: String(snapshot.paper[1].questionId),
            value: sourceType === 'exam' ? 'a' : 'b',
            savedAt: new Date().toISOString(),
          },
        ],
        3600,
      );
      assert.equal((await gradingProcessor({ data: { attemptId: attempt.id } })).score, 2);
    }
    assert.equal(await withPlatformScope(async () => PlatformQuestion.countDocuments()), 1);
  });

  it('keeps Global media referenced by an organisation draft or published snapshot', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ems-global-media-'));
    try {
      const folder = join(directory, PLATFORM_LEARNER_SCOPE, 'unsorted');
      await mkdir(folder, { recursive: true });
      const [used, unused] = [new Types.ObjectId().toString(), new Types.ObjectId().toString()];
      const old = new Date(Date.now() - 8 * 86_400_000);
      for (const id of [used, unused]) {
        const file = join(folder, id + '-test.png');
        await writeFile(file, 'fixture');
        await utimes(file, old, old);
      }
      await PaperQuestionSnapshot.create({
        paperKind: 'exam',
        paperId: new Types.ObjectId(),
        sourceQuestionId: question.id,
        content: { media: [{ fileId: used }] },
        correctAnswer: 'a',
      });
      assert.equal(await cleanOrphanedQuestionImages(directory), 1);
      assert.deepEqual(await readdir(folder), [used + '-test.png']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('generates private topic-and-difficulty mocks idempotently and recovers grading', async () => {
    const { token } = await signup('practice@exam.test');
    const other = await signup('practice-other@exam.test');
    const myResults = async (auth) =>
      data(
        await request(app)
          .get(individual + '/attempts/results/mine')
          .set(auth)
          .expect(status(200)),
      );
    assert.deepEqual(await myResults(token), {
      items: [],
      summary: {
        total: 0,
        averagePercent: 0,
        bestPercent: 0,
        exams: 0,
        mocks: 0,
        subjectPerformance: [],
        topicPerformance: [],
      },
    });
    const contrastingTopic = data(
      await request(app)
        .post(learning + '/topics')
        .set(superAdmin)
        .send({ subjectId: subject.id, name: 'Other topic' })
        .expect(status(201)),
    );
    await withPlatformScope(async () => {
      const base = {
        subjectId: subject.id,
        type: 'fill_blank',
        correctAnswer: ['energy'],
        createdBy: new Types.ObjectId(),
      };
      await PlatformQuestion.create([
        { ...base, stem: 'Hard topic match', topicIds: [topic.id], difficulty: 'hard' },
        {
          ...base,
          stem: 'Easy but other topic',
          topicIds: [contrastingTopic.id],
          difficulty: 'easy',
        },
      ]);
    });
    const input = {
      requestId: randomUUID(),
      topicIds: [topic.id],
      difficulty: 'easy',
      count: 2,
      durationMinutes: 10,
    };
    const missingTargets = await request(app)
      .post(individual + '/practice')
      .set(token)
      .send(input)
      .expect(status(422));
    assert.ok(
      missingTargets.body.error.details.some(
        (issue) => issue.field === 'body.subjectQuestionTargets',
      ),
    );
    const perSubject = (count) => [{ subjectId: subject.id, count }];
    const wrongTotal = await request(app)
      .post(individual + '/practice')
      .set(token)
      .send({ ...input, subjectQuestionTargets: perSubject(1) })
      .expect(status(400));
    assert.equal(wrongTotal.body.error.code, 'INVALID_SUBJECT_QUESTION_TARGETS');
    const failure = await request(app)
      .post(individual + '/practice')
      .set(token)
      .send({ ...input, subjectQuestionTargets: perSubject(2) })
      .expect(status(400));
    assert.deepEqual(failure.body.error.details.subjects, [
      { subjectId: subject.id, requestedCount: 2, availableCount: 1 },
    ]);
    assert.deepEqual(
      data(
        await request(app)
          .get(individual + '/attempts/mine')
          .set(token)
          .expect(status(200)),
      ).items,
      [],
    );
    const batch = await Promise.all(
      Array.from({ length: 2 }, () =>
        request(app)
          .post(individual + '/practice')
          .set(token)
          .send({ ...input, subjectQuestionTargets: perSubject(1), count: 1 })
          .expect(status(201)),
      ),
    );
    const mockId = data(batch[0]).id;
    assert.equal(data(batch[1]).id, mockId);
    const previewPath = `${individual}/practice/${mockId}/paper`;
    const blockedPreview = await request(app).get(previewPath).set(token).expect(status(409));
    assert.equal(blockedPreview.body.error.code, 'PRACTICE_NOT_ATTEMPTED');
    await request(app).get(previewPath).set(other.token).expect(status(404));
    const papers = data(
      await request(app).get(`${individual}/attempts/mine`).set(token).expect(status(200)),
    );
    const privateMock = (items) => items.find((item) => item.id === mockId);
    assert.equal(privateMock(papers.items).canPreview, false);
    assert.equal(privateMock(papers.items).attempt, null);
    await request(app)
      .post(individual + '/practice')
      .set(token)
      .send({ ...input, subjectQuestionTargets: perSubject(1), count: 1, durationMinutes: 15 })
      .expect(status(409));
    const two = data(
      await request(app)
        .post(individual + '/practice')
        .set(token)
        .send({
          ...input,
          subjectQuestionTargets: perSubject(2),
          requestId: randomUUID(),
          topicIds: [topic.id, contrastingTopic.id],
        })
        .expect(status(201)),
    );
    const twoSnapshot = await withPlatformScope(async () =>
      MockExamSnapshot.findOne({ mockExamId: two.id }),
    );
    assert.equal(new Set(twoSnapshot.paper.map((entry) => String(entry.questionId))).size, 2);
    assert.equal(twoSnapshot.scheduleStart, undefined);
    assert.equal(twoSnapshot.scheduleEnd, undefined);
    const path = individual + '/attempts/mock/' + mockId;
    await request(app)
      .post(path + '/enrol')
      .set(other.token)
      .expect(status(404));
    await request(app)
      .post(path + '/start')
      .set(other.token)
      .expect(status(404));
    await request(app)
      .get(learning + '/mock-exams/' + mockId)
      .set(superAdmin)
      .expect(status(404));
    const attempt = data(
      await request(app)
        .post(path + '/start')
        .set(token)
        .expect(status(201)),
    );
    const attemptUrl = individual + '/attempts/' + attempt.id;
    assert.equal(Date.parse(attempt.serverEndAt) - Date.parse(attempt.startAt), 10 * 60_000);
    const resumed = data(
      await request(app)
        .post(path + '/start')
        .set(token)
        .expect(status(201)),
    );
    assert.equal(resumed.id, attempt.id);
    assert.equal(resumed.serverEndAt, attempt.serverEndAt);
    const pendingHistory = await myResults(token);
    assert.equal(pendingHistory.items.length, 1);
    assert.equal(pendingHistory.items[0].attemptId, attempt.id);
    assert.equal(pendingHistory.items[0].status, 'in_progress');
    assert.equal(pendingHistory.items[0].score, null);
    assert.equal(
      privateMock(
        data(await request(app).get(`${individual}/attempts/mine`).set(token).expect(status(200)))
          .items,
      ).canPreview,
      false,
    );
    await request(app).get(previewPath).set(token).expect(status(409));
    const json = data(
      await request(app)
        .get(attemptUrl + '/paper')
        .set(token)
        .expect(status(200)),
    );
    assert.equal(json.questions.length, 1);
    assert.equal(json.questions[0].correctAnswer, undefined);
    assert.equal(json.scheduleStart, undefined);
    assert.equal(json.scheduleEnd, undefined);
    await withPlatformScope(async () => {
      await writeLiveAnswers(
        attempt.id,
        [
          {
            questionId: question.id,
            value: 'a',
            savedAt: new Date().toISOString(),
            version: 1,
          },
        ],
        3600,
      );
      await ExamAttempt.updateOne(
        { _id: attempt.id },
        { $set: { serverEndAt: new Date(Date.now() - 1000) } },
      );
    });
    await recoverAttempts();
    const result = await withPlatformScope(() =>
      gradingProcessor({ data: { attemptId: attempt.id } }),
    );
    assert.equal(result.score, 1);
    const history = await myResults(token);
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].mockExamId, mockId);
    assert.equal(history.items[0].status, 'graded');
    assert.equal(history.items[0].isPublished, true);
    assert.equal(history.items[0].score, 1);
    assert.equal(
      privateMock(
        data(await request(app).get(`${individual}/attempts/mine`).set(token).expect(status(200)))
          .items,
      ).canPreview,
      true,
    );
    const preview = data(await request(app).get(previewPath).set(token).expect(status(200)));
    assert.equal(preview.questions.length, 1);
    assert.equal(String(preview.questions[0].questionId), question.id);
    assert.equal(preview.answerKey, undefined);
    assert.equal(preview.questions[0].correctAnswer, undefined);
    assert.deepEqual(history.summary, {
      total: 1,
      averagePercent: 100,
      bestPercent: 100,
      exams: 0,
      mocks: 1,
      subjectPerformance: [
        {
          subjectId: subject.id,
          code: subject.code,
          name: subject.name,
          attempts: 1,
          earnedMarks: 1,
          possibleMarks: 1,
          proficiencyPercent: 100,
        },
      ],
      topicPerformance: [
        {
          topicId: topic.id,
          subjectId: subject.id,
          subjectName: subject.name,
          name: topic.name,
          earnedMarks: 1,
          possibleMarks: 1,
          questions: 1,
          attempts: 1,
          subtopics: [],
          proficiencyPercent: 100,
        },
      ],
    });
    assert.deepEqual((await myResults(other.token)).items, []);
    await request(app)
      .get(attemptUrl + '/result')
      .set(token)
      .expect(status(200));
    await request(app)
      .get(attemptUrl + '/result')
      .set(other.token)
      .expect(status(403));

    const retake = data(
      await request(app)
        .post(path + '/start')
        .set(token)
        .expect(status(201)),
    );
    const expiredDeadline = await withPlatformScope(async () =>
      ExamAttempt.updateOne(
        { _id: retake.id },
        { $set: { serverEndAt: new Date(Date.now() - 1_000) } },
      ),
    );
    assert.equal(expiredDeadline.modifiedCount, 1);
    const lateSave = await request(app)
      .put(individual + '/attempts/' + retake.id + '/answers')
      .set(token)
      .send({
        answers: [{ questionId: json.questions[0].questionId, value: 'a' }],
        clientSavedAt: new Date().toISOString(),
      })
      .expect(status(409));
    assert.equal(lateSave.body.error.code, 'ATTEMPT_TIME_UP');
    const next = data(
      await request(app)
        .post(path + '/start')
        .set(token)
        .expect(status(201)),
    );
    assert.notEqual(next.id, retake.id);
    assert.equal(Date.parse(next.serverEndAt) - Date.parse(next.startAt), 10 * 60_000);
    const expired = await withPlatformScope(async () => ExamAttempt.findById(retake.id));
    assert.equal(expired.status, 'submitted');
  });
});
