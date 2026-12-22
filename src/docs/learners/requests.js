import { ids, job, email, challenge, saved } from './fields.js';

const password = 'ExampleOnly123!';
const profile = { classId: ids.class, boardId: ids.board };
const topics = {
  requestId: job,
  topicIds: [ids.topic],
  difficulty: 'medium',
  subjectQuestionTargets: [{ subjectId: ids.subject, count: 10 }],
  durationMinutes: 30,
};
const material = {
  kind: 'text',
  text: 'A linear equation in one variable has the form ax + b = 0. When a is nonzero the solution is x = -b/a.',
};
const examples = {
  '/auth/register': { fullName: 'Asha Rao', email, academicProfile: profile },
  '/auth/otp/request': { email },
  '/auth/login': { email, password },
  '/auth/refresh': { refreshToken: 'replace-with-current-refresh-token' },
  '/auth/forgot-password': { email },
  '/auth/reset-password': {
    token: 'replace-with-token-from-reset-link',
    newPassword: 'NewExampleOnly456!',
  },
  '/auth/change-password': { currentPassword: password, newPassword: 'NewExampleOnly456!' },
  '/profile': { fullName: 'Asha Rao' },
  '/academic-profile': profile,
  '/attempts/mock/{mockExamId}/start': { bundleId: ids.bundle },
  '/attempts/mock/{mockExamId}/enrol': { bundleId: ids.bundle },
  '/attempts/{id}/answers': {
    answers: [{ questionId: ids.question, value: 'a', savedAt: saved }],
    timing: [{ questionId: ids.question, seconds: 45 }],
    clientSavedAt: saved,
  },
  '/attempts/{id}/submit': { idempotencyKey: job },
  '/attempts/{id}/integrity-warnings': {
    type: 'tab_switch',
    detail: 'Exam tab lost visibility',
    userAgent: 'Mozilla/5.0',
  },
  '/direct-exams/{token}/verify': { registrationNumber: 'STU-2026-014', dateOfBirth: '2008-04-23' },
  '/practice': { ...topics, count: 10 },
  '/practice/ai-mock': { ...topics, ...profile, title: 'Linear equations' },
  '/bundles/{id}/checkout': { simulate: false },
  '/bundles/{id}/verify': {
    razorpay_order_id: 'order_Example123',
    razorpay_payment_id: 'pay_Example456',
    razorpay_signature: 'replace-with-razorpay-callback-signature',
  },
};
const descriptions = {
  email: 'Learner email address used for sign-in or verification.',
  fullName: 'Learner display name, 2 to 120 characters after trimming.',
  password: 'Password issued by the organisation or set by the student.',
  currentPassword: 'Current password for the signed-in account.',
  newPassword:
    'Use 10 to 128 characters including uppercase, lowercase and a digit. Choose a different password.',
  token: 'Single-use token copied from the emailed password reset URL.',
  challengeId:
    'Use data.challengeId from the most recent registration or OTP request for this email.',
  code: 'Six digits from the email. Keep leading zeros by sending a string.',
  refreshToken:
    'Fallback only for clients without cookies. Browser clients send an empty JSON object with credentials.',
  academicProfile:
    'Optional academic selections. Omit if the learner has not chosen a class or board.',
  classId: 'Active class ID from GET /individual/curriculum → data.classes[]._id.',
  boardId: 'Active board ID from GET /individual/curriculum → data.boards[]._id.',
  bundleId: 'Send data[].id from /individual/bundles for bundle access. Omit for standalone mocks.',
  answers: 'Up to 100 changed answers. Use [] for timing-only updates.',
  questionId: 'Use questions[].questionId from the active attempt paper.',
  value:
    'Send an option key, an array of keys, a boolean or text according to the question type. Send null to clear.',
  savedAt:
    'UTC time the answer changed. Defaults to clientSavedAt. Times over five minutes ahead are rejected.',
  timing:
    'Cumulative time per question, up to 100 entries. Send at least one timing or answer entry.',
  seconds:
    'Total active seconds for this question since starting. The server retains the maximum reported value.',
  clientSavedAt: 'UTC timestamp for this save batch. Use the current device time.',
  idempotencyKey: 'Optional submission identifier, 8 to 128 characters. Reuse it on a retry.',
  type: 'Browser event observed during the active attempt.',
  detail: 'Short explanation of what triggered the warning.',
  userAgent: 'Browser identification string from the device that observed the event.',
  registrationNumber: 'School-issued candidate registration number from the exam invitation.',
  dateOfBirth: 'Candidate birth date on file at the school, in YYYY-MM-DD format.',
  requestId: 'Generate a UUID for each new paper. Reuse it only when retrying the same input.',
  topicIds: 'Active topic IDs from GET /individual/practice/topics → data.topics[]._id.',
  subjectQuestionTargets:
    'One entry per subject represented by the selected topics. Use data.topics[].subjectId to group them.',
  subjectId: 'ID of the subject that owns the selected topics.',
  count: 'Number of questions to generate in total.',
  durationMinutes: 'Attempt time limit in whole minutes, from 1 through 600.',
  difficulty: 'Target difficulty for all generated questions.',
  title: 'Optional title displayed in the learner’s papers.',
  material:
    'Alternative to topic selection. Send one text, website or file object with a total count.',
  kind: 'Select the source format. Send only the matching fields.',
  text: 'Study notes to generate questions from, up to 200,000 characters.',
  url: 'Public HTTPS page without credentials or a custom port.',
  format: 'File format matching the encoded bytes. Use jpg for JPEG.',
  data: 'Base64 file bytes without a data URL prefix, up to 10 MB decoded.',
  simulate:
    'Set true only after confirming a simulated purchase on a preview bundle. Omit or use false for real checkout.',
  razorpay_order_id: 'Order ID from the Razorpay callback. Must match checkout data.order_id.',
  razorpay_payment_id: 'Payment identifier returned by Razorpay for this order.',
  razorpay_signature:
    'Unmodified callback signature supplied by Razorpay. Never generate this on the client.',
};
const params = {
  slug: [
    'School URL segment used for sign-in. Keep the same slug throughout the session.',
    'test-school',
  ],
  page: ['Page number starting at 1.', 1],
  limit: ['Maximum records per page.', 20],
  unreadOnly: ['Use true for unread notifications only.', 'true'],
  bundleId: [descriptions.bundleId, ids.bundle],
  mockExamId: ['Mock ID from data.mocks[].id or a bundle test’s mockId.', ids.mock],
  examId: ['Scheduled exam ID from attempts/mine or direct verification data.exam.id.', ids.exam],
  token: [
    'Invitation token from the direct exam link. Do not use an access token.',
    'example-invitation-token',
  ],
  jobId: ['Use data.jobId returned by POST /individual/practice/ai-mock.', job],
  from: ['Relative page to return to after Google sign-in.', '/exam/catalog'],
  state: [
    'Opaque state returned by Google. Let the browser forward it unchanged.',
    'example-oauth-state',
  ],
  code: ['Temporary authorisation code supplied by Google on success.', 'example-oauth-code'],
  error: ['Google error returned instead of a code when consent fails.', 'access_denied'],
  kind: ['Include scheduled exams, mocks or both.', 'all'],
  sourceType: ['Filter by attempt source. Omit for both exam types.', 'mock_exam'],
  paperKind: ['Paper source. Select mock_exam for practice papers.', 'mock_exam'],
  days: ['Lookback window in days. Set 0 for all available dates.', 90],
  mode: ['Choose the first, latest or every attempt on each paper.', 'first'],
  dateField: ['Timestamp used for filtering the attempt history.', 'startAt'],
  dateFrom: ['Start date of the reporting window, YYYY-MM-DD.', '2026-09-01'],
  dateTo: ['End date of the reporting window, YYYY-MM-DD.', '2026-09-30'],
  difficulty: ['Restrict the report to this question difficulty.', 'medium'],
  classId: ['Restrict to attempts recorded for this class.', ids.class],
  batchId: ['Restrict to attempts recorded for this school batch.', ids.batch],
  subjectId: ['Subject to include in the report.', ids.subject],
  topicId: ['Topic to include within the selected subject.', ids.topic],
  subtopicId: ['Child topic to analyse.', ids.subtopic],
  paperId: ['Exam or mock ID corresponding to paperKind.', ids.mock],
  sourceQuestionId: ['Original question ID for a single-question breakdown.', ids.question],
};

const variants = [
  material,
  { kind: 'website', url: 'https://example.com/algebra' },
  {
    kind: 'file',
    format: 'png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=',
  },
];
function explain(schema, example, parent) {
  if (schema.oneOf) schema.oneOf.forEach((branch, i) => explain(branch, variants[i], parent));
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    child.description =
      parent === 'subjectQuestionTargets' && name === 'count'
        ? 'Questions allocated to this subject. All allocations must sum to the paper total.'
        : (descriptions[name] ?? child.description);
    child.example = example[name] ?? (name === 'material' ? material : 10);
    if (name === 'clientSavedAt' || name === 'savedAt')
      Object.assign(child, { type: 'string', format: 'date-time' });
    if (child.items) explain(child.items, child.example[0], name);
    else explain(child, child.example, name);
  }
}
export function documentInput(operation, route, individual) {
  const normalized = route.replace('/direct-attempts/', '/attempts/');
  if (route === '/analytics/me/learning') {
    operation.parameters = operation.parameters.filter(
      (p) => !['studentId', 'count'].includes(p.name),
    );
    if (individual)
      operation.description +=
        ' Select paperKind=mock_exam to see mock results. The server defaults to exam.';
  }
  const resource = route.startsWith('/bundles/')
    ? ['Bundle ID from the authenticated bundle list.', ids.bundle]
    : route.startsWith('/notifications/')
      ? ['Notification ID from data.items[].id.', ids.notification]
      : route.startsWith('/practice/')
        ? ['Practice mock ID returned by generation.', ids.mock]
        : [
            'Attempt ID returned by the start call. Use the same ID for the entire attempt.',
            ids.attempt,
          ];
  for (const p of operation.parameters ?? []) {
    const [description, example] = p.name === 'id' ? resource : params[p.name];
    p.description = description;
    p.example = example;
  }
  const body = operation.requestBody;
  if (!body) return;
  const media = body.content['application/json'];
  const example =
    individual && route === '/auth/login'
      ? { challengeId: challenge, code: '042817' }
      : examples[normalized];
  explain(media.schema, example);
  media.example = example;
  if (route === '/practice/ai-mock') {
    body.description =
      'Choose topics and subject allocations OR provide material and count. Use active class and board IDs. The total cannot exceed 50. Poll the job endpoint with data.jobId.';
    delete media.example;
    media.examples = { topics: { summary: 'Generate from selected topics', value: example } };
    for (const source of variants)
      media.examples[source.kind] = {
        summary: 'Generate from ' + source.kind,
        value: {
          ...profile,
          requestId: job,
          difficulty: 'medium',
          durationMinutes: 30,
          count: 5,
          material: source,
        },
      };
  }
  if (route === '/practice')
    body.description =
      'Choose active topics. The subject counts must sum to count, at most 100. Use data.id to start the generated mock.';
  if (normalized.endsWith('/answers'))
    body.description =
      'Replace the question ID, option key and timestamps with current paper values. Send at least one answer or timing entry.';
  if (route === '/auth/refresh') {
    body.required = true;
    body.description =
      'Send JSON `{}` with the refresh cookie and credentials included. Omitting the body returns 422. Only use refreshToken when the cookie is unavailable.';
    delete media.example;
    media.examples = {
      cookie: { summary: 'Browser with refresh cookie', value: {} },
      token: { summary: 'Client supplying a refresh token', value: example },
    };
  }
  if (route === '/bundles/{id}/checkout')
    body.description =
      'Executing checkout can create a real order. Use simulate=true only for a bundle marked preview.';
}
