// Local sandbox only. The regular API never imports this file or mounts its checkout.
import { randomUUID } from 'node:crypto';
import { config } from '#config/index.js';
import { createApp } from '../app.js';
import { initInfrastructure } from '#loaders/index.js';
import { mongoose } from '#loaders/mongoose.js';
import { withPlatformScope } from '#modules/organisations/platform-scope.js';
import { PlatformAdmin } from '#modules/organisations/models.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { PlatformQuestion } from '#modules/questions/question.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { createMockExam, setPaper } from '#modules/mock-exams/mock-exam.service.js';
import { publishMockExam } from '#modules/mock-exams/mock-exam-publish.service.js';
import { MockTestBundle, BundlePurchase } from '#modules/individuals/bundle.models.js';
import { bundleLearner } from '#modules/individuals/bundle.routes.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { hashPassword } from '#utils/password.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { logger } from '#utils/logger.js';

if (
  config.env !== 'development' ||
  config.mongo.uri !== 'mongodb://127.0.0.1:27184/exam_bundle_demo?replicaSet=bundleDemo' ||
  config.redis.keyPrefix !== 'ems:bundle-demo:' ||
  !config.auth.individualFixedOtp
)
  throw new Error('Use the isolated local bundle demo launcher');

const papers = [
  [
    '01 · Number sense',
    [
      ['What is 25% of 80?', [15, 20, 25, 40], 1, 'Divide 80 by four to get 20.'],
      [
        'Which number comes next in 3, 6, 12, 24?',
        [27, 30, 36, 48],
        3,
        'Each term is twice the previous term.',
      ],
      ['What is 7 × 8 − 6?', [50, 52, 54, 56], 0, 'Multiply first, then subtract 6 from 56.'],
    ],
  ],
  [
    '02 · Everyday algebra',
    [
      ['Solve 3x + 5 = 20.', [3, 4, 5, 6], 2, 'Subtract 5, then divide by 3.'],
      ['If y = 4, what is 2y²?', [16, 32, 64, 8], 1, 'Square 4 before multiplying by 2.'],
      [
        'Two consecutive integers add up to 31. What is the smaller one?',
        [15, 16, 14, 13],
        0,
        'Solve 2x + 1 = 31.',
      ],
    ],
  ],
  [
    '03 · Practical geometry',
    [
      [
        'What is the area in square cm of a rectangle measuring 9 cm by 4 cm?',
        [13, 26, 32, 36],
        3,
        'Area is length times width.',
      ],
      [
        'A triangle has angles of 35° and 65°. How many degrees is its third angle?',
        [70, 75, 80, 90],
        2,
        'Subtract 100 from 180.',
      ],
      [
        'A square has a perimeter of 28 m. How long is each side in metres?',
        [4, 7, 14, 21],
        1,
        'Divide the perimeter by four.',
      ],
    ],
  ],
];

async function ensure(Model, filter, fields) {
  return (await Model.findOne(filter)) ?? Model.create({ ...filter, ...fields });
}
async function seed() {
  const admin = await ensure(
    PlatformAdmin,
    { email: 'author@demo.test' },
    { passwordHash: await hashPassword(randomUUID()) },
  );
  const author = { id: admin.id, role: 'admin' };
  await ensure(
    User,
    { role: 'individual', email: 'learner@demo.test' },
    { fullName: 'Demo Learner', status: USER_STATUS.ACTIVE },
  );
  const subject = await ensure(Subject, { code: 'MATH' }, { name: 'Mathematics' });
  const board = await ensure(Board, { code: 'CBSE' }, { name: 'CBSE' });
  const course = await ensure(SchoolClass, { code: 'CLASS8' }, { name: 'Class 8' });
  const topic = await ensure(
    Topic,
    { name: 'Maths foundations', subjectId: subject.id },
    { createdBy: admin.id },
  );
  const tests = [];
  for (const [title, items] of papers) {
    const mock =
      (await MockExam.findOne({ title })) ??
      (await createMockExam(
        {
          title,
          bundleOnly: true,
          subjectIds: [subject.id],
          subjectQuestionTargets: [{ subjectId: subject.id, count: items.length }],
          durationMinutes: 5,
        },
        author,
      ));
    if (mock.status === 'draft') {
      const questions = [];
      for (const [stem, answers, correct, text] of items) {
        const options = answers.map((v, i) => ({ key: 'abcd'[i], text: String(v) }));
        const q = await ensure(
          PlatformQuestion,
          { stem },
          {
            stemText: stem,
            subjectId: subject.id,
            boardIds: [board.id],
            classIds: [course.id],
            topicIds: [topic.id],
            primaryTopicId: topic.id,
            type: 'mcq_single',
            options,
            correctAnswer: options[correct].key,
            explanation: { text },
            createdBy: admin.id,
          },
        );
        questions.push({ questionId: q.id });
      }
      await setPaper(
        mock.id,
        {
          markingScheme: 'section',
          sections: [{ title: 'Mathematics', marksPerQuestion: 1, questions }],
        },
        author,
      );
      await publishMockExam(mock.id, author);
    }
    tests.push({ mockId: mock.id, trial: tests.length === 0 });
  }
  return ensure(
    MockTestBundle,
    { name: 'Maths Sprint · Demo Bundle' },
    {
      description:
        'Try Number sense for free. Unlock Algebra and Geometry with a simulated purchase. Each test has three questions and a five-minute timer. No money will be charged.',
      tests,
      protectedIds: tests.map((t) => t.mockId),
      amountMinor: 9900,
      status: 'published',
    },
  );
}

await initInfrastructure();
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const sample = await withPlatformScope(seed);
// The individual router supplies authentication, role checks and platform scope.
bundleLearner.post('/' + sample.id + '/demo-purchase', async (req, res) => {
  const studentId = req.user.id;
  if (!(await User.exists({ _id: studentId, role: 'individual', status: USER_STATUS.ACTIVE })))
    throw ApiError.forbidden();
  const bundle = await MockTestBundle.findOne({ _id: sample.id, status: 'published' });
  if (!bundle) throw ApiError.notFound();
  const filter = { studentId, bundleId: bundle.id };
  if (!(await BundlePurchase.exists(filter))) {
    try {
      await BundlePurchase.create({
        ...filter,
        status: 'paid',
        name: bundle.name,
        amountMinor: bundle.amountMinor,
        testIds: bundle.tests.map((t) => t.mockId),
        paidAt: new Date(),
        paymentId: 'demo_' + randomUUID(),
        orderId: 'demo_' + randomUUID(),
      });
    } catch (error) {
      if (error.code !== 11000 || !(await BundlePurchase.exists({ ...filter, status: 'paid' })))
        throw error;
    }
  }
  return sendSuccess(res, { status: 'paid' });
});
createApp().listen(4102, '127.0.0.1', () =>
  logger.info({ bundleId: sample.id }, 'Local bundle demo ready'),
);
