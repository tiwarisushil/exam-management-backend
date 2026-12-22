import {
  field as f,
  number as n,
  object as obj,
  list,
  id,
  nullable,
  profile,
  subjectId,
  topicId,
  job,
  paperTitle,
  thumbnailUrl,
  durationMinutes,
  amountMinor,
  bundleId,
  mockExamId,
  date,
} from './fields.js';
const classes = list(
  'Active classes in display order.',
  obj('Class option.', {
    _id: id('class', 'Send this as classId.'),
    name: f('Class label.', 'Grade 10'),
    code: f('Short class code.', 'G10'),
  }),
);
const boards = list(
  'Active examination boards.',
  obj('Board option.', {
    _id: id('board', 'Send this as boardId.'),
    name: f('Board label.', 'Central Board'),
    code: f('Board code.', 'CBSE'),
  }),
);
const category = {
  id: id('category', 'Category used to filter test series.'),
  name: f('Category name.', 'School exams'),
  icon: f('Icon key used by the catalogue.', 'exam'),
};
const series = {
  id: bundleId,
  name: f('Test series name.', 'Algebra essentials'),
  description: f('Learner-facing summary.', 'A series on linear equations.'),
  amountMinor,
  thumbnailUrl,
};
const trial = f('True if this mock can be tried before purchase.', false);
const paper = {
  id: mockExamId,
  title: paperTitle,
  thumbnailUrl,
  duration: n('Time limit in minutes.', 30),
  marks: n('Maximum available score.', 10),
  subjectIds: list('Subjects covered by the paper.', subjectId),
};
const bundle = obj('Test series with learner-specific access.', {
  ...series,
  preview: f('Allows simulated checkout with explicit confirmation.', false),
  pending: f('An order exists but payment is unconfirmed.', false),
  categories: list('Active categories.', obj('Category.', category)),
  purchase: nullable(
    obj('Null until this learner owns the series.', {
      simulated: f('True for a preview order without a real charge.', false),
      paidAt: date('Payment confirmation time.'),
      paymentId: f('Gateway payment reference.', 'pay_Example456'),
    }),
  ),
  tests: list(
    'Mocks available through this series.',
    obj('One test within a bundle.', {
      mockId: mockExamId,
      title: paperTitle,
      thumbnailUrl,
      durationMinutes,
      trial,
      access: f(
        'Use resume to reopen an attempt, trial or available to start, bundle_required for checkout and hidden for unavailable tests.',
        'available',
      ),
      completed: f('At least one finished attempt exists.', true),
      attemptId: id(
        'attempt',
        'Latest finished attempt for result lookup. To resume, call mock start with bundleId.',
      ),
      score: n('Marks on the latest finished attempt when published.', 8),
      maxScore: n('Maximum marks for that attempt.', 10),
    }),
  ),
});
const paid = obj('Confirmed order.', { status: f('Refresh the owned list once paid.', 'paid') });
const order = obj('Pass these values to Razorpay checkout.', {
  key: f('Public gateway key.', 'rzp_test_example'),
  order_id: f('Gateway order identifier.', 'order_Example123'),
  amount: amountMinor,
  currency: f('Currency code for amount.', 'INR'),
  testIds: list('Mock IDs frozen for this order.', mockExamId),
  description: series.name,
});
const jobId = f('Poll /individual/practice/ai-mock/{jobId} using this UUID.', job);
const progress = obj('Counts during generation.', {
  questionTotal: n('Requested question count.', 10),
  questionsWritten: n('Questions written so far.', 4),
  diagramTotal: n('Planned diagrams.', 2),
  diagramsDone: n('Completed diagrams.', 1),
});
export const catalogResponses = {
  '/catalog': obj('Public course catalogue before checking eligibility.', {
    categories: list(
      'Visible category filters.',
      obj('Category card.', { ...category, subtitle: f('Secondary label.', 'Practice by topic') }),
    ),
    subjects: list(
      'Subjects with available topics.',
      obj('Public subject.', {
        id: subjectId,
        name: f('Subject label.', 'Mathematics'),
        topics: n('Number of topics.', 12),
      }),
    ),
    standalone: list('Mocks outside a reserved series.', obj('Public mock card.', paper)),
    series: list(
      'Published bundles.',
      obj('Public series.', {
        ...series,
        categoryIds: list('References into categories.', category.id),
        tests: list(
          'Mocks in display order.',
          obj('Public mock within this series.', { ...paper, trial }),
        ),
      }),
    ),
  }),
  '/curriculum': obj('Use _id for registration selections.', { classes, boards }),
  '/academic-profile': obj('Saved values. A cleared choice can be null.', profile),
  '/practice/topics': obj('Choose topics and group them by subjectId.', {
    classes,
    boards,
    subjects: list(
      'Subject options.',
      obj('Subject.', {
        _id: subjectId,
        name: f('Subject label.', 'Mathematics'),
        code: f('Short subject code.', 'MATH'),
      }),
    ),
    topics: list(
      'Active topics and subtopics.',
      obj('Topic option.', {
        _id: topicId,
        name: f('Topic label.', 'Linear equations'),
        subjectId,
        parentId: nullable(id('topic', 'Parent topic ID. Null for root entries.')),
      }),
    ),
  }),
  '/practice': obj('Private mock created and enrolled.', { id: mockExamId }),
  '/practice/ai-mock/status': obj('Check before offering generation.', {
    enabled: f('AI generation is configured.', true),
    diagramEnabled: f('Image generation and storage are available.', true),
    maxTextQuestions: n('Text question limit per request.', 50),
    maxDiagramQuestions: n('Diagram question limit per request.', 5),
  }),
  '/practice/ai-mock': obj('Generation queued.', { jobId }),
  '/practice/ai-mock/{jobId}': obj('Fields vary by job status.', {
    jobId,
    status: {
      ...f('Poll queued or generating jobs. Stop on completed or failed.', 'generating'),
      enum: ['queued', 'generating', 'completed', 'failed'],
    },
    stage: f('Current processing stage when available.', 'text'),
    progress,
    message: f('Failure explanation when status is failed.', 'Generation failed. Please retry.'),
    questionIds: list('Saved questions on completion.', id('question', 'Generated question ID.')),
    mockExamId,
    diagramCount: n('Diagrams saved on completion.', 2),
    textFallbackCount: n('Diagrams replaced by text.', 1),
  }),
  '/bundles': list('Eligible or purchased bundles.', bundle),
  '/bundles/owned': list('Purchased bundles.', bundle),
  '/bundles/{id}': bundle,
  '/bundles/{id}/checkout': {
    description: 'Gateway order or simulated preview purchase.',
    oneOf: [
      { ...order, required: ['order_id', 'key', 'amount', 'currency'] },
      {
        ...obj('Preview purchase.', {
          ...paid.properties,
          simulated: f('No real payment was taken.', true),
        }),
        required: ['simulated', 'status'],
      },
    ],
  },
  '/bundles/{id}/verify': paid,
};
