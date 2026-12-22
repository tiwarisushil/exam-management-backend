// Run with NODE_ENV=test, .env.test, Redis and SWAGGER_TEST_MONGO_PORT pointing to a local MongoDB replica set.
// node --env-file=.env.test tests/swagger-learners.e2e.js
import dotenv from 'dotenv';
import { randomUUID, createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { OAuth2Client } from 'google-auth-library';
import Ajv from 'ajv';
import request from 'supertest';
import { mock } from 'node:test';
import process from 'node:process';
assert.equal(process.env.NODE_ENV, 'test');
const run = 'swagger_test_' + randomUUID().replaceAll('-', '');
const port = Number(process.env.SWAGGER_TEST_MONGO_PORT);
assert.ok(
  Number.isInteger(port) && port > 0 && port < 65536,
  'Set SWAGGER_TEST_MONGO_PORT to a local replica set port',
);
Object.assign(process.env, {
  MONGO_URI: 'mongodb://127.0.0.1:' + port + '/' + run + '?directConnection=true',
  REDIS_KEY_PREFIX: run + ':',
  INDIVIDUAL_DEV_FIXED_OTP: 'true',
  OPENAI_API_KEY: 'test-only',
  GOOGLE_CLIENT_ID: 'swagger-test.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-only',
  GOOGLE_REDIRECT_URI: 'http://localhost:4001/api/v1/individual/auth/google/callback',
  RAZORPAY_KEY_ID: 'rzp_test_swagger',
  RAZORPAY_KEY_SECRET: randomUUID(),
  RAZORPAY_WEBHOOK_SECRET: randomUUID(),
  LOG_LEVEL: 'silent',
});
// Prevent the application from restoring live provider credentials from .env.
mock.method(dotenv, 'config', () => ({ parsed: {} }));
delete process.env.S3_MEDIA_BUCKET;
delete process.env.SMTP_URL;
delete process.env.SMTP_FROM;
const { app, root, resetState, readRefreshCookie } = await import('./helpers/test-env.js');
const { fixtureId } = await import('./helpers/tenant.js');
const { config } = await import('#config/index.js');
const { initInfrastructure, closeInfrastructure } = await import('#loaders/index.js');
const { getRedis } = await import('#loaders/redis.js');
const { withOrganisation } = await import('#modules/organisations/context.js');
const { withPlatformScope } = await import('#modules/organisations/platform-scope.js');
const { hashPassword } = await import('#utils/password.js');
const { newDirectLinkToken } = await import('#modules/exams/direct-link.js');
const { User } = await import('#modules/users/user.model.js');
const { SchoolClass } = await import('#modules/classes/class.model.js');
const { Board } = await import('#modules/boards/board.model.js');
const { Subject } = await import('#modules/subjects/subject.model.js');
const { Topic } = await import('#modules/topics/topic.model.js');
const { PlatformQuestion, Question } = await import('#modules/questions/question.model.js');
const { MockTestBundle, ExamCategory } = await import('#modules/individuals/bundle.models.js');
const { Exam } = await import('#modules/exams/exam.model.js');
const { ExamAssignment } = await import('#modules/exams/exam-assignment.model.js');
const { ExamSnapshot } = await import('#modules/exams/exam-snapshot.model.js');
const { MockExam } = await import('#modules/mock-exams/mock-exam.model.js');
const { MockExamSnapshot } = await import('#modules/mock-exams/mock-exam-snapshot.model.js');
const { Notification } = await import('#modules/notifications/notification.model.js');
const { gradingProcessor } = await import('#jobs/processors/grading.processor.js');
const { resultPublishProcessor } = await import('#jobs/processors/result-publish.processor.js');
const { flushAnswersToMongo } = await import('#modules/attempts/attempt.service.js');
const school = (fn) => withOrganisation(fixtureId, fn);
const link = newDirectLinkToken();
const password = 'StudentPass2026!';
const email = 'student@exam.test';
const dateOfBirth = '2007-04-21',
  registrationNumber = 'STU123';
const oid = () => new mongoose.Types.ObjectId();
const ajv = new Ajv({ nullable: true, unknownFormats: 'ignore', logger: false, allErrors: true });
const all = new Set(),
  seen = new Set(),
  issues = new Set();
let nonce;
mock.method(OAuth2Client.prototype, 'getToken', async () => ({ tokens: { id_token: 'fixture' } }));
mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
  getPayload: () => ({
    nonce,
    email_verified: true,
    sub: 'test-subject',
    email: 'swagger.student@gmail.com',
    name: 'Test Login',
  }),
}));
const order = 'order_Test123',
  payment = 'pay_Test123';
mock.method(globalThis, 'fetch', async (url, options) => {
  if (url === 'https://api.razorpay.com/v1/orders')
    return Response.json({ ...JSON.parse(options.body), id: order });
  if (url === 'https://api.razorpay.com/v1/payments/' + payment)
    return Response.json({
      id: payment,
      order_id: order,
      status: 'captured',
      amount: 14900,
      currency: 'INR',
    });
  if (url === 'https://api.openai.com/v1/responses') {
    const input = JSON.parse(JSON.parse(options.body).input);
    const subject = input.subjects[0];
    const output = {
      subjects: {
        subject_0: [
          {
            type: 'mcq_single',
            subjectId: subject.id,
            topicId: subject.topics[0].id,
            sectionIndex: 0,
            stem: 'Solve x + 3 = 6.',
            options: ['3', '4', '5', '6'],
            correctAnswer: 1,
            explanation: 'Subtract 3 from both sides.',
            diagram: null,
          },
        ],
      },
    };
    return Response.json({
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] },
      ],
    });
  }
  throw new Error('Unconfigured provider in test');
});
async function seed(individual) {
  const createdBy = oid();
  const subject = await Subject.create({ createdBy, name: 'Mathematics', code: 'MATH' });
  const topic = await Topic.create({ createdBy, name: 'Algebra', subjectId: subject.id });
  const cls = await SchoolClass.create({ createdBy, name: 'Grade 10', code: 'G10' });
  const board = await Board.create({ createdBy, name: 'Test Board', code: 'TEST' });
  const base = {
    createdBy,
    subjectId: subject._id,
    topicIds: [topic._id],
    primaryTopicId: topic._id,
    classIds: [cls._id],
    boardIds: [board._id],
    type: 'mcq_single',
    stem: '2 + 2?',
    options: [
      { key: 'a', text: '4' },
      { key: 'b', text: '5' },
    ],
    correctAnswer: 'a',
    explanation: { text: 'Two plus two is four.' },
    difficulty: 'easy',
    isActive: true,
  };
  const q = await (individual ? PlatformQuestion : Question).create(base);
  const sectionId = oid();
  const fields = {
    createdBy,
    title: 'Sample algebra',
    status: 'published',
    publishedAt: new Date(),
    snapshotVersion: 1,
    subjectIds: [subject.id],
    classIds: [cls.id],
    durationMinutes: 30,
    totalMarks: 1,
    sections: [{ _id: sectionId, title: 'Section A', marksPerQuestion: 1 }],
    questions: [{ questionId: q.id, sectionId, order: 0 }],
  };
  const snapshot = {
    version: 1,
    markingScheme: 'section',
    publishedBy: createdBy,
    durationMinutes: 30,
    totalMarks: 1,
    sections: [{ sectionId, title: 'Section A', order: 0, questionCount: 1 }],
    paper: [
      {
        ...base,
        questionId: q.id,
        subjectName: subject.name,
        subjectCode: subject.code,
        topicId: topic._id,
        topicName: topic.name,
        sectionId,
        order: 0,
        marks: 1,
      },
    ],
    answerKey: [{ questionId: q.id, correctAnswer: 'a', explanation: base.explanation }],
  };
  async function makeMock(title) {
    const paper = await MockExam.create({ ...fields, title, listedOnLanding: true });
    await MockExamSnapshot.create({
      ...snapshot,
      mockExamId: paper.id,
      settings: paper.settings.toObject(),
    });
    return paper.id;
  }
  const mockId = await makeMock('Test mock');
  if (individual) {
    const paid = await makeMock('Another mock');
    const category = await ExamCategory.create({ createdBy, name: 'Practice' });
    const bundle = await MockTestBundle.create({
      createdBy,
      name: 'Practice series',
      status: 'published',
      amountMinor: 14900,
      categoryIds: [category.id],
      tests: [
        { mockId, trial: true },
        { mockId: paid, trial: false },
      ],
      protectedIds: [mockId, paid],
    });
    return {
      bundleId: bundle.id,
      mockId,
      classId: cls.id,
      boardId: board.id,
      subjectId: subject.id,
      topicId: topic.id,
    };
  }
  const student = await User.create({
    email,
    role: 'student',
    fullName: 'Test Student',
    passwordHash: await hashPassword(password),
    classes: [cls.id],
    batch: 'A',
    registrationNumber,
    dateOfBirthHash: await hashPassword(dateOfBirth),
    hasDateOfBirth: true,
  });
  const schedule = {
    scheduleStart: new Date(Date.now() - 60000),
    scheduleEnd: new Date(Date.now() + 3600000),
  };
  async function assigned(direct) {
    const exam = await Exam.create({
      ...fields,
      ...schedule,
      ...(direct && {
        accessMode: 'direct_link',
        directLinkTokenHash: link.hash,
        directLinkTokenCiphertext: link.ciphertext,
      }),
    });
    await ExamAssignment.create({ examId: exam.id, studentId: student.id, assignedBy: createdBy });
    await ExamSnapshot.create({
      ...snapshot,
      ...schedule,
      examId: exam.id,
      settings: exam.settings.toObject(),
    });
    return exam.id;
  }
  return { mockId, examId: await assigned(false), directId: await assigned(true) };
}
function extra(schema, value, path) {
  if (!value || typeof value !== 'object' || !schema || schema.additionalProperties === true)
    return;
  if (schema.oneOf || schema.anyOf) {
    const branch = (schema.oneOf ?? schema.anyOf).find((s) => ajv.validate(s, value));
    return extra(branch, value, path);
  }
  if (Array.isArray(value)) {
    for (const row of value) extra(schema.items, row, path + '[]');
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    const child = schema.properties?.[key];
    if (!child) issues.add(path + '.' + key + ' unexpected ' + typeof v);
    else extra(child, v, path + '.' + key);
  }
}
async function exercise(individual, fixture) {
  const audience = individual ? 'individual' : 'students';
  const prefix = individual ? '/individual' : '/orgs/{slug}';
  const scope = individual ? withPlatformScope : school;
  const base = root + config.docs.path + '/' + audience;
  const { body: spec } = await request(app)
    .get(base + '/openapi.json')
    .expect(200);
  const ui = await request(app)
    .get(base + '/swagger-ui-init.js')
    .expect(200);
  const agent = request.agent(app);
  assert.equal(
    Object.values(spec.paths).reduce((n, item) => n + Object.keys(item).length, 0),
    individual ? 45 : 40,
  );
  for (const [method, route, status] of [
    ['get', '/auth/me', 401],
    ['post', '/auth/refresh', 422],
    ['post', '/auth/refresh', 401],
  ]) {
    const path = prefix + route;
    const req = request(app)[method](spec.servers[0].url + path.replace('{slug}', 'test-school'));
    if (method === 'post' && status === 401) req.send({});
    const res = await req.expect(status);
    const contract = spec.paths[path][method].responses[status];
    const { schema, example } = contract.content['application/json'];
    const validator = ajv.compile({ ...schema, components: spec.components });
    assert.ok(validator(res.body), ajv.errorsText(validator.errors));
    assert.deepEqual(res.body.error, example.error, path + ' ' + status);
  }
  let auth, studentId;
  for (const [path, methods] of Object.entries(spec.paths))
    for (const method of Object.keys(methods)) {
      all.add(method + ' ' + path);
      assert.ok(ui.text.includes(path));
    }
  async function call(route, body, params = {}, query = {}, method) {
    const path = prefix + route;
    const item = spec.paths[path];
    method ??= Object.keys(item)[0];
    const op = item[method];
    const label = method + ' ' + path;
    const href =
      spec.servers[0].url +
      path.replace(/\{(\w+)\}/g, (_, key) => {
        const id = key === 'slug' ? 'test-school' : params[key];
        assert.ok(id, label + ' lacks ' + key);
        return encodeURIComponent(id);
      });
    for (const p of op.parameters ?? []) {
      const value = p.in === 'path' ? { slug: 'test-school', ...params }[p.name] : query[p.name];
      if (value === undefined) {
        if (p.required) issues.add(label + ' missing ' + p.name);
      } else if (!ajv.validate(p.schema, value))
        issues.add(label + ' ' + p.name + ' ' + ajv.errorsText());
    }
    if (body === undefined && op.requestBody?.required) issues.add(label + ' missing body');
    let req = agent[method](href).query(query);
    if (auth && op.security === undefined) req = req.set('Authorization', 'Bearer ' + auth);
    if (body !== undefined) {
      const media = op.requestBody?.content['application/json'];
      if (!media || !ajv.validate(media.schema, body))
        issues.add(label + ' input ' + ajv.errorsText());
      req = req.send(body);
    }
    const res = await req;
    const contract = op.responses[res.status];
    if (res.status >= 400 || !contract)
      throw new Error(
        label + ' ' + res.status + ' ' + res.body?.error?.code + ' ' + res.body?.error?.message,
      );
    for (const header of Object.keys(contract.headers ?? {}))
      if (!res.headers[header.toLowerCase()]) issues.add(label + ' missing ' + header);
    const schema = contract.content?.['application/json']?.schema;
    if (schema) {
      assert.equal(res.body.success, true, label);
      if (!ajv.validate(schema, res.body))
        for (const err of ajv.errors) issues.add(label + err.dataPath + ' ' + err.message);
      extra(schema, res.body, label);
    }
    if (route === '/auth/login' || route === '/auth/refresh') {
      auth = res.body.data.accessToken;
      studentId = res.body.data.user.id;
      assert.ok(auth && readRefreshCookie(res));
    }
    if (res.status === 204) assert.equal(res.text, '');
    seen.add(label);
    return res.headers.location ? res : res.body.data;
  }
  const get = (r, p, q) => call(r, undefined, p, q);
  const login = async (pass = password) => call('/auth/login', { email, password: pass });
  await get('/branding');
  if (individual) {
    const { classId, boardId } = fixture;
    const academicProfile = { classId, boardId };
    await get('/curriculum');
    const google = await get('/auth/google/start');
    const oauth = new URL(google.headers.location);
    nonce = oauth.searchParams.get('nonce');
    const callback = await get(
      '/auth/google/callback',
      {},
      { state: oauth.searchParams.get('state'), code: 'test-code' },
    );
    assert.ok(readRefreshCookie(callback), 'Google callback must set a session');
    const signup = await call('/auth/register', {
      email: 'learner@exam.test',
      fullName: 'Test Learner',
      academicProfile,
    });
    await call('/auth/login', { challengeId: signup.challengeId, code: '654321' });
    const { Plan } = await import('#modules/organisations/models.js');
    const plan = await Plan.create({
      name: 'AI plan',
      tier: 'custom',
      audience: 'individual',
      monthlyAiQuestionLimit: 50,
      currency: 'INR',
      studentRate: 0,
      examRate: 0,
    });
    await scope(async () =>
      User.updateOne({ _id: studentId }, { $set: { individualPlanId: plan.id } }),
    );
    await call('/academic-profile', academicProfile);
  } else {
    await get('/mock-exams/landing');
    const recovery = await call('/auth/forgot-password', { email });
    await call('/auth/reset-password', {
      token: recovery.resetToken,
      newPassword: 'ChangedPass123',
    });
    await login('ChangedPass123');
    await call('/auth/change-password', {
      currentPassword: 'ChangedPass123',
      newPassword: password,
    });
    await login();
  }
  await call('/auth/refresh', {});
  await get('/auth/me');
  await get('/auth/sessions');
  await get('/profile');
  await call('/profile', { fullName: 'Updated Learner' }, {}, {}, 'patch');
  async function runAttempt(id, direct = false, examId) {
    const path = direct ? '/direct-attempts/{id}/' : '/attempts/{id}/';
    const { questions } = await get(path + 'paper', { id });
    const questionId = questions[0].questionId;
    assert.ok(!('correctAnswer' in questions[0]));
    await call(
      path + 'answers',
      {
        answers: [{ questionId, value: 'a' }],
        timing: [{ questionId, seconds: 1 }],
        clientSavedAt: new Date().toISOString(),
      },
      { id },
    );
    assert.equal((await get(path + 'paper', { id })).savedAnswers[0].value, 'a');
    await call(path + 'integrity-warnings', { type: 'tab_switch', detail: 'Test switch' }, { id });
    await get(path + 'status', { id });
    await call(path + 'submit', { idempotencyKey: randomUUID() }, { id });
    await scope(async () => {
      await flushAnswersToMongo(id);
      await gradingProcessor({ data: { attemptId: id } });
      if (examId) await resultPublishProcessor({ data: { examId } });
    });
    const status = await get(path + 'status', { id });
    assert.equal(status.status, 'graded');
    const result = await get(path + 'result', { id });
    assert.equal(result.score, 1);
    assert.equal(result.attemptId, id);
  }
  const { mockId, bundleId } = fixture;
  if (individual) {
    await get('/catalog');
    await get('/bundles');
    await get('/bundles/{id}', { id: bundleId });
    const checkout = await call('/bundles/{id}/checkout', { simulate: false }, { id: bundleId });
    assert.equal(checkout.order_id, order);
    await call(
      '/bundles/{id}/verify',
      {
        razorpay_order_id: order,
        razorpay_payment_id: payment,
        razorpay_signature: createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
          .update(order + '|' + payment)
          .digest('hex'),
      },
      { id: bundleId },
    );
    assert.equal((await get('/bundles/owned'))[0].id, bundleId);
  }
  await get('/attempts/catalog');
  const bundle = individual ? { bundleId } : undefined;
  await call('/attempts/mock/{mockExamId}/enrol', bundle, { mockExamId: mockId });
  const mockAttempt = await call('/attempts/mock/{mockExamId}/start', bundle, {
    mockExamId: mockId,
  });
  await runAttempt(mockAttempt.id);
  if (individual) {
    const { topicId, subjectId, classId, boardId } = fixture;
    await get('/practice/topics');
    const selections = {
      difficulty: 'easy',
      durationMinutes: 10,
      topicIds: [topicId],
      subjectQuestionTargets: [{ subjectId, count: 1 }],
    };
    const practice = await call('/practice', { ...selections, requestId: randomUUID(), count: 1 });
    const personal = await call('/attempts/mock/{mockExamId}/start', undefined, {
      mockExamId: practice.id,
    });
    await runAttempt(personal.id);
    await get('/practice/{id}/paper', { id: practice.id });
    await get('/practice/ai-mock/status');
    const { jobId } = await call('/practice/ai-mock', {
      ...selections,
      classId,
      boardId,
      requestId: randomUUID(),
    });
    const job = await get('/practice/ai-mock/{jobId}', { jobId });
    assert.equal(job.status, 'queued');
    const { questionGenerationQueue } = await import('#jobs/queues.js');
    const { processQuestionGeneration } =
      await import('#modules/questions/question-generation.service.js');
    await scope(async () => {
      const task = await questionGenerationQueue().get(studentId + '-' + jobId);
      await processQuestionGeneration(task);
    });
    const completed = await get('/practice/ai-mock/{jobId}', { jobId });
    assert.equal(completed.status, 'completed');
    assert.ok(completed.mockExamId);
  } else {
    const scheduled = await call('/attempts/{examId}/start', undefined, { examId: fixture.examId });
    await runAttempt(scheduled.id, false, fixture.examId);
    const normal = auth;
    const verified = await call(
      '/direct-exams/{token}/verify',
      { registrationNumber, dateOfBirth },
      { token: link.token },
    );
    auth = verified.accessToken;
    const direct = await call('/direct-attempts/{examId}/start', undefined, {
      examId: verified.exam.id,
    });
    await runAttempt(direct.id, true, fixture.directId);
    auth = normal;
  }
  await get('/attempts/mine');
  await get('/attempts/results/mine');
  await get(individual ? '/analytics' : '/attempts/analytics/mine');
  await get('/analytics/me/learning', {}, { paperKind: 'mock_exam' });
  await get('/insights/me');
  await scope(async () =>
    Notification.create({
      userId: studentId,
      type: 'results_published',
      title: 'Result ready',
      body: 'View your result',
      meta: { examId: fixture.mockId },
    }),
  );
  const { items } = await get('/notifications');
  await get('/notifications/unread-count');
  await call('/notifications/{id}/read', undefined, { id: items[0].id });
  await call('/notifications/read-all');
  await call('/auth/logout');
  if (individual) {
    const challenge = await call('/auth/otp/request', { email: 'swagger.student@gmail.com' });
    await call('/auth/login', { challengeId: challenge.challengeId, code: '654321' });
  } else await login();
  await call('/auth/logout-all');
}
try {
  await initInfrastructure();
  assert.equal(mongoose.connection.name, run);
  assert.equal(config.redis.keyPrefix, run + ':');
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await resetState();
  const s = await school(() => seed(false));
  const i = await withPlatformScope(() => seed(true));
  const results = await Promise.allSettled([exercise(false, s), exercise(true, i)]);
  for (const result of results)
    if (result.status === 'rejected')
      console.error(
        result.reason.message.slice(0, 210),
        result.reason.stack
          .split('\n')
          .filter((l) => l.includes('swagger-learner'))
          .slice(0, 3),
      );
  console.error(
    'success',
    seen.size,
    'of',
    all.size,
    'missing',
    [...all].filter((x) => !seen.has(x)).length,
  );
  console.error('differences', issues.size, ...issues);
  if (
    results.some((r) => r.status === 'rejected') ||
    issues.size ||
    all.size !== 85 ||
    all.size !== seen.size
  )
    process.exitCode = 1;
} catch (e) {
  console.error(
    e.name,
    e.message.replace(/(mongodb|redis)(\+srv)?:\/\/[^ ]+/g, '[redacted]').slice(0, 470),
    e.stack
      ?.split('\n')
      .filter((l) => l.includes('swagger-learner'))
      .slice(0, 3),
  );
  process.exitCode = 1;
} finally {
  mock.restoreAll();
  if (mongoose.connection.name === run && mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    if (config.redis.keyPrefix === run + ':') {
      const r = getRedis();
      for await (const keys of r.scanStream({ match: run + ':*', count: 300 })) {
        const owned = keys
          .filter((k) => k.startsWith(run + ':'))
          .map((k) => k.slice(run.length + 1));
        if (owned.length) await r.del(...owned);
      }
    }
  }
  await closeInfrastructure();
}
