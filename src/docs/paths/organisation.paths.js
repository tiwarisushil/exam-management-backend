import {
  accountPlanInput,
  individualPlanInput,
  individualProfileSchema,
  individualOtpLoginSchema,
  individualOtpRequestSchema,
  registrationSchema,
} from '#modules/individuals/individual.routes.js';
import { practiceSchema } from '#modules/individuals/individual-practice.service.js';
import {
  organisationMockAudienceSchema,
  platformMockMetadataSchema,
} from '#modules/mock-exams/mock-exam-metadata.js';
import { jsonBody } from '#docs/zod-openapi.js';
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
  updateMockExamSchema,
  setMockExamPaperSchema,
  landingVisibilitySchema,
} from '#modules/mock-exams/mock-exam.validation.js';

const entries = [
  ['get', '/saas/plans', 'List the public organisation plan catalogue', null, true],
  ['get', '/platform/plans', 'List subscription plans'],
  ['post', '/platform/plans', 'Create a subscription plan', planInput],
  ['patch', '/platform/plans/{id}', 'Edit a subscription plan', planInput],
  [
    'patch',
    '/platform/organisations/{slug}',
    'Edit branding, access or subscription',
    organisationUpdate,
  ],
  ['get', '/admin/analytics', 'Read organisation analytics'],
  ['get', '/platform/analytics/dashboard', 'Read platform totals and analytics drill-downs'],
  ['get', '/platform/analytics', 'Read organisation and usage totals'],
  ['post', '/platform/login', 'Sign in as a platform administrator', loginSchema, true],
  ['get', '/platform/organisations', 'List organisations and assigned subscription plans'],
  ['post', '/platform/organisations', 'Create an organisation and its administrator', creation],
  ['post', '/platform/organisations/logo', 'Upload a logo before creating an organisation'],
  [
    'post',
    '/platform/organisations/{slug}/logo',
    'Upload an organisation logo as a platform administrator',
  ],
  ['get', '/platform/organisations/{slug}/billing', 'Read monthly organisation usage'],
  ['get', '/branding', 'Read public login branding', null, true],
  ['patch', '/branding', 'Edit organisation branding and sign-in page settings', organisationBrandingUpdate],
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
  ['patch', '/exams/{id}/applications-open', 'Update student application availability'],
  ['get', '/mock-exams/landing', 'List public mock exams', null, true],
  ['get', '/mock-exams', 'List mock exams'],
  ['post', '/mock-exams', 'Create a mock exam', createMockExamSchema],
  ['get', '/mock-exams/{id}', 'Read a mock exam'],
  ['patch', '/mock-exams/{id}', 'Edit a mock exam', updateMockExamSchema],
  ['delete', '/mock-exams/{id}', 'Remove a mock exam'],
  ['put', '/mock-exams/{id}/paper', 'Set a mock exam paper', setMockExamPaperSchema],
  ['post', '/mock-exams/{id}/publish', 'Publish a mock exam'],
  ['post', '/mock-exams/{id}/unpublish', 'Unpublish a mock exam'],
  ['patch', '/mock-exams/{id}/landing', 'Change public listing', landingVisibilitySchema],
  ['get', '/global-bank/curriculum', 'Read Global bank curriculum filters'],
  ['get', '/global-bank/questions', 'List active Global questions for paper authoring'],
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
  ['post', '/attempts/applications/{examId}', 'Apply to an exam'],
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
      ...(path.endsWith('/logo') && {
        requestBody: {
          required: true,
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
      }),
      responses: { '2XX': { description: 'Successful response' } },
    };
  }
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
      429: { description: 'Rate limit exceeded' },
      503: { description: 'Email verification is unavailable' },
    };
  }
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
  for (const [path, operations] of Object.entries(merged)) {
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
      (authoring && path !== '/mock-exams/landing')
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
