import { addReports } from './reports.paths.js';
import { addBundles } from './bundles.paths.js';
import { completeContracts, describeScope } from './contracts.js';
import { z } from 'zod';
import { blueprintSchema } from '#modules/exams/exam.validation.js';
import { printHeaderSchema } from '#modules/exams/print-header.js';
import {
  accountPlanInput,
  individualPlanInput,
  individualProfileSchema,
  individualOtpLoginSchema,
  individualOtpRequestSchema,
  registrationSchema,
} from '#modules/individuals/individual.routes.js';
import {
  aiPracticeSchema,
  practiceSchema,
} from '#modules/individuals/individual-practice.service.js';
import {
  organisationMockAudienceSchema,
  platformMockMetadataSchema,
} from '#modules/mock-exams/mock-exam-metadata.js';
import { jsonBody, queryParams } from '#docs/zod-openapi.js';
import { commonErrors, listResponse, successResponse } from '#docs/components/responses.js';
import { paginationQuerySchema } from '#utils/pagination.js';
import {
  randomPaperQuestionsSchema,
  randomPaperTopicCountsSchema,
} from '#modules/exams/exam.validation.js';
import {
  organisationBrandingUpdate,
  creation,
  planInput,
  organisationUpdate,
} from '#modules/organisations/validation.js';
import {
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from '#modules/auth/auth.validation.js';
import {
  createMockExamSchema,
  mockResultsExportQuerySchema,
  mockResultsQuerySchema,
  generateMockExamSchema,
  regenerateMockQuestionSchema,
  updateMockExamSchema,
  setMockExamPaperSchema,
  landingVisibilitySchema,
} from '#modules/mock-exams/mock-exam.validation.js';

import { registrationSchema as directRegistration } from '#modules/attempts/direct-exam.routes.js';
import { bulkCreateStudentsSchema } from '#modules/users/user.validation.js';
import { audienceGroupsSchema } from '#modules/exams/paper-audience.js';
import {
  audienceBanSchema,
  audienceBulkBanSchema,
} from '#modules/exams/published-audience.service.js';

const entries = [
  ['delete', '/platform/organisations/{slug}', 'Move an organisation to the recycle bin'],
  ['delete', '/platform/learning/accounts/{id}', 'Delete an individual learner account'],
  [
    'patch',
    '/platform/learning/accounts/{id}/ai-quota',
    'Assign or clear the AI allowance independently of the subscription',
    accountPlanInput,
  ],
  [
    'patch',
    '/platform/learning/accounts/{id}/status',
    'Enable a learner or disable access and revoke all sessions',
    z.strictObject({ status: z.enum(['active', 'disabled']) }),
  ],
  [
    'patch',
    '/mock-exams/{id}/print-header',
    'Save the header shown on printed mock papers',
    printHeaderSchema,
  ],
  ['post', '/users/bulk-students', 'Create multiple student accounts', bulkCreateStudentsSchema],
  ['get', '/admin/analytics/score-range', 'List results in a score range'],
  ['get', '/individual/analytics', 'Read individual learning analytics'],
  ['get', '/attempts/analytics/mine', 'Read personal attempt analytics'],
  [
    'post',
    '/direct-exams/{token}/verify',
    'Verify a direct exam candidate',
    directRegistration,
    true,
  ],
  ...['exams', 'mock-exams'].flatMap((resource) => [
    [
      'post',
      '/' + resource + '/{id}/paper/coverage-preview',
      'Preview topic inventory or draw questions for a draft paper',
      blueprintSchema,
    ],
    [
      'post',
      `/${resource}/audience-students`,
      'Preview students in selected groups',
      audienceGroupsSchema,
    ],
    ['get', `/${resource}/{id}/audience`, 'Read the published paper audience'],
    [
      'patch',
      `/${resource}/{id}/audience/students`,
      'Ban or reinstate multiple students',
      audienceBulkBanSchema,
    ],
    [
      'patch',
      `/${resource}/{id}/audience/students/{studentId}`,
      'Ban or reinstate one student',
      audienceBanSchema,
    ],
    ['put', `/${resource}/{id}/thumbnail`, 'Replace the paper thumbnail'],
  ]),
  ['get', '/saas/plans', 'List the public organisation plan catalogue', null, true],
  ['get', '/platform/plans', 'List subscription plans'],
  ['post', '/platform/plans', 'Create a subscription plan', planInput],
  ['patch', '/platform/plans/{id}', 'Edit a subscription plan', planInput],
  [
    'patch',
    '/platform/organisations/{slug}',
    'Edit branding, access, usage limits or the externally handled amount',
    organisationUpdate,
  ],
  ['get', '/admin/analytics', 'Read organisation analytics'],
  ['get', '/platform/analytics/dashboard', 'Read platform totals and analytics drill-downs'],
  ['get', '/platform/analytics', 'Read organisation and usage totals'],
  ['post', '/platform/login', 'Sign in as a platform administrator', loginSchema, true],
  [
    'get',
    '/platform/organisations',
    'List organisations with their recorded amounts, limits and monthly AI question quotas',
  ],
  ['post', '/platform/organisations', 'Create an organisation and its administrator', creation],
  ['post', '/platform/organisations/logo', 'Upload a logo before creating an organisation'],
  [
    'post',
    '/platform/organisations/{slug}/logo',
    'Upload an organisation logo as a platform administrator',
  ],
  ['get', '/platform/organisations/{slug}/billing', 'Read monthly organisation usage'],
  [
    'get',
    '/platform/organisations/{slug}/generation-quota',
    'Read the monthly AI question allowance and usage',
  ],
  [
    'get',
    '/platform/organisations/{slug}/generation-usage',
    'List completed AI question generation by timestamp, question count and source',
  ],
  ['get', '/branding', 'Read public login branding', null, true],
  [
    'patch',
    '/branding',
    'Edit organisation branding and sign-in page settings',
    organisationBrandingUpdate,
  ],
  ['post', '/branding/logo', 'Upload a logo as an organisation administrator'],
  ['get', '/billing', 'Read organisation billing'],
  ['post', '/auth/forgot-password', 'Request a password reset', forgotPasswordSchema, true],
  ['post', '/auth/reset-password', 'Reset a password', resetPasswordSchema, true],
  ['get', '/notifications', 'List notifications'],
  ['get', '/notifications/unread-count', 'Count unread notifications'],
  ['post', '/notifications/read-all', 'Mark all notifications as read'],
  ['post', '/notifications/{id}/read', 'Mark one notification as read'],
  ['get', '/users/{id}/attempt-history', 'Read student attempt history'],
  ['get', '/exams/{id}/results/export', 'Export exam results'],
  ['get', '/exams/{id}/item-analysis', 'Read exam question statistics'],
  ['get', '/exams/{id}/participation', 'Read exam participation'],
  ['get', '/mock-exams/landing', 'List public mock exams', null, true],
  ['get', '/mock-exams', 'List mock exams'],
  ['post', '/mock-exams', 'Create a mock exam', createMockExamSchema],
  ['get', '/mock-exams/{id}', 'Read a mock exam'],
  [
    'get',
    '/mock-exams/{id}/results',
    'View student scores and batch performance for a teacher’s own mock',
  ],
  [
    'get',
    '/mock-exams/{id}/results/export',
    'Get all graded students in one assigned batch for a teacher’s own mock exam download',
  ],
  [
    'get',
    '/mock-exams/{id}/results/{studentId}',
    'View a student’s graded attempts on a teacher’s own mock',
  ],
  ['patch', '/mock-exams/{id}', 'Edit a mock exam', updateMockExamSchema],
  ['delete', '/mock-exams/{id}', 'Remove a mock exam'],
  ['put', '/mock-exams/{id}/paper', 'Set a mock exam paper', setMockExamPaperSchema],
  [
    'post',
    '/mock-exams/{id}/paper/random-topics',
    'Count eligible mock paper questions by topic',
    randomPaperTopicCountsSchema,
  ],
  [
    'post',
    '/mock-exams/{id}/paper/random-questions',
    'Bulk select questions by topic for a mock exam draft',
    randomPaperQuestionsSchema,
  ],
  ['post', '/mock-exams/{id}/publish', 'Publish a mock exam'],
  ['post', '/mock-exams/{id}/unpublish', 'Unpublish a mock exam'],
  ['patch', '/mock-exams/{id}/landing', 'Change public listing', landingVisibilitySchema],
  ['get', '/global-bank/curriculum', 'Read Global bank curriculum filters'],
  ['get', '/global-bank/questions', 'List active Global questions in an organisation'],
  [
    'get',
    '/global-bank/library/questions/{id}',
    'Preview an active Global question in the organisation library',
  ],
  ['get', '/global-bank/questions/{id}', 'Read one Global question with answer key'],
  [
    'patch',
    '/mock-exams/{id}/metadata',
    'Update organisation mock batches and classes',
    organisationMockAudienceSchema,
  ],
  [
    'post',
    '/individual/auth/register',
    'Request a verification code for Individual registration',
    registrationSchema,
    true,
  ],
  [
    'post',
    '/individual/auth/otp/request',
    'Request an Individual sign-in code',
    individualOtpRequestSchema,
    true,
  ],
  [
    'post',
    '/individual/auth/login',
    'Verify a sign-in or registration code',
    individualOtpLoginSchema,
    true,
  ],
  ['get', '/individual/auth/google/start', 'Start Google sign-in', null, true],
  ['get', '/individual/auth/google/callback', 'Complete Google sign-in', null, true],
  ['get', '/individual/branding', 'Read Individual workspace branding', null, true],
  ['get', '/individual/curriculum', 'List active Individual academic options', null, true],
  [
    'patch',
    '/individual/academic-profile',
    'Update Individual academic selections',
    individualProfileSchema,
  ],
  ['get', '/individual/practice/topics', 'List practice topics'],
  ['get', '/individual/practice/ai-mock/status', 'Read Individual AI mock availability'],
  [
    'post',
    '/individual/practice/ai-mock',
    'Generate an Individual AI mock and save its questions in the Global Question Bank',
    aiPracticeSchema,
  ],
  ['get', '/individual/practice/ai-mock/{jobId}', 'Read Individual AI mock generation progress'],
  ['post', '/individual/practice', 'Generate a private practice mock', practiceSchema],
  ['get', '/individual/practice/{id}/paper', 'Preview an owned practice paper'],
  ['get', '/individual/attempts/catalog', 'List eligible and plan-locked mocks'],
  ['get', '/platform/learning/accounts', 'List Individual accounts'],
  [
    'patch',
    '/platform/learning/accounts/{id}/plan',
    'Assign or remove an Individual plan',
    accountPlanInput,
  ],
  ['get', '/platform/learning/curriculum', 'List platform curriculum'],
  [
    'post',
    '/platform/learning/mock-exams/{id}/questions/regenerate',
    'Generate and save a replacement for one question on a draft mock exam as Super Admin',
    regenerateMockQuestionSchema,
  ],
  ['get', '/platform/learning/workspace-user', 'Read the current platform administrator profile'],
  ['get', '/platform/learning/plans', 'List Individual plans'],
  ['post', '/platform/learning/plans', 'Create an Individual plan', individualPlanInput],
  [
    'patch',
    '/platform/learning/plans/{id}',
    'Edit an Individual plan',
    individualPlanInput.partial(),
  ],
  [
    'get',
    '/platform/learning/mock-exams/plans',
    'List Individual plans that can tag a platform mock',
  ],
  [
    'patch',
    '/platform/learning/mock-exams/{id}/metadata',
    'Update eligibility, plans and listed price',
    platformMockMetadataSchema,
  ],
  ['get', '/attempts/catalog', 'Read the exam catalogue'],
  ['get', '/attempts/results/mine', 'Read personal results'],
  ['post', '/attempts/mock/{mockExamId}/enrol', 'Enrol in a mock exam'],
  ['post', '/attempts/mock/{mockExamId}/start', 'Start a mock attempt'],
];

export function scopedPaths(existing) {
  const merged = structuredClone(existing);
  for (const [method, path, summary, schema, publicAccess] of entries) {
    const operations = (merged[path] ??= {});
    operations[method] = {
      summary,
      tags: ['Organisations'],
      ...(publicAccess && { security: [] }),
      ...(schema && { requestBody: jsonBody(schema) }),
      ...((path.endsWith('/logo') || path.endsWith('/thumbnail')) && {
        requestBody: {
          required: true,
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
      }),
      ...completeContracts(method, path, summary, publicAccess),
    };
  }
  merged['/mock-exams/{id}/results'].get.parameters = queryParams(mockResultsQuerySchema);
  merged['/mock-exams/{id}/results/export'].get.parameters = queryParams(
    mockResultsExportQuerySchema,
  );
  merged['/mock-exams/{id}/results/{studentId}'].get.parameters =
    queryParams(paginationQuerySchema);
  const usageHistory = merged['/platform/organisations/{slug}/generation-usage'].get;
  usageHistory.parameters = queryParams(paginationQuerySchema);
  usageHistory.responses = {
    200: listResponse('Completed AI generation records, newest first.', {
      type: 'object',
      required: ['id', 'generatedAt', 'questionCount', 'source'],
      properties: {
        id: { type: 'string' },
        generatedAt: { type: 'string', format: 'date-time', nullable: true },
        questionCount: { type: 'integer', minimum: 1 },
        source: { type: 'string', enum: ['question_bank', 'mock_exam', 'unknown'] },
      },
    }),
    ...commonErrors,
  };
  merged['/platform/learning/mock-exams/generate'] = {
    post: {
      summary: 'Generate a draft mock exam and save its questions to the Global Question Bank',
      description:
        'Super Admin only. Supply subjectTopics to generate the complete paper from the exam’s subject targets and selected active topics, with diagrams where needed. When quotaOrganisationId is supplied, each planned question counts against that organisation’s monthly AI quota. Use the returned jobId with the Global question generation status endpoint.',
      tags: ['Organisations'],
      requestBody: jsonBody(generateMockExamSchema),
      responses: {
        202: successResponse('Generation request accepted.', {
          type: 'object',
          required: ['jobId'],
          properties: { jobId: { type: 'string', format: 'uuid' } },
        }),
        ...commonErrors,
        409: { $ref: '#/components/responses/Conflict' },
      },
    },
  };
  for (const path of ['/individual/auth/otp/request', '/individual/auth/register']) {
    merged[path].post.responses = {
      202: {
        description: 'Verification challenge accepted',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['success', 'data'],
              properties: {
                success: { type: 'boolean', enum: [true] },
                data: {
                  type: 'object',
                  required: ['challengeId', 'expiresInSeconds', 'resendAfterSeconds'],
                  properties: {
                    challengeId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                    expiresInSeconds: { type: 'integer', example: 600 },
                    resendAfterSeconds: { type: 'integer', example: 60 },
                  },
                },
              },
            },
          },
        },
      },
      422: commonErrors[422],
      429: { description: 'Rate limit exceeded' },
      503: { description: 'Email verification is unavailable' },
    };
  }
  const register = merged['/individual/auth/register'].post;
  const update = merged['/individual/academic-profile'].patch;
  register.requestBody.description =
    'Only `fullName` and `email` are required. Omit `academicProfile` or send `{}` if no class or board is selected.\n\n' +
    'Call **GET /individual/curriculum** first. Replace the sample IDs with active selections.\n\n' +
    '- `academicProfile.classId` comes from `data.classes[]._id`.\n' +
    '- `academicProfile.boardId` comes from `data.boards[]._id`.\n\n' +
    'Each field is optional and accepts null. Send IDs instead of display names or codes.';
  update.requestBody.description =
    'Send the fields directly without an academicProfile wrapper. Omit a field to keep it or send null to clear it. Replace sample IDs with active values from GET /individual/curriculum.';
  register.responses[400] = {
    description: 'Class or board is inactive or unknown. Reload GET /individual/curriculum.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
  };
  merged['/individual/auth/login'].post.responses = {
    200: structuredClone(existing['/auth/login'].post.responses[200]),
    401: { $ref: '#/components/responses/Unauthorized' },
    409: { $ref: '#/components/responses/Conflict' },
    422: { $ref: '#/components/responses/ValidationError' },
    429: { $ref: '#/components/responses/RateLimited' },
  };
  merged['/individual/auth/google/start'].get.parameters = [
    { in: 'query', name: 'from', schema: { type: 'string' }, example: '/exam/catalog' },
  ];
  const redirectHeaders = { Location: { schema: { type: 'string', format: 'uri' } } };
  merged['/individual/auth/google/start'].get.responses = {
    302: { description: 'Redirect to Google', headers: redirectHeaders },
    303: {
      description: 'Redirect back to Individual sign-in when Google is unavailable',
      headers: redirectHeaders,
    },
  };
  merged['/individual/auth/google/callback'].get.parameters = ['state', 'code', 'error'].map(
    (name) => ({ in: 'query', name, schema: { type: 'string' } }),
  );
  merged['/individual/auth/google/callback'].get.responses = {
    303: {
      description: 'Redirect to the Individual workspace or back to sign-in',
      headers: redirectHeaders,
    },
  };
  addReports(merged);
  addBundles(merged);
  for (const [path, operations] of Object.entries(merged)) {
    if (path.startsWith('/attempts/{')) {
      const direct = structuredClone(operations);
      for (const operation of Object.values(direct)) {
        operation.summary = 'Direct exam: ' + operation.summary;
        operation.description =
          'Use the direct exam bearer token issued after candidate verification. ' +
          (operation.description ?? '');
      }
      merged[path.replace('/attempts/', '/direct-attempts/')] = direct;
    }
    const individualAuth = /^\/auth\/(refresh|me|sessions|logout|logout-all)$/.test(path);
    if (individualAuth || /^\/(profile|attempts|notifications)(\/|$)/.test(path)) {
      const individualPath = '/individual' + path;
      merged[individualPath] ??= structuredClone(operations);
    }
    const authoring =
      /^\/(questions|subjects|classes|boards|topics|media|settings|recycle-bin|mock-exams)(\/|$)/.test(
        path,
      );
    const curriculumMetrics = /^\/admin\/(subjects|classes|boards)$/.test(path);
    if (
      path === '/profile/classes' ||
      path === '/profile/subjects' ||
      curriculumMetrics ||
      (authoring &&
        !path.startsWith('/mock-exams/{id}/results') &&
        !['/mock-exams/landing', '/mock-exams/audience-students'].includes(path))
    ) {
      const platformPath = '/platform/learning' + path;
      merged[platformPath] ??= structuredClone(operations);
    }
  }
  const result = {};
  for (const [relative, methods] of Object.entries(merged)) {
    const path = /^\/(health|platform|saas|individual)\//.test(relative)
      ? relative
      : '/orgs/{slug}' + relative;
    for (const operation of Object.values(methods)) {
      describeScope(path, operation);
      for (const [, name] of path.matchAll(/\{(\w+)\}/g)) {
        const params = (operation.parameters ??= []);
        if (!params.some((p) => p.in === 'path' && p.name === name))
          params.push({ in: 'path', name, required: true, schema: { type: 'string' } });
      }
    }
    result[path] = methods;
  }
  return result;
}
