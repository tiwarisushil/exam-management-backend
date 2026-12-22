import { z } from 'zod';
import { commonErrors, notFound, successResponse } from '#docs/components/responses.js';
import { jsonBody, queryParams } from '#docs/zod-openapi.js';
import { paginationQuerySchema } from '#utils/pagination.js';
import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import {
  analyticsQuery,
  scoreRangeQuery,
  platformAnalyticsQuery,
} from '#modules/admin/analytics.service.js';
import {
  individualPerformanceQuery,
  studentPerformanceQuery,
} from '#modules/reports/individual-performance.service.js';
import { listNotificationsQuerySchema } from '#modules/notifications/notification.validation.js';
import { attemptHistoryQuerySchema } from '#modules/users/user.validation.js';
import { listMockExamsQuerySchema } from '#modules/mock-exams/mock-exam.validation.js';
import { listQuestionsQuerySchema } from '#modules/questions/question.validation.js';
import { listResultsQuerySchema } from '#modules/reports/report.validation.js';
import { publishAudienceSchema } from '#modules/exams/paper-audience.js';
import { objectIdSchema } from '#utils/validators.js';

const directory = paginationQuerySchema.extend({
  search: z.string().max(120).optional(),
  status: z.enum(['enabled', 'suspended']).optional(),
});
const queries = {
  '/admin/analytics': analyticsQuery,
  '/admin/analytics/score-range': scoreRangeQuery,
  '/platform/analytics/dashboard': platformAnalyticsQuery,
  '/individual/analytics': individualPerformanceQuery,
  '/attempts/analytics/mine': studentPerformanceQuery,
  '/notifications': listNotificationsQuerySchema,
  '/users/{id}/attempt-history': attemptHistoryQuerySchema,
  '/mock-exams': listMockExamsQuerySchema,
  '/global-bank/questions': listQuestionsQuerySchema,
  '/exams/{id}/results/export': listResultsQuerySchema,
  '/platform/learning/accounts': withDateRange(directory, DATE_FIELDS.accounts),
  '/platform/organisations': withDateRange(
    directory.partial().extend({
      after: z.string().optional(),
      status: z.enum(['enabled', 'suspended', 'expired']).optional(),
    }),
    DATE_FIELDS.created,
  ),
};
const string = { type: 'string' },
  number = { type: 'number' },
  boolean = { type: 'boolean' },
  record = { type: 'object' };
const array = (items = record) => ({ type: 'array', items });
const object = (properties) => ({ type: 'object', properties });
const curriculum = object({
  classes: array(),
  boards: array(),
  subjects: array(),
  topics: array(),
});
const performance = object({
  summary: record,
  trend: array(),
  distribution: array(),
  retakes: array(),
  subjects: array(),
  topics: array(),
  items: array(),
});
const fields = {
  '/platform/learning/accounts/{id}/ai-quota': object({ planId: { ...string, nullable: true } }),
  '/platform/organisations/{slug}/generation-quota': object({
    limit: { ...number, nullable: true },
    used: number,
    reserved: number,
    remaining: { ...number, nullable: true },
    resetsAt: string,
  }),
  '/branding': object({
    slug: string,
    name: string,
    tagline: string,
    themeColor: string,
    logoUrl: string,
    loginPage: record,
  }),
  '/notifications/{id}/read': object({ id: string, readAt: string }),
  '/exams/{id}/item-analysis': object({
    examId: string,
    title: string,
    gradedAttempts: number,
    items: array(),
  }),
  '/exams/{id}/participation': object({
    examId: string,
    title: string,
    totalMarks: number,
    items: array(),
    summary: record,
  }),
  '/global-bank/library/questions/{id}': { $ref: '#/components/schemas/Question' },
  '/global-bank/questions/{id}': { $ref: '#/components/schemas/QuestionWithKey' },
  '/individual/practice/ai-mock/status': object({
    enabled: boolean,
    diagramEnabled: boolean,
    maxTextQuestions: number,
    maxDiagramQuestions: number,
  }),
  '/individual/practice/ai-mock/{jobId}': object({
    jobId: string,
    status: string,
    stage: string,
    message: string,
    questionsWritten: number,
  }),
  '/mock-exams/{id}/metadata': object({ organisationAudience: record }),
  '/platform/learning/mock-exams/{id}/metadata': object({
    bundleOnly: boolean,
    planIds: array(string),
    eligibility: record,
  }),
  '/users/bulk-students': object({ results: array(), created: number }),
  '/users/{id}/attempt-history': object({ student: record, items: array() }),
  '/individual/analytics': performance,
  '/attempts/analytics/mine': performance,
  '/direct-exams/{token}/verify': object({
    accessToken: string,
    exam: object({
      id: string,
      title: string,
      scheduleStart: string,
      scheduleEnd: string,
      durationMinutes: number,
    }),
  }),
  '/platform/login': object({ accessToken: string }),
  '/platform/organisations': object({ slug: string, loginPath: string }),
  '/platform/organisations/{slug}': object({ slug: string }),
  '/platform/analytics': array(),
  '/auth/forgot-password': object({ message: string }),
  '/auth/reset-password': object({ revoked: number }),
  '/notifications': object({ items: array(), unreadCount: number }),
  '/notifications/unread-count': object({ unreadCount: number }),
  '/notifications/read-all': object({ updated: number }),
  '/mock-exams/{id}/results': object({ batches: array(), items: array(), total: number }),
  '/mock-exams/{id}/results/export': object({ title: string, batch: string, items: array() }),
  '/mock-exams/{id}/results/{studentId}': object({ items: array(), total: number }),
  '/individual/branding': object({ name: string, themeColor: string }),
  '/individual/curriculum': object({
    classes: array(object({ _id: string, name: string, code: string })),
    boards: array(object({ _id: string, name: string, code: string })),
  }),
  '/individual/academic-profile': object({
    classId: { ...string, nullable: true },
    boardId: { ...string, nullable: true },
  }),
  '/individual/practice/topics': curriculum,
  '/global-bank/curriculum': curriculum,
  '/platform/learning/curriculum': curriculum,
  '/individual/practice': object({ id: string }),
  '/individual/practice/{id}/paper': object({
    title: string,
    durationMinutes: number,
    questions: array(),
  }),
  '/platform/learning/accounts/{id}/status': object({ status: string }),
  '/platform/learning/accounts/{id}/plan': object({ planId: { ...string, nullable: true } }),
  '/platform/learning/workspace-user': object({
    id: string,
    fullName: string,
    role: string,
    permissions: array(string),
  }),
  '/attempts/catalog': object({ mocks: array() }),
  '/individual/attempts/catalog': object({ mocks: array() }),
  '/attempts/results/mine': object({ items: array(), summary: record }),
  '/attempts/mock/{mockExamId}/enrol': object({ id: string, mockExamId: string, already: boolean }),
  '/attempts/mock/{mockExamId}/start': object({
    id: string,
    mockExamId: string,
    serverEndAt: string,
  }),
};
const notes = {
  '/health/info':
    'Check service, environment and API prefix before diagnosing a deployment mismatch.',
  '/auth/sessions':
    'Display active refresh sessions for the signed-in account. Use logout-all to revoke them together.',
  '/profile/batches': 'Use the returned batch names to populate filters for the signed-in user.',
  '/users/{id}':
    'Use the ID from the user directory to populate the account details and edit form.',
  '/batches':
    'Identify existing batches by their current name in the query. For a rename put the new name in the body. Use classIds to link classes.',
  '/batches/students':
    'Pass the batch name in the query. Assign or remove 1 to 500 students total. Keep the two ID lists disjoint.',
  '/batches/teachers':
    'Use the batch name to load teacher IDs. To change membership send assign and remove arrays with at least one change and no repeated IDs.',
  '/topics/suggest':
    'Review the proposed topics before saving the selected ones through the bulk endpoint.',
  '/topics/bulk':
    'Submit the reviewed topics together. Reload the subject tree to use the saved IDs.',
  '/questions/generation/status':
    'Check enabled and diagramEnabled before showing the generator and respect the maximum question counts.',
  '/questions/generate/{jobId}':
    'Use the jobId from generation. Poll while queued or generating. Stop on failure or completion.',
  '/admin/people':
    'Select a role and page of people. Keep the selected account ID to open its records.',
  '/admin/people/{id}/records':
    'Use the account ID from the people directory and choose the record type for the detail panel.',
  '/admin/people/{id}/batches':
    'Send the teacher ID in the path and the complete selection of batch names in names.',
  '/platform/organisations/{slug}':
    'Use the existing school slug. Reload the organisation directory after changing access or subscription terms.',
  '/platform/learning/accounts/{id}/status':
    'Send disabled to revoke existing sessions. Send active to allow a new sign-in.',
  '/admin/analytics/score-range':
    'Set min and max to percentages from 0 to 100 with at most two decimal places. Compare count with total.',
  '/admin/analytics':
    'Start with the overview. Switch view to students, exams, teachers or curriculum for a breakdown and use id for detail.',
  '/platform/analytics/dashboard':
    'Omit id for overview. For mock-results supply the mock ID in id. Use mockExamId only for a selected individual.',
  '/platform/analytics':
    'Use the monthly usage totals for a quick summary. Use the dashboard endpoint for filtered detail.',
  '/platform/organisations/{slug}/generation-usage':
    'Page through completed generation jobs newest first. Use questionCount and source to explain consumption.',
  '/saas/plans':
    'Use available basic and pro plans for the public pricing screen. Prices and limits come from the returned plan.',
  '/platform/plans':
    'Use the organisation plan directory for provisioning. To add a plan specify its tier, rates and limits.',
  '/platform/plans/{id}':
    'Send the full plan configuration including unchanged required fields. Use the plan ID from the directory.',
  '/notifications/unread-count':
    'Read data.unreadCount to update the inbox badge without loading the full inbox.',
  '/notifications/read-all':
    'Use data.updated for the number of changes. Refresh the badge after the request.',
  '/notifications/{id}/read':
    'Use the notification ID from the inbox. Update the row with the returned read timestamp.',
  '/users/{id}/attempt-history':
    'Use the student account ID and date filters. Render the returned student and attempt items together.',
  '/exams/{id}/item-analysis':
    'Use gradedAttempts as the sample size when comparing question statistics in items.',
  '/exams/{id}/participation':
    'Read summary for totals and items for individual attempts, including those still in progress.',
  '/mock-exams/landing':
    'Show publicly listed mocks on the school sign-in page. Load the authenticated catalogue for eligibility.',
  '/mock-exams':
    'Page through the authoring list or create a draft with per-subject question targets. Use the new ID when saving its paper.',
  '/mock-exams/{id}':
    'Use sections and readiness to populate the editor. Submit only changed draft fields on PATCH.',
  '/mock-exams/{id}/results':
    'Use batches for aggregate scores and items with total for the paginated student list.',
  '/mock-exams/{id}/results/{studentId}':
    'Pass the mock and student IDs from results. Use total to page through graded attempts.',
  '/mock-exams/{id}/paper/random-questions':
    'Review selected questions before saving them to sections with PUT on the paper endpoint.',
  '/mock-exams/{id}/metadata':
    'Use batch names and class IDs to change the organisation audience. Read organisationAudience after saving.',
  '/platform/learning/mock-exams/{id}/metadata':
    'Choose plan IDs from mock-exams/plans. Check bundleOnly and eligibility before listing the mock.',
  '/global-bank/curriculum':
    'Build the global bank filters from these subject, class, board and topic IDs.',
  '/global-bank/questions':
    'Browse active platform questions. Use the returned ID in the library preview before selecting a question.',
  '/global-bank/questions/{id}':
    'Use the global question ID to retrieve the answer key for staff review. Keep answers out of learner screens.',
  '/individual/branding':
    'Use name and themeColor to style the learner sign-in screen before authentication.',
  '/individual/curriculum':
    'Populate the registration form with active classes and boards. Keep their IDs for academicProfile.',
  '/individual/academic-profile':
    'Use IDs from the curriculum endpoint. Reload eligible papers after saving the selection.',
  '/individual/practice/topics':
    'Use the returned curriculum to select subject and topic IDs for practice generation.',
  '/individual/practice/{id}/paper':
    'Use the ID returned by practice creation to preview the ordered questions and duration.',
  '/individual/analytics':
    'Use summary and trend for progress, retakes for repeat attempts and items for the history list.',
  '/attempts/analytics/mine':
    'Apply the date window to your attempts. Use summary and trend for charts and items for individual results.',
  '/attempts/catalog':
    'Read data.mocks and check access before offering enrolment or resuming an attempt.',
  '/platform/learning/accounts':
    'Search by learner name and filter by enabled or suspended. Use the returned account ID for status or plan changes.',
  '/platform/learning/curriculum':
    'Use the platform subject, board, class and topic IDs for global authoring forms.',
  '/platform/learning/workspace-user':
    'Use the returned role and permissions when displaying global authoring controls.',
  '/platform/learning/plans':
    'Manage learner plans separately from school subscriptions. Use monthlyAiQuestionLimit for generation allowances.',
  '/platform/learning/plans/{id}':
    'Send only the plan fields that changed. Use available to control new assignments.',
  '/platform/learning/mock-exams/plans':
    'Use the returned plan IDs for the eligibility selector in mock metadata.',
  '/branding':
    'Use the public slug, logoUrl and themeColor for the sign-in screen. Only an organisation administrator can update branding.',
  '/individual/practice/ai-mock/status':
    'Check enabled and diagramEnabled before offering generation. Limit requested counts to the returned maxima.',
  '/individual/practice/ai-mock/{jobId}':
    'Poll while queued or generating. Stop on completion or failure and show message if generation failed.',
  '/mock-exams/{id}/paper':
    'Send the ordered sections and question references. Use the returned paperSummary and readiness to check whether the draft can be published.',
  '/mock-exams/{id}/publish':
    'Review readiness before publishing. Supply audience and thumbnail together using multipart when needed.',
  '/mock-exams/{id}/unpublish':
    'Return the mock to draft before changing the paper. Refresh its status and readiness.',
  '/mock-exams/{id}/landing':
    'Control visibility on the public landing list independently of the publication step.',
  '/attempts/results/mine':
    'Includes unfinished attempts. Only display scores for published results.',
  '/global-bank/library/questions/{id}':
    'Use the library preview when browsing. Use the separate question detail route when the answer key is needed.',
  '/platform/organisations/{slug}/generation-quota':
    'Use remaining to limit new requests and resetsAt to display the next reset. A null remaining value indicates no cap.',
  '/users/bulk-students':
    'Inspect results for each row, including failures. created counts successful accounts.',
  '/direct-exams/{token}/verify':
    'Use the token from the invitation URL. Use data.accessToken only on direct-attempts routes and data.exam.id to start.',
  '/platform/login':
    'Paste data.accessToken into Authorize to manage organisations and the global bank.',
  '/platform/organisations':
    'For a directory use page and limit or pass the last next cursor as after. Creation returns slug and loginPath for the school administrator.',
  '/auth/forgot-password':
    'Show the same confirmation whether the email exists or not. The reset link opens the password form.',
  '/auth/reset-password':
    'Submit the token from the reset link with the new password. Sign in again after existing sessions are revoked.',
  '/individual/auth/register':
    'Store challengeId and use resendAfterSeconds for the timer. Submit the emailed code to /individual/auth/login.',
  '/individual/auth/otp/request':
    'Keep challengeId until expiresInSeconds. Send it with the six-digit email code to /individual/auth/login.',
  '/individual/auth/login':
    'Send code as a string to preserve leading zeros. Keep the refresh cookie and authorize with data.accessToken.',
  '/individual/auth/google/start':
    'Navigate to this URL in the browser. Set from to /exam or a path under /exam/ such as /exam/catalog. Other paths fall back to /individual/exam. Swagger Execute follows redirects using fetch and may show Failed to fetch when Google opens on another origin.',
  '/individual/auth/google/callback':
    'Google redirects here with state and code or an error. Use the same browser that started sign-in within 10 minutes. The state is single-use and requires the browser cookie. Invalid state redirects to /login?google=failed. Swagger Execute cannot complete the interactive sign-in flow.',
  '/individual/practice':
    'Use the returned id to preview the paper or start the mock through attempts/mock/{mockExamId}/start.',
  '/individual/practice/ai-mock':
    'Keep the returned jobId and poll GET /individual/practice/ai-mock/{jobId} for completion.',
  '/platform/learning/mock-exams/{id}/questions/regenerate':
    'Poll /platform/learning/questions/generate/{jobId} using the returned job ID. Refresh the draft after completion.',
  '/attempts/mock/{mockExamId}/start':
    'Use data.id as the attempt ID for paper retrieval, answer saving and submission.',
  '/attempts/mock/{mockExamId}/enrol':
    'If already is true the learner is already enrolled. Use the same mock ID to start.',
  '/mock-exams/{id}/results/export':
    'Returns JSON rows in data.items. Build the downloadable file on the client.',
  '/exams/{id}/results/export':
    'Download the response as CSV using the filename in Content-Disposition.',
  '/notifications':
    'Show data.items and use data.unreadCount for the badge. Pagination is in meta.',
  '/platform/learning/accounts/{id}/plan':
    'Send planId from the individual plans list or null to remove the subscription.',
  '/platform/learning/accounts/{id}/ai-quota':
    'Send an available individual plan ID or null to clear the separate AI quota.',
};

const lists = [
  '/saas/plans',
  '/platform/plans',
  '/platform/learning/plans',
  '/platform/learning/mock-exams/plans',
  '/mock-exams/landing',
  '/platform/organisations',
  '/mock-exams',
  '/global-bank/questions',
  '/platform/learning/accounts',
];
const created = [
  '/users/bulk-students',
  '/platform/plans',
  '/platform/organisations',
  '/mock-exams',
  '/individual/practice',
  '/platform/learning/plans',
  '/attempts/mock/{mockExamId}/start',
  '/attempts/mock/{mockExamId}/enrol',
];
export function completeContracts(method, path, summary, publicAccess) {
  const get = method === 'get';
  const upload = path.endsWith('/logo');
  const queued = path.endsWith('/regenerate') || path.endsWith('/ai-mock');
  const status =
    method === 'delete'
      ? 204
      : queued
        ? 202
        : method === 'post' && (created.includes(path) || upload)
          ? 201
          : 200;
  let data = fields[path] ?? record;
  let note = notes[path];
  let query = get && queries[path];
  let requestBody;
  if (get && lists.includes(path)) data = array();
  if (path.endsWith('/print-header'))
    data = object({
      title: string,
      subtitle: string,
      time: string,
      maxMarks: string,
      note: string,
    });
  if (
    path.startsWith('/mock-exams') &&
    data === record &&
    method !== 'delete' &&
    !path.endsWith('/thumbnail')
  )
    data = object({
      id: string,
      title: string,
      status: string,
      questionCount: number,
      sections: array(),
      paperSummary: record,
      readiness: record,
    });
  if (path.includes('/plans') && path.startsWith('/platform/') && !get)
    data = object({ name: string, available: boolean });
  if (queued) data = object({ jobId: string });
  if (upload) {
    data = object({ url: string });
    note = 'Send raw image bytes. Use data.url as logoUrl when saving branding.';
  }
  if (path.endsWith('/thumbnail'))
    note =
      'Send the image as raw binary with Content-Type application/octet-stream. Refresh the paper after saving.';
  if (path.endsWith('/billing')) {
    query = z.object({
      month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional(),
    });
    note =
      'Choose a month in YYYY-MM format. The current month is the default. External settlement has a null amountMinor.';
    data = object({
      month: string,
      price: record,
      exams: number,
      mockExams: number,
      peakSeats: number,
      seats: number,
      amountMinor: { ...number, nullable: true },
    });
  }
  if (path.endsWith('/coverage-preview')) {
    note =
      'Choose one question bank. With generate=false read topics, inventory and exposure. With generate=true review questions before saving the paper.';
    data = {
      anyOf: [
        object({ topics: array(), inventory: array(), exposure: array() }),
        object({ questions: array() }),
      ],
    };
  }
  if (path.endsWith('/audience-students') || path.includes('/random-')) data = array();
  if (path.endsWith('/audience')) data = object({ students: array(), outsideAudience: array() });
  if (path.endsWith('/audience/students'))
    data = object({ studentIds: array(string), banned: boolean });
  if (path.endsWith('/audience/students/{studentId}'))
    data = object({ studentId: string, banned: boolean });
  if (path.includes('/attempts/mock/'))
    requestBody = jsonBody(z.object({ bundleId: objectIdSchema.optional() }), {
      required: false,
      description: 'Include bundleId when entering from a bundle.',
    });
  if (status === 204)
    note = 'On success remove the record from the current list. The response has no body.';
  const meta =
    get &&
    [
      '/notifications',
      '/mock-exams',
      '/global-bank/questions',
      '/platform/learning/accounts',
    ].includes(path);
  const success =
    status === 204
      ? { description: note }
      : path === '/exams/{id}/results/export'
        ? {
            description: note,
            content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
          }
        : successResponse(note ?? summary, data, { meta });
  const errors = {
    ...commonErrors,
    ...notFound,
    400: { $ref: '#/components/responses/BadRequest' },
  };
  if (publicAccess) {
    delete errors[401];
    delete errors[403];
  }
  if (path === '/platform/login' || path.endsWith('/verify')) errors[401] = commonErrors[401];
  return {
    description: note,
    ...(query && { parameters: queryParams(query) }),
    ...(requestBody && { requestBody }),
    responses: { [status]: success, ...errors },
  };
}

export function describeScope(path, operation) {
  const relative = path.replace(/^\/orgs\/\{slug\}|^\/platform\/learning|^\/individual/, '');
  if (operation.tags[0] === 'Organisations') {
    const groups = {
      'mock-exams': 'Mock exams',
      notifications: 'Notifications',
      exams: 'Exams',
      attempts: 'Exam runtime',
      'direct-exams': 'Exam runtime',
      auth: 'Auth',
      admin: 'Admin dashboard',
      users: 'Users',
      'global-bank': 'Question bank',
    };
    operation.tags = [
      groups[relative.split('/')[1]] ??
        (path.startsWith('/platform/')
          ? 'Platform'
          : path.startsWith('/individual/')
            ? 'Individual'
            : 'Organisations'),
    ];
  }
  const scope =
    operation.security?.length === 0
      ? 'Public access.'
      : path.startsWith('/platform/')
        ? 'Use a platform administrator token.'
        : path.startsWith('/individual/')
          ? 'Use an individual learner session.'
          : path.includes('/direct-attempts/')
            ? ''
            : 'Use the organisation session for this slug.';
  if (path.endsWith('/webhook')) return;
  if (!operation.description || path.startsWith('/platform/') || path.startsWith('/individual/')) {
    const guidance =
      notes[path] ??
      notes[relative] ??
      {
        'random-topics':
          'Check eligible question counts before selecting questions. Apply the same filters when generating the selection.',
        'audience-students':
          'Preview the students matched by the chosen groups before publishing. Use their IDs for exclusions.',
        audience:
          'Check students and outsideAudience separately. The banned flag identifies excluded learners.',
        students:
          'Submit student IDs together with banned to revoke or restore paper access for the selection.',
        '{studentId}':
          'Set banned to true to block the selected student or false to restore eligibility.',
        'print-header':
          'Provide the title, allowed time and maximum marks as display text. The note allows up to 1,000 visible characters.',
        '{id}':
          'Use the record ID from the corresponding list. For edits send only the changed fields and refresh the displayed record.',
      }[relative.split('/').at(-1)];
    operation.description = [scope, operation.description || guidance || operation.summary + '.']
      .filter(Boolean)
      .join(' ');
  }
  if (relative === '/attempts/mine')
    (operation.parameters ??= []).push({
      name: 'bundleId',
      in: 'query',
      schema: { type: 'string' },
      description: 'Restrict the list to one test bundle.',
    });
  if (/^\/(mock-)?exams\/\{id\}\/publish$/.test(relative)) {
    operation.requestBody = jsonBody(z.object({ audience: publishAudienceSchema.optional() }), {
      required: false,
      description:
        'Use JSON for audience selection, raw bytes for just a thumbnail or multipart for both.',
    });
    Object.assign(operation.requestBody.content, {
      'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
      'multipart/form-data': {
        schema: object({
          thumbnail: { type: 'string', format: 'binary' },
          audience: { type: 'string', description: 'JSON string containing the audience object.' },
        }),
      },
    });
  }
}
