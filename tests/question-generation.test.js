import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { S3Client } from '@aws-sdk/client-s3';
import { Worker } from 'bullmq';
import request from 'supertest';

import { after, before, fixtureId, it } from './helpers/tenant.js';

// These values exist only in the test process. Both external services are mocked.
process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_IMAGE_MODEL = 'gpt-image-2';
process.env.S3_MEDIA_BUCKET = 'mock-questions';
process.env.AWS_REGION = 'ap-south-1';

const { app, prefix, root, setupTestEnv, teardownTestEnv } = await import('./helpers/test-env.js');
const { createSubject, createUser } = await import('./helpers/factories.js');
const { Board } = await import('#modules/boards/board.model.js');
const { SchoolClass } = await import('#modules/classes/class.model.js');
const { withOrganisation } = await import('#modules/organisations/context.js');
const { Organisation, PlatformAdmin } = await import('#modules/organisations/models.js');
const { MockExam } = await import('#modules/mock-exams/mock-exam.model.js');
const { withPlatformScope } = await import('#modules/organisations/platform-scope.js');
const { PlatformQuestion, Question } = await import('#modules/questions/question.model.js');
const { Setting } = await import('#modules/settings/setting.model.js');
const { backfillGeneratedQuestions, saveGenerationReceipt } =
  await import('#modules/questions/question-generation.receipt.js');
const { processQuestionGeneration } =
  await import('#modules/questions/question-generation.service.js');
const { updateQuestionTypeSettings } = await import('#modules/settings/setting.service.js');
const { Topic } = await import('#modules/topics/topic.model.js');
const { User } = await import('#modules/users/user.model.js');
const { paperQuestions } = await import('#modules/exams/paper-questions.service.js');
const { bullConnection, queuePrefix } = await import('#jobs/connection.js');
const { questionGenerationQueue } = await import('#jobs/queues.js');
const { closeInfrastructure } = await import('#loaders/index.js');
const { QUESTION_TYPE_VALUES, QUEUES, ROLES } = await import('#config/constants.js');
const { signAccessToken } = await import('#utils/jwt.js');

const url = prefix + '/questions';
const globalUrl = root + '/platform/learning/questions';
const diagram = Buffer.from('RIFF0000WEBP').toString('base64');
const auth = (user) =>
  signAccessToken({ sub: user.id, role: user.role, organisationId: fixtureId });

let worker;
let testEnvironmentReady;
let admin;
let adminToken;
let teacher;
let teacherToken;
let moderatorToken;
let platformToken;
let curriculum;
let platformCurriculum;

async function createCurriculum(authorId, code) {
  const subject = await createSubject({ code, name: `${code} subject` });
  const schoolClass = await SchoolClass.create({ code, name: `${code} class` });
  const board = await Board.create({ code, name: `${code} board` });
  const topic = await Topic.create({
    name: `${code} topic`,
    subjectId: subject.id,
    createdBy: authorId,
  });
  return { subjectId: subject.id, classId: schoolClass.id, boardId: board.id, topicId: topic.id };
}

before(async () => {
  await setupTestEnv();
  testEnvironmentReady = true;
  ({ user: admin } = await createUser());
  adminToken = auth(admin);
  curriculum = await createCurriculum(admin.id, 'MATH');
  ({ user: teacher } = await createUser({
    role: ROLES.TEACHER,
    subjects: [curriculum.subjectId],
    classes: [curriculum.classId],
  }));
  teacherToken = auth(teacher);
  moderatorToken = auth((await createUser({ role: ROLES.MODERATOR })).user);
  const platform = await PlatformAdmin.create({
    email: 'generation@exam.test',
    passwordHash: 'unused',
  });
  platformToken = signAccessToken({ sub: platform.id, role: 'super-admin', aud: 'platform' });
  platformCurriculum = await withPlatformScope(() => createCurriculum(platform.id, 'GLOBAL'));

  worker = new Worker(
    QUEUES.QUESTION_GENERATION,
    (job) => withOrganisation(job.data.organisationId, () => processQuestionGeneration(job)),
    {
      prefix: queuePrefix,
      connection: { ...bullConnection },
    },
  );
  await worker.waitUntilReady();
});

after(async () => {
  await worker?.close();
  if (testEnvironmentReady) await teardownTestEnv();
  else await closeInfrastructure();
});

const payload = (changes = {}) => ({
  ...curriculum,
  requestId: randomUUID(),
  type: 'mcq_single',
  quantity: 1,
  includeDiagram: false,
  ...changes,
});

const submit = (body, token = adminToken, base = url) =>
  request(app)
    .post(base + '/generate')
    .auth(token, { type: 'bearer' })
    .send(body);
const lookup = (id, token = adminToken, base = url) =>
  request(app)
    .get(base + '/generate/' + id)
    .auth(token, { type: 'bearer' });

async function terminalJob(id, token, base) {
  for (let index = 0; index < 100; index += 1) {
    const { body } = await lookup(id, token, base).expect(200);
    if (['completed', 'failed'].includes(body.data.status)) return body.data;
    await delay(200);
  }
  assert.fail('Generation job did not finish');
}

function mockOpenAI(context, handle) {
  return context.mock.method(globalThis, 'fetch', async (url, init) => {
    return handle(url, JSON.parse(init.body));
  });
}

function textResponse(body, changes = {}) {
  const { quantity } = JSON.parse(body.input);
  const fields = body.text.format.schema.properties.questions.items.properties;
  const answers = {
    boolean: { correctAnswer: true },
    integer: { correctAnswer: 2, options: ['One', 'Two', 'Three', 'Four'] },
    array: fields.options
      ? { correctAnswer: [1, 3], options: ['One', 'Two', 'Three', 'Four'] }
      : { correctAnswer: [' TWO ', '2'] },
  };
  const type = fields.correctAnswer.type;
  const questions = Array.from({ length: quantity }, (_, index) => ({
    stem:
      !fields.options && type === 'array'
        ? 'One plus one equals ____.'
        : `Question ${index + 1} about numbers.`,
    explanation: 'This explains the answer.',
    ...answers[type],
    ...(fields.diagramPrompt && {
      diagramPrompt: 'Draw two circles.',
      diagramAlt: 'Two circles side by side.',
    }),
    ...changes,
  }));
  return Response.json({
    status: 'completed',
    output: [
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ questions }) }] },
    ],
  });
}

it('saves all four types and makes repeated submissions and worker replays idempotent', async (context) => {
  const legacy = await Setting.db.db
    .listCollections({ name: 'questiongenerations' }, { nameOnly: true })
    .toArray();
  const fetch = mockOpenAI(context, (endpoint, body) => {
    assert.equal(endpoint, 'https://api.openai.com/v1/responses');
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.store, false);
    assert.equal(body.text.format.strict, true);
    assert.equal(JSON.parse(body.input).topic.name, 'MATH topic');
    return textResponse(body);
  });
  const availability = await request(app)
    .get(url + '/generation/status')
    .auth(teacherToken, { type: 'bearer' })
    .expect(200);
  assert.deepEqual(availability.body.data, {
    enabled: true,
    diagramEnabled: true,
    maxTextQuestions: 10,
    maxDiagramQuestions: 3,
    quota: {
      limit: null,
      used: 0,
      reserved: 0,
      remaining: null,
      resetsAt: availability.body.data.quota.resetsAt,
    },
  });

  const answers = {
    mcq_single: 'b',
    mcq_multi: ['a', 'c'],
    true_false: true,
    fill_blank: ['two', '2'],
  };
  for (const type of QUESTION_TYPE_VALUES) {
    const body = payload({ type, quantity: 2 });
    await Promise.all([
      submit(body, teacherToken).expect(202),
      submit(body, teacherToken).expect(202),
    ]);
    const result = await terminalJob(body.requestId, teacherToken);
    assert.equal(result.status, 'completed', result.message);
    assert.equal(result.questionIds.length, 2);
    await submit({ ...body, quantity: 1 }, teacherToken).expect(409);
    await lookup(body.requestId).expect(404);
    const stored = await Question.find({ _id: { $in: result.questionIds } }).select(
      '+correctAnswer',
    );
    assert.equal(stored.length, 2);
    for (const question of stored) {
      assert.equal(question.isActive, true);
      assert.equal(question.difficulty, 'medium');
      assert.equal(question.type, type);
      assert.deepEqual(question.correctAnswer, answers[type]);
    }
    const queued = await questionGenerationQueue().get(`${teacher.id}-${body.requestId}`);
    assert.deepEqual(await processQuestionGeneration(queued), result.questionIds);
  }
  assert.equal(fetch.mock.callCount(), 4);
  assert.equal(await Setting.countDocuments({ key: /^question_generation:/ }), 4);
  assert.deepEqual(
    await Setting.db.db
      .listCollections({ name: 'questiongenerations' }, { nameOnly: true })
      .toArray(),
    legacy,
  );
});

it('stores a diagram in an ordinary Global question and exposes it to paper views', async (context) => {
  mockOpenAI(context, (endpoint, body) => {
    if (endpoint.endsWith('/responses')) return textResponse(body);
    assert.equal(endpoint, 'https://api.openai.com/v1/images/generations');
    assert.equal(body.model, 'gpt-image-2');
    assert.equal(body.output_format, 'webp');
    return Response.json({ data: [{ b64_json: diagram }] });
  });
  const storage = context.mock.method(S3Client.prototype, 'send', async (command) => {
    assert.equal(command.constructor.name, 'PutObjectCommand');
    assert.match(command.input.Key, /^exam-media\/questions\/.*-generated-diagram\.webp$/);
  });
  const body = payload({ ...platformCurriculum, includeDiagram: true });
  await submit(body, platformToken, globalUrl).expect(202);
  const { questionIds, status } = await terminalJob(body.requestId, platformToken, globalUrl);
  assert.equal(status, 'completed');
  assert.equal(storage.mock.callCount(), 1);
  const [id] = questionIds;
  await lookup(body.requestId).expect(404);
  assert.equal(await Question.exists({ _id: id }), null);
  await withPlatformScope(async () => {
    const question = await PlatformQuestion.findById(id).select('+correctAnswer');
    assert.equal(question.correctAnswer, 'b');
    assert.equal(question.media[0].alt, 'Two circles side by side.');
    const [paperQuestion] = await paperQuestions(
      { questions: [{ questionId: id }] },
      { full: true },
    );
    assert.equal(paperQuestion.media[0].url, question.media[0].url);
    assert.equal(paperQuestion.correctAnswer, undefined);
  });
  const detail = await request(app)
    .get(globalUrl + '/' + id)
    .auth(platformToken, { type: 'bearer' })
    .expect(200);
  assert.equal(detail.body.data.correctAnswer, 'b');
  assert.equal(detail.body.data.media.length, 1);
  assert.equal(detail.body.data.aiGenerated, true);
  const edited = await request(app)
    .patch(globalUrl + '/' + id)
    .auth(platformToken, { type: 'bearer' })
    .send({ stem: 'Updated question stem.' })
    .expect(200);
  assert.equal(edited.body.data.aiGenerated, true);
  const listing = await request(app)
    .get(globalUrl)
    .auth(platformToken, { type: 'bearer' })
    .expect(200);
  assert.deepEqual(
    listing.body.data.map((item) => item.id),
    [id],
  );
  assert.equal(listing.body.data[0].aiGenerated, true);
});

it('shares an organisation monthly allowance between question generation and Super Admin mocks', async (context) => {
  const platformUrl = root + '/platform/organisations';
  const slug = 'quota-school';
  const { subscription } = await Organisation.findById(fixtureId);
  await request(app)
    .post(platformUrl)
    .auth(platformToken, { type: 'bearer' })
    .send({
      slug,
      name: 'Quota School',
      themeColor: '#123456',
      tagline: '',
      logoUrl: '',
      planId: String(subscription.planId),
      monthlyAiQuestionLimit: 20,
      owner: {
        fullName: 'Quota Admin',
        email: 'quota-school@exam.test',
        password: 'SafeTestPassword1',
      },
    })
    .expect(201);
  const org = await Organisation.findOne({ slug });
  const { owner, catalogue } = await withOrganisation(org.id, async () => {
    const owner = await User.findOne({ email: 'quota-school@exam.test' });
    return { owner, catalogue: await createCurriculum(owner.id, 'QUOTA') };
  });
  const token = signAccessToken({ sub: owner.id, role: owner.role, organisationId: org.id });
  const bank = root + `/orgs/${slug}/questions`;
  const mocks = globalUrl.replace(/questions$/, 'mock-exams');
  const getQuota = async () =>
    (
      await request(app)
        .get(`${platformUrl}/${slug}/generation-quota`)
        .auth(platformToken, { type: 'bearer' })
        .expect(200)
    ).body.data;
  const makeMock = () => ({
    requestId: randomUUID(),
    quotaOrganisationId: org.id,
    classId: platformCurriculum.classId,
    boardId: platformCurriculum.boardId,
    subjectTopics: [
      { subjectId: platformCurriculum.subjectId, topicIds: [platformCurriculum.topicId] },
    ],
    mockExam: {
      title: 'Quota mock',
      durationMinutes: 25,
      classIds: [platformCurriculum.classId],
      boardIds: [platformCurriculum.boardId],
      subjectIds: [platformCurriculum.subjectId],
      subjectQuestionTargets: [{ subjectId: platformCurriculum.subjectId, count: 10 }],
    },
  });
  const createMock = (body) =>
    request(app).post(`${mocks}/generate`).auth(platformToken, { type: 'bearer' }).send(body);
  let fail = false;
  let bankGate;
  const fetch = mockOpenAI(context, async (endpoint, body) => {
    if (fail) return Response.json({ error: { message: 'Unavailable' } }, { status: 503 });
    if (endpoint.endsWith('/images/generations'))
      return Response.json({ data: [{ b64_json: diagram }] });
    const input = JSON.parse(body.input);
    if (!input.subjects) {
      await bankGate?.promise;
      return textResponse(body);
    }
    const makeQuestion = (index) => ({
      type: 'true_false',
      subjectId: platformCurriculum.subjectId,
      topicId: platformCurriculum.topicId,
      sectionIndex: 0,
      stem: `Statement ${index} is true.`,
      explanation: 'This follows from the given information.',
      correctAnswer: true,
      diagram: null,
    });
    const output = {
      illustratedQuestion: {
        ...makeQuestion(10),
        diagram: { prompt: 'Draw a number line.', alt: 'A number line.' },
      },
      subjects: { subject_0: Array.from({ length: 9 }, (_, index) => makeQuestion(index + 1)) },
    };
    return Response.json({
      status: 'completed',
      output: [
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] },
      ],
    });
  });
  context.mock.method(S3Client.prototype, 'send', async () => ({}));

  assert.equal((await getQuota()).remaining, 20);
  const mock = makeMock();
  await createMock(mock).expect(202);
  const completed = await terminalJob(mock.requestId, platformToken, globalUrl);
  assert.equal(completed.status, 'completed', completed.message);
  assert.equal(completed.questionIds.length, 10);
  await createMock(mock).expect(202);
  assert.equal((await getQuota()).remaining, 10);

  const bankRequest = payload({ ...catalogue, quantity: 2 });
  await submit(bankRequest, token, bank).expect(202);
  const questions = await terminalJob(bankRequest.requestId, token, bank);
  assert.equal(questions.status, 'completed', questions.message);
  const status = (
    await request(app).get(`${bank}/generation/status`).auth(token, { type: 'bearer' }).expect(200)
  ).body.data.quota;
  assert.deepEqual(status, {
    limit: 20,
    used: 12,
    reserved: 0,
    remaining: 8,
    resetsAt: status.resetsAt,
  });
  assert.match(status.resetsAt, /^\d{4}-\d{2}-01T00:00:00\.000Z$/);
  const directory = () => request(app).get(platformUrl).auth(platformToken, { type: 'bearer' });
  const quotaRow = async () =>
    (await directory().query({ search: slug, page: 1 }).expect(200)).body.data[0];
  assert.deepEqual((await quotaRow()).aiQuestionQuota, status);
  const historyPath = `${platformUrl}/${slug}/generation-usage`;
  const history = (query = {}) =>
    request(app).get(historyPath).auth(platformToken, { type: 'bearer' }).query(query).expect(200);
  await request(app).get(historyPath).auth(token, { type: 'bearer' }).expect(403);
  const newest = (await history({ limit: 1 })).body;
  assert.deepEqual(newest.meta, { page: 1, limit: 1, total: 2, totalPages: 2 });
  assert.deepEqual(
    newest.data.map(({ source, questionCount }) => [source, questionCount]),
    [['question_bank', 2]],
  );
  const {
    data: [earlier],
  } = (await history({ page: 2, limit: 1 })).body;
  assert.equal(earlier.source, 'mock_exam');
  assert.equal(earlier.questionCount, 10);
  assert.ok(Date.parse(newest.data[0].generatedAt) >= Date.parse(earlier.generatedAt));
  const nextRows = (await directory().query({ after: slug }).expect(200)).body.data;
  const uncapped = nextRows.find(({ slug: rowSlug }) => rowSlug === 'test-school').aiQuestionQuota;
  assert.equal(uncapped.limit, null);
  assert.equal(uncapped.remaining, null);
  assert.equal(uncapped.resetsAt, status.resetsAt);
  const calls = fetch.mock.callCount();
  const blocked = makeMock();
  const rejected = await createMock(blocked).expect(409);
  assert.equal(rejected.body.error.code, 'AI_QUESTION_LIMIT_REACHED');
  assert.match(rejected.body.error.message, /8 left/);
  await lookup(blocked.requestId, platformToken, globalUrl).expect(404);
  assert.equal(fetch.mock.callCount(), calls);

  const concurrent = Array.from({ length: 2 }, () => payload({ ...catalogue, quantity: 5 }));
  bankGate = Promise.withResolvers();
  let responses;
  try {
    responses = await Promise.all(concurrent.map((body) => submit(body, token, bank)));
    assert.deepEqual(responses.map(({ status }) => status).sort(), [202, 409]);
    assert.deepEqual((await quotaRow()).aiQuestionQuota, { ...status, reserved: 5, remaining: 3 });
    assert.equal((await history()).body.meta.total, 2);
  } finally {
    bankGate.resolve();
    bankGate = undefined;
  }
  const accepted = concurrent[responses.findIndex(({ status }) => status === 202)];
  assert.equal((await terminalJob(accepted.requestId, token, bank)).status, 'completed');
  assert.equal((await getQuota()).remaining, 3);

  const draftUrl = `${mocks}/${completed.mockExamId}`;
  const draft = (
    await request(app).get(draftUrl).auth(platformToken, { type: 'bearer' }).expect(200)
  ).body.data;
  const [section] = draft.sections;
  const replacement = randomUUID();
  await request(app)
    .post(`${draftUrl}/questions/regenerate`)
    .auth(platformToken, { type: 'bearer' })
    .send({
      requestId: replacement,
      sectionId: section.id,
      questionId: section.questions[1].questionId,
    })
    .expect(202);
  assert.equal((await terminalJob(replacement, platformToken, globalUrl)).status, 'completed');
  assert.equal((await getQuota()).remaining, 2);

  fail = true;
  const failed = payload({ ...catalogue, quantity: 2 });
  await submit(failed, token, bank).expect(202);
  assert.equal((await terminalJob(failed.requestId, token, bank)).status, 'failed');
  assert.equal((await getQuota()).remaining, 2);

  await request(app)
    .patch(`${platformUrl}/${slug}`)
    .auth(platformToken, { type: 'bearer' })
    .send({ monthlyAiQuestionLimit: 19 })
    .expect(200);
  assert.equal((await getQuota()).remaining, 1);

  // Earlier quota records used updatedAt and the associated receipt for source attribution.
  await withOrganisation(org.id, () =>
    Setting.updateMany(
      { key: /^question_quota:/, 'value.quantity': { $in: [2, 10] } },
      { $unset: { 'value.source': '', 'value.completedAt': '' } },
      { timestamps: false },
    ).exec(),
  );
  const legacy = Setting.db.collection('questiongenerations');
  await legacy.insertMany([
    {
      _id: 'quota-history-old',
      organisationId: org._id,
      questionIds: questions.questionIds,
      createdAt: new Date('2024-09-01T06:30:00Z'),
    },
    { _id: 'quota-history-duplicate', organisationId: org._id, questionIds: questions.questionIds },
  ]);
  await withOrganisation(org.id, () =>
    saveGenerationReceipt('quota-history-duplicate', 'legacy', questions.questionIds),
  );
  const records = (await history()).body.data;
  assert.equal(records.length, 6);
  assert.deepEqual(
    records.slice(1).map(({ source, questionCount }) => [source, questionCount]),
    [
      ['mock_exam', 1],
      ['question_bank', 5],
      ['question_bank', 2],
      ['mock_exam', 10],
      ['question_bank', 2],
    ],
  );
  assert.equal(records.at(-1).generatedAt, '2024-09-01T06:30:00.000Z');
  const ownHistory = (
    await request(app)
      .get(`${platformUrl}/test-school/generation-usage`)
      .auth(platformToken, { type: 'bearer' })
      .expect(200)
  ).body.data;
  assert.ok(ownHistory.every(({ source }) => source === 'question_bank'));
  assert.ok(ownHistory.every(({ id }) => !records.some((item) => item.id === id)));
});

it('generates a complete Super Admin mock in one text request with a required diagram', async (context) => {
  const { classId, boardId, subjectId, topicId } = platformCurriculum;
  const other = await withPlatformScope(() => createCurriculum(admin.id, 'SECOND'));
  const unselected = await withPlatformScope(() =>
    Topic.create({ subjectId: other.subjectId, name: 'Unselected topic', createdBy: admin.id }),
  );
  let textCalls = 0;
  let corrupt = false;
  let omitIllustration = false;
  let overSectionLimit = false;
  const diagramGate = Promise.withResolvers();
  const shared = {
    subjectId,
    topicId,
    sectionIndex: 0,
    type: 'mcq_single',
    explanation: 'The correct answer follows from the givens.',
    correctAnswer: 1,
    options: ['One', 'Two', 'Three', 'Four'],
  };
  const fetch = mockOpenAI(context, async (endpoint, payload) => {
    if (endpoint.endsWith('/images/generations')) {
      assert.equal(payload.model, 'gpt-image-2');
      await diagramGate.promise;
      return Response.json({ data: [{ b64_json: diagram }] });
    }
    textCalls += 1;
    assert.equal(payload.model, 'gpt-6-luna');
    const input = JSON.parse(payload.input);
    if (input.previousStem) {
      assert.equal(input.previousStem, 'Which point is marked in the diagram?');
      return textResponse(payload, { stem: 'Which two points in the diagram are farthest apart?' });
    }
    assert.deepEqual(
      input.subjects.map(({ id, count, topics }) => [id, count, topics.map((topic) => topic.id)]),
      [
        [subjectId, 2, [topicId]],
        [other.subjectId, 1, [other.topicId]],
      ],
    );
    assert.ok(payload.text.format.schema.required.includes('illustratedQuestion'));
    assert.deepEqual(
      input.sections.map(({ questionLimit }) => questionLimit),
      [2, 1],
    );
    const questions = [
      {
        ...shared,
        sectionIndex: overSectionLimit ? 1 : 0,
        stem: 'Which number is shown?',
        diagram: null,
      },
      {
        ...shared,
        stem: 'Which point is marked in the diagram?',
        diagram: {
          prompt: 'Draw an axis with marked points.',
          alt: 'A number line with four marked points.',
        },
      },
      {
        subjectId: other.subjectId,
        topicId: corrupt ? unselected.id : other.topicId,
        sectionIndex: 1,
        type: 'true_false',
        stem: 'An even number is divisible by two.',
        explanation: 'This is the definition.',
        correctAnswer: true,
        diagram: null,
      },
    ];
    return Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                ...(!omitIllustration && { illustratedQuestion: questions[1] }),
                subjects: { subject_0: [questions[0]], subject_1: [questions[2]] },
              }),
            },
          ],
        },
      ],
    });
  });
  const storage = context.mock.method(S3Client.prototype, 'send', async () => ({}));
  const body = {
    requestId: randomUUID(),
    classId,
    boardId,
    subjectTopics: [
      { subjectId, topicIds: [topicId] },
      { subjectId: other.subjectId, topicIds: [other.topicId] },
    ],
    mockExam: {
      title: 'AI mock',
      durationMinutes: 40,
      subjectIds: [subjectId, other.subjectId],
      subjectQuestionTargets: [
        { subjectId, count: 2 },
        { subjectId: other.subjectId, count: 1 },
      ],
      classIds: [classId],
      boardIds: [boardId],
      initialPaper: {
        markingScheme: 'section',
        sections: [
          { title: 'Choices', marksPerQuestion: 2, questionLimit: 2 },
          { title: 'Statements', marksPerQuestion: 3, questionLimit: 1 },
        ],
      },
    },
  };
  const mocks = globalUrl.replace(/questions$/, 'mock-exams');
  const submitMock = (payload, token = platformToken, base = mocks) =>
    request(app)
      .post(base + '/generate')
      .auth(token, { type: 'bearer' })
      .send(payload);

  await submitMock(body, adminToken, prefix + '/mock-exams').expect(404);
  await submitMock(body, adminToken).expect(403);
  await submitMock({ ...body, subjectTopics: body.subjectTopics.slice(1) }).expect(422);
  await submitMock({
    ...body,
    mockExam: {
      ...body.mockExam,
      initialPaper: {
        ...body.mockExam.initialPaper,
        sections: body.mockExam.initialPaper.sections.map((section) => ({
          ...section,
          questionLimit: 1,
        })),
      },
    },
  }).expect(422);
  await submitMock({
    ...body,
    subjectTopics: [body.subjectTopics[0], { subjectId: other.subjectId, topicIds: [topicId] }],
  }).expect(400);
  await submitMock({
    ...body,
    mockExam: { ...body.mockExam, subjectQuestionTargets: [{ subjectId, count: 1 }] },
  }).expect(422);
  assert.equal(fetch.mock.callCount(), 0);
  await submitMock(body).expect(202);
  await submitMock(body).expect(202);
  try {
    let progress;
    for (let index = 0; index < 100; index += 1) {
      progress = (await lookup(body.requestId, platformToken, globalUrl).expect(200)).body.data;
      if (progress.stage === 'diagrams' || progress.status === 'failed') break;
      await delay(100);
    }
    assert.equal(progress.stage, 'diagrams', progress.message);
    assert.deepEqual(progress.progress, {
      questionTotal: 3,
      questionsWritten: 3,
      diagramTotal: 1,
      diagramsDone: 0,
    });
  } finally {
    diagramGate.resolve();
  }
  const result = await terminalJob(body.requestId, platformToken, globalUrl);
  assert.equal(result.status, 'completed', result.message);
  assert.equal(result.questionIds.length, 3);
  assert.equal(result.diagramCount, 1);
  const saved = (
    await request(app)
      .get(mocks + '/' + result.mockExamId)
      .auth(platformToken, { type: 'bearer' })
      .expect(200)
  ).body.data;
  assert.equal(saved.status, 'draft');
  assert.equal(saved.totalMarks, 7);
  assert.deepEqual(
    saved.sections.map(({ questionLimit }) => questionLimit),
    [2, 1],
  );
  assert.deepEqual(
    saved.sections.flatMap(({ questions }) =>
      questions.map(({ question }) => question.media.length),
    ),
    [1, 0, 0],
  );
  assert.deepEqual(
    saved.sections.map((section) => section.questions.map(({ questionId }) => questionId)),
    [result.questionIds.slice(0, 2), result.questionIds.slice(2)],
  );
  assert.equal(
    await withPlatformScope(() =>
      PlatformQuestion.countDocuments({
        _id: { $in: result.questionIds },
        aiGenerated: true,
        isActive: true,
      }).exec(),
    ),
    3,
  );
  assert.equal(await Question.countDocuments({ _id: { $in: result.questionIds } }), 0);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(textCalls, 1);
  assert.equal(storage.mock.callCount(), 1);

  omitIllustration = true;
  const textOnlyId = randomUUID();
  await submitMock({ ...body, requestId: textOnlyId }).expect(202);
  const textOnly = await terminalJob(textOnlyId, platformToken, globalUrl);
  assert.equal(textOnly.status, 'failed');
  assert.equal(textOnly.mockExamId, undefined);
  assert.equal(storage.mock.callCount(), 1);
  omitIllustration = false;

  overSectionLimit = true;
  const overLimitId = randomUUID();
  await submitMock({ ...body, requestId: overLimitId }).expect(202);
  assert.equal((await terminalJob(overLimitId, platformToken, globalUrl)).status, 'failed');
  assert.equal(storage.mock.callCount(), 1);
  overSectionLimit = false;

  corrupt = true;
  const badId = randomUUID();
  await submitMock({ ...body, requestId: badId }).expect(202);
  assert.equal((await terminalJob(badId, platformToken, globalUrl)).status, 'failed');
  assert.equal(storage.mock.callCount(), 1);
  corrupt = false;

  const original = saved.sections[0].questions[0];
  const replacePath = mocks + '/' + result.mockExamId + '/questions/regenerate';
  const replacementRequest = {
    requestId: randomUUID(),
    sectionId: saved.sections[0].id,
    questionId: original.questionId,
  };
  const regenerate = (payload, token = platformToken) =>
    request(app).post(replacePath).auth(token, { type: 'bearer' }).send(payload);
  await regenerate(replacementRequest, adminToken).expect(403);
  await regenerate(replacementRequest).expect(202);
  const regenerated = await terminalJob(replacementRequest.requestId, platformToken, globalUrl);
  assert.equal(regenerated.status, 'completed', regenerated.message);
  assert.equal(regenerated.mockExamId, result.mockExamId);
  const [newQuestionId] = regenerated.questionIds;
  assert.notEqual(newQuestionId, original.questionId);
  const refreshed = (
    await request(app)
      .get(mocks + '/' + result.mockExamId)
      .auth(platformToken, { type: 'bearer' })
      .expect(200)
  ).body.data;
  const sections = structuredClone(refreshed.sections);
  const replacement = sections[0].questions[0];
  assert.equal(replacement.questionId, newQuestionId);
  assert.equal(replacement.question.media.length, 1);
  sections[0].questions[0] = {
    ...replacement,
    questionId: original.questionId,
    question: original.question,
  };
  assert.deepEqual(sections, saved.sections);
  assert.equal(refreshed.totalMarks, saved.totalMarks);
  await withPlatformScope(async () => {
    assert.ok(await PlatformQuestion.exists({ _id: original.questionId }));
    assert.ok(await PlatformQuestion.exists({ _id: newQuestionId, aiGenerated: true }));
  });
  await regenerate({ ...replacementRequest, requestId: randomUUID() }).expect(409);

  const fail = {
    ...body,
    requestId: randomUUID(),
    mockExam: { ...body.mockExam, title: 'Failed AI mock' },
  };
  context.mock.method(MockExam, 'create', async () => {
    throw new Error('Mock write failed');
  });
  const before = await withPlatformScope(() => PlatformQuestion.countDocuments().exec());
  await submitMock(fail).expect(202);
  const failure = await terminalJob(fail.requestId, platformToken, globalUrl);
  assert.equal(failure.status, 'failed');
  assert.equal(await withPlatformScope(() => PlatformQuestion.countDocuments().exec()), before);
  assert.equal(
    await withPlatformScope(() => MockExam.exists({ title: fail.mockExam.title }).exec()),
    null,
  );
});

it('filters by AI generation and backfills earlier questions without changing their edit dates', async () => {
  const entry = {
    subjectId: curriculum.subjectId,
    classIds: [curriculum.classId],
    boardIds: [curriculum.boardId],
    topicIds: [curriculum.topicId],
    type: 'fill_blank',
    difficulty: 'medium',
    correctAnswer: ['two'],
  };
  const [older, manual] = await Question.create([
    { ...entry, stem: 'Older arithmetic question ____', createdBy: teacher.id },
    { ...entry, stem: 'Manual arithmetic question ____', createdBy: teacher.id },
  ]);
  await saveGenerationReceipt(randomUUID(), 'older-request', [older._id]);

  const list = (params) =>
    request(app).get(url).query(params).auth(teacherToken, { type: 'bearer' }).expect(200);
  const filters = { search: 'arithmetic question', onlyMine: true, isActive: true };
  assert.equal((await list({ ...filters, aiGenerated: true })).body.meta.total, 0);
  assert.equal(await withPlatformScope(backfillGeneratedQuestions), 1);
  assert.equal(await withPlatformScope(backfillGeneratedQuestions), 0);
  const generated = await list({ ...filters, aiGenerated: true });
  assert.equal(generated.body.meta.total, 1);
  assert.equal(generated.body.data[0].id, older.id);
  assert.equal(generated.body.data[0].updatedAt, older.updatedAt.toISOString());
  const { body: unfiltered } = await list(filters);
  assert.equal(unfiltered.data.find((item) => item.id === older.id).aiGenerated, true);
  assert.equal(unfiltered.data.find((item) => item.id === manual.id).aiGenerated, undefined);
  assert.deepEqual(
    (await list({ ...filters, aiGenerated: false })).body.data.map((item) => item.id),
    [manual.id],
  );
});

it('rejects unauthorised or inactive selections and disabled types before calling OpenAI', async (context) => {
  const fetch = mockOpenAI(context, (_endpoint, body) => textResponse(body));
  await submit(payload(), moderatorToken).expect(403);
  await submit(payload({ ...platformCurriculum }), teacherToken).expect(403);
  await submit(payload({ ...platformCurriculum })).expect(400);
  await submit(payload({ includeDiagram: true, quantity: 4 })).expect(422);
  const archived = await Topic.create({
    subjectId: curriculum.subjectId,
    name: 'Archived',
    isActive: false,
    createdBy: admin.id,
  });
  await submit(payload({ topicId: archived.id })).expect(400);
  await updateQuestionTypeSettings({ enabledTypes: ['true_false'] }, admin);
  try {
    await submit(payload()).expect(400);
  } finally {
    await updateQuestionTypeSettings({ enabledTypes: QUESTION_TYPE_VALUES }, admin);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

it('rechecks the teacher scope after generation and saves nothing if access changed', async (context) => {
  const count = await Question.countDocuments();
  mockOpenAI(context, async (_endpoint, body) => {
    await withOrganisation(fixtureId, () =>
      User.updateOne({ _id: teacher.id }, { $set: { subjects: [] } }),
    );
    return textResponse(body);
  });
  const body = payload();
  try {
    await submit(body, teacherToken).expect(202);
    const result = await terminalJob(body.requestId, teacherToken);
    assert.equal(result.status, 'failed');
    assert.match(result.message, /access or the selected curriculum changed/);
    assert.equal(await Question.countDocuments(), count);
  } finally {
    await User.updateOne({ _id: teacher.id }, { $set: { subjects: [curriculum.subjectId] } });
  }
});

it('saves zero questions after malformed model output, an invalid key, or a provider timeout', async (context) => {
  const count = await Question.countDocuments();
  const scenarios = [
    () =>
      Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'not JSON' }] }],
      }),
    (body) => textResponse(body, { correctAnswer: 8 }),
    () => {
      throw new DOMException('Request aborted', 'TimeoutError');
    },
  ];
  let calls = 0;
  const scenarioOrder = [0, 0, 1, 2, 2];
  mockOpenAI(context, (_endpoint, body) => scenarios[scenarioOrder[calls++]](body));
  for (let index = 0; index < 3; index += 1) {
    const body = payload({ quantity: 2 });
    await submit(body).expect(202);
    const result = await terminalJob(body.requestId);
    assert.equal(result.status, 'failed');
    assert.match(result.message, /No questions were added/);
  }
  assert.equal(calls, 5);
  assert.equal(await Question.countDocuments(), count);
});

it('recovers a temporary AI outage once and never retries invalid credentials', async (context) => {
  let calls = 0;
  mockOpenAI(context, (_endpoint, body) => {
    calls++;
    if (calls === 1) return Response.json({}, { status: 503 });
    if (calls === 2) return textResponse(body);
    return Response.json({}, { status: 401 });
  });
  const count = await Question.countDocuments();
  const first = payload();
  await submit(first).expect(202);
  const completed = await terminalJob(first.requestId);
  assert.equal(completed.status, 'completed', completed.message);
  assert.equal(calls, 2);
  const second = payload();
  await submit(second).expect(202);
  const failed = await terminalJob(second.requestId);
  assert.equal(failed.status, 'failed');
  assert.match(failed.message, /administrator/);
  assert.equal(calls, 3);
  assert.equal(await Question.countDocuments(), count + 1);
});

it('retries a failed image and replaces the affected question with standalone text', async (context) => {
  let attempts = 0;
  mockOpenAI(context, (endpoint, body) => {
    if (endpoint.endsWith('/images/generations')) {
      attempts++;
      return Response.json({ error: { code: 'server_error' } }, { status: 503 });
    }
    return textResponse(body, {
      stem: JSON.parse(body.input).avoidStems
        ? 'What is one plus one?'
        : 'How many circles are shown?',
    });
  });
  const body = payload({ includeDiagram: true });
  await submit(body).expect(202);
  const result = await terminalJob(body.requestId);
  assert.equal(attempts, 2);
  assert.equal(result.textFallbackCount, 1);
  assert.equal(result.diagramCount, 0);
  const saved = await Question.findById(result.questionIds[0]);
  assert.match(saved.stem, /What is one plus one/);
  assert.equal(saved.media?.length ?? 0, 0);
});

it('cleans up diagram uploads on upload failure and rolls back inserts when the receipt fails', async (context) => {
  const count = await Question.countDocuments();
  mockOpenAI(context, (endpoint, body) =>
    endpoint.endsWith('/responses')
      ? textResponse(body)
      : Response.json({ data: [{ b64_json: diagram }] }),
  );
  const keys = new Set();
  let failUpload = true;
  let uploads = 0;
  context.mock.method(S3Client.prototype, 'send', async (command) => {
    if (command.constructor.name === 'PutObjectCommand') {
      keys.add(command.input.Key);
      uploads += 1;
      if (failUpload && uploads === 2) throw new Error('Lost upload response');
    } else {
      keys.delete(command.input.Key);
    }
  });
  const uploading = payload({ quantity: 2, includeDiagram: true });
  await submit(uploading).expect(202);
  assert.equal((await terminalJob(uploading.requestId)).status, 'failed');
  assert.equal(uploads, 2);
  assert.equal(keys.size, 0);
  assert.equal(await Question.countDocuments(), count);

  failUpload = false;
  const createSetting = Setting.create.bind(Setting);
  context.mock.method(Setting, 'create', async (record) => {
    if (record.key.startsWith('question_generation:')) throw new Error('Receipt write failed');
    return createSetting(record);
  });
  const saving = payload({ quantity: 2, includeDiagram: true });
  await submit(saving).expect(202);
  assert.equal((await terminalJob(saving.requestId)).status, 'failed');
  assert.equal(uploads, 4);
  assert.equal(keys.size, 0);
  assert.equal(await Question.countDocuments(), count);
});
