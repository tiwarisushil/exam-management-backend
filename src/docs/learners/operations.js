import { config } from '#config/index.js';
import { responses as errors } from '../components/responses.js';
import { accountResponses } from './accounts.js';
import { catalogResponses } from './catalog.js';
import { attemptResponses } from './attempts.js';
import { reportResponses } from './reports.js';
import { documentInput } from './requests.js';
import { sample, field, number, object, job, ids } from './fields.js';

const pagination = object('Current page of notifications.', {
  page: number('Page returned, starting at 1.', 1),
  limit: number('Maximum entries per page.', 20),
  total: number('All matching notifications.', 1),
  totalPages: number('Number of available pages.', 1),
});
const failureCodes = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};
const exampleFor = (summary, data) => ({ summary, value: { success: true, data } });
const guidance = {
  '/attempts/{id}/paper':
    'Render questions in the returned order. Use savedAnswers to restore selections and timeSpentSeconds. Base the countdown on serverEndAt. Answer keys appear only in published results.',
  '/attempts/{id}/integrity-warnings':
    'Report a fullscreen exit or tab switch as it happens. Display warningCount against warningLimit. If submitted is true, stop editing and poll status.',
  '/attempts/mock/{mockExamId}/start':
    'Enrol first. Starting resumes an open attempt or creates a new attempt after completion. Use data.id for the paper, autosave and submission.',
  '/practice':
    'Use data.id as mockExamId to start. The paper preview is available only after the first submission.',
  '/practice/{id}/paper':
    'Use the private mock ID after submitting the first attempt. A 409 PRACTICE_NOT_ATTEMPTED means the preview is still locked.',
  '/bundles/{id}':
    'Use tests[].mockId for enrolment. To resume, call mock start with bundleId. tests[].attemptId identifies the latest finished attempt for result lookup.',
  '/practice/ai-mock/{jobId}':
    'Poll while queued or generating. Show progress.questionsWritten against progress.questionTotal. Stop on failed and show message, or use mockExamId on completion.',
  '/attempts/{id}/answers':
    'Send changed answers in batches of at most 100. Use option keys from the paper, not the visible option order. Timing is cumulative. Restore savedAnswers when resuming.',
  '/attempts/{id}/status':
    'Stop editing at serverEndAt or when status leaves in_progress. Grading and publication are separate. Open the result when isPublished is true.',
  '/attempts/{id}/submit':
    'Flush outstanding changes first. Poll status after submission. Repeating a submitted attempt returns its current grading state.',
  '/attempts/{id}/result':
    'Use the attempt ID after publication. Render each item with the submitted answer, answer key and awarded marks.',
  '/attempts/mine':
    'Read items[].id as the exam or mock ID. Use attempt.attemptId to resume an existing attempt.',
  '/auth/refresh':
    'Send an empty JSON object with credentials so the browser includes the session cookie. Replace the access token after success. Serialize concurrent refreshes because reuse of an old token revokes sessions.',
};
function examples(route, media) {
  const data = media.example.data;
  if (route === '/auth/forgot-password') media.example.data = { message: data.message };
  if (route === '/practice/ai-mock/{jobId}') {
    const { progress, stage, message, questionIds, mockExamId } = data;
    media.examples = {
      queued: exampleFor('Waiting for a worker', {
        jobId: job,
        status: 'queued',
        progress: { questionTotal: 10, questionsWritten: 0 },
      }),
      generating: exampleFor('In progress', { jobId: job, status: 'generating', stage, progress }),
      completed: exampleFor('Ready to start', {
        jobId: job,
        status: 'completed',
        questionIds,
        mockExamId,
        diagramCount: 0,
      }),
      failed: exampleFor('Generation failed', { jobId: job, status: 'failed', message }),
    };
    delete media.example;
  }
  if (route === '/bundles/{id}/checkout') {
    media.examples = {
      order: exampleFor('Razorpay order', data),
      preview: exampleFor('Simulated preview', { status: 'paid', simulated: true }),
    };
    delete media.example;
  }
  if (route === '/insights/me') {
    data.weaknesses = [];
    data.missed = [];
  }
  if (route === '/practice/topics') data.topics[0].parentId = null;
  if (route === '/attempts/{id}/result') delete data.student.status;
  if (route === '/attempts/{id}/paper' || route === '/attempts/mine') {
    const item = data.items?.[0] ?? data;
    if (item.kind === 'mock_exam' || item.sourceType === 'mock_exam') {
      delete item.scheduleStart;
      delete item.scheduleEnd;
      if (item.settings) delete item.settings.graceSeconds;
    }
  }
  if (route === '/attempts/{id}/status') {
    delete data.trialBundleId;
    const { score, maxScore, isPublished, ...pending } = data;
    media.examples = {
      published: exampleFor('Published score', { ...pending, score, maxScore, isPublished }),
      submitted: exampleFor('Waiting for grading', {
        ...pending,
        status: 'submitted',
        gradedAt: null,
      }),
      active: exampleFor('Attempt still open', {
        ...pending,
        status: 'in_progress',
        submittedAt: null,
        gradedAt: null,
      }),
    };
    delete media.example;
  }
  if (route === '/notifications') data.items[0].readAt = null;
  if (route === '/attempts/catalog' && data.mocks[0].trial) data.mocks[0].price = null;
}
const failures = {
  '/attempts/{id}/result': {
    403: ['RESULT_UNPUBLISHED', 'Results have not been published yet'],
    404: ['RESULT_PENDING', 'Result not ready yet'],
  },
  '/attempts/mock/{mockExamId}/start': {
    403: ['NOT_ENROLLED', 'Enrol in this mock exam before starting'],
  },
  '/attempts/{id}/answers': {
    400: ['UNKNOWN_QUESTION', 'One or more answers are not on this paper'],
    409: ['ATTEMPT_NOT_IN_PROGRESS', 'This attempt has already been submitted'],
  },
  '/practice/{id}/paper': {
    409: ['PRACTICE_NOT_ATTEMPTED', 'Submit your first attempt before viewing this paper'],
  },
  '/practice/ai-mock': {
    400: ['AI_MOCK_QUESTION_LIMIT', 'AI mock papers can contain up to 50 questions'],
  },
  '/auth/refresh': { 401: ['REFRESH_TOKEN_MISSING', 'Refresh token missing'] },
  '/auth/reset-password': {
    400: ['PASSWORD_REUSED', 'New password must differ from the current one'],
  },
};
function documentErrors(operation, route) {
  const known = failures[route] ?? {};
  for (const [code, [, message]] of Object.entries(known))
    operation.responses[code] = { description: message };
  for (const [code, response] of Object.entries(operation.responses)) {
    if (!failureCodes[code]) continue;
    const description = response.$ref
      ? errors[response.$ref.split('/').at(-1)].description
      : response.description;
    const messages = {
      400: 'Request rejected',
      401: 'Authentication required',
      403: 'Access denied',
      404: 'Resource not found',
      409: 'Resource state has changed',
      413: 'Payload too large',
      422: 'Request validation failed',
      429: 'Too many requests',
      503: 'Service unavailable',
    };
    const error = {
      code: known[code]?.[0] ?? failureCodes[code],
      message: known[code]?.[1] ?? messages[code],
    };
    if (code === '401' && operation.security === undefined && !known[code]) {
      error.code = 'TOKEN_MISSING';
      error.message = 'Missing bearer token';
    }
    if (code === '401' && route === '/auth/login') {
      const otp = operation.requestBody.content['application/json'].schema.properties.challengeId;
      error.code = otp ? 'OTP_INVALID' : 'INVALID_CREDENTIALS';
      error.message = otp ? 'This code is incorrect or has expired.' : 'Invalid email or password';
      if (!otp) error.details = { attemptsRemaining: Math.max(config.auth.maxFailedLogins - 1, 0) };
    }
    if (error.code === 'UNKNOWN_QUESTION') {
      error.details = { questionIds: [ids.question] };
    }
    if (code === '422') {
      const body = operation.requestBody?.content['application/json'].schema;
      const first = body?.required?.[0] ?? Object.keys(body?.properties ?? {})[0];
      const param =
        operation.parameters?.find((p) => p.in === 'query') ?? operation.parameters?.[0];
      if (first || param)
        error.details = [
          {
            field: first
              ? 'body.' + first
              : (param.in === 'path' ? 'params.' : 'query.') + param.name,
            message: 'Invalid value',
            code: 'invalid_type',
          },
        ];
    }
    if (code === '422' && route === '/auth/change-password') {
      error.details = [
        {
          field: 'body.newPassword',
          message: 'New password must differ from the current one',
          code: 'custom',
        },
      ];
    }
    if (code === '422' && route === '/auth/refresh') {
      error.details = [
        {
          field: 'body',
          message: 'Invalid input: expected object, received undefined',
          code: 'invalid_type',
        },
      ];
    }
    operation.responses[code] = {
      description: code === '401' && route === '/auth/login' ? error.message : description,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorEnvelope' },
          example: { success: false, error, requestId: job },
        },
      },
    };
  }
}
export function documentLearnerOperations(paths, prefix, entries) {
  const individual = prefix === '/individual';
  const responses = {
    ...accountResponses(individual),
    ...catalogResponses,
    ...attemptResponses(individual),
    ...reportResponses,
  };
  const direct = attemptResponses(false, true);
  for (const entry of entries) {
    const [method, route] = entry.split(' ');
    const op = paths[prefix + route][method];
    const normal = route.replace('/direct-attempts/', '/attempts/');
    const isDirect = normal !== route;
    if (route === '/profile' && method === 'patch')
      op.description =
        'Send only fullName to change your display name. Other keys fail validation.' +
        (individual
          ? ' Use PATCH /individual/academic-profile for class and board selections.'
          : '');
    if (guidance[normal])
      op.description =
        (isDirect ? 'Use the candidate token from verification. ' : '') + guidance[normal];
    if (!individual && route.startsWith('/attempts/mock/')) delete op.requestBody;
    if (!individual && route === '/attempts/mine')
      op.parameters = op.parameters.filter((p) => p.name !== 'bundleId');
    documentInput(op, route, individual);
    if (route === '/auth/refresh')
      op.responses[422] = {
        description: 'A JSON body is required, even for cookie-based refresh.',
      };
    if (route === '/practice/{id}/paper' || route === '/practice')
      op.responses[409] = {
        description:
          route === '/practice'
            ? 'This requestId was used with different options.'
            : 'Submit the first attempt before previewing this paper.',
      };
    if (route === '/practice/ai-mock')
      op.responses[413] = { description: 'Study material exceeds the upload size limit.' };
    documentErrors(op, normal);
    for (const [code, response] of Object.entries(op.responses)) {
      if (response.headers?.Location) {
        response.headers.Location.description =
          code === '302'
            ? 'Google consent page. Continue in the same browser.'
            : 'Frontend destination after sign-in or login page with a google error parameter.';
        response.headers.Location.example =
          code === '302'
            ? 'https://accounts.google.com/o/oauth2/v2/auth?client_id=example'
            : route.endsWith('/start')
              ? 'https://example.com/login?google=unavailable'
              : 'https://example.com/individual/exam/catalog';
      }
      if (!code.startsWith('2')) continue;
      if (
        [
          '/auth/login',
          '/auth/refresh',
          '/auth/logout',
          '/auth/logout-all',
          '/auth/change-password',
        ].includes(route)
      ) {
        const clear =
          code === '204' || route.endsWith('logout-all') || route.endsWith('change-password');
        const cookiePath =
          config.server.apiPrefix + prefix.replace('{slug}', 'test-school') + '/auth';
        response.headers = {
          'Set-Cookie': {
            description: clear
              ? 'Clear the refresh cookie on this auth path.'
              : 'Browser-managed refresh session. Include credentials on subsequent auth calls.',
            schema: { type: 'string' },
            example:
              config.auth.refreshCookieName +
              '=' +
              (clear ? '; Max-Age=0' : 'example-session') +
              '; Path=' +
              cookiePath +
              '; HttpOnly; SameSite=Strict',
          },
        };
      }
      if (code === '204') {
        response.description = 'Session revoked. Clear local access state and skip JSON parsing.';
        continue;
      }
      const data = (isDirect ? direct : responses)[normal];
      if (!data) throw new Error('No response schema for ' + entry);
      const schema = {
        ...object('Successful JSON response.', {
          success: field('True for successful responses.', true),
          data,
          ...(route === '/notifications' && { meta: pagination }),
        }),
        required: ['success', 'data'],
      };
      const media = { schema, example: sample(schema) };
      examples(normal, media);
      response.content = { 'application/json': media };
      response.description = data.description;
    }
  }
}
