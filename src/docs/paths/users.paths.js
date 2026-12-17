import {
  arrayResponse,
  commonErrors,
  listResponse,
  notFound,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { jsonBody, pathParams, queryParams } from '#docs/zod-openapi.js';
import {
  createUserSchema,
  idParamSchema,
  listUsersQuerySchema,
  updateUserSchema,
} from '#modules/users/user.validation.js';

const TAG = 'Users';
const idParameters = pathParams(idParamSchema, { id: 'User id.' });

export const userPaths = {
  '/users': {
    get: {
      tags: [TAG],
      summary: 'List users',
      description:
        'Requires `user:manage`. `search` matches full name or email, case-insensitively.',
      parameters: queryParams(listUsersQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by; prefix with `-` for descending, e.g. `-createdAt`.',
        role: 'Filter by role.',
        status: 'Filter by account status.',
        batch: 'Filter students by batch.',
        excludeBatch: 'Omit users already in this batch.',
        unassignedBatch: 'Show students who have no batch, including students with only a class.',
        classId: 'Filter by class membership independently of batch.',
        subjectId: 'Filter teachers assigned to this subject.',
        search: 'Free-text match on full name or email.',
      }),
      responses: {
        200: listResponse('Paginated users.', ref('User')),
        ...commonErrors,
      },
    },

    post: {
      tags: [TAG],
      summary: 'Create a user',
      description:
        'Same rules as `POST /auth/register`. Teacher subjects must exist and be active. Only teachers can have a phone, designation, qualifications, experienceYears and photo. A student can have classes and an optional batch.',
      requestBody: jsonBody(createUserSchema, {
        example: {
          fullName: 'Ravi Kumar',
          email: 'ravi.kumar@exam.local',
          password: 'Stud3ntPass1',
          role: 'student',
          batch: 'BATCH-A',
        },
      }),
      responses: {
        201: successResponse('User created.', ref('User')),
        400: { $ref: '#/components/responses/BadRequest' },
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
      },
    },
  },

  '/users/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get a user',
      parameters: idParameters,
      responses: {
        200: successResponse('The user.', ref('User')),
        ...commonErrors,
        ...notFound,
      },
    },

    patch: {
      tags: [TAG],
      summary: 'Update a user',
      description: [
        'Any change to credentials, role, subject scope or status revokes every refresh',
        'session for that user. Admins cannot demote or disable their own account',
        '(`SELF_LOCKOUT`).',
        'Send null to clear an optional teacher detail. Omitted fields stay unchanged.',
      ].join(' '),
      parameters: idParameters,
      requestBody: jsonBody(updateUserSchema, { example: { status: 'disabled' } }),
      responses: {
        200: successResponse('Updated user.', ref('User')),
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
        ...notFound,
      },
    },

    delete: {
      tags: [TAG],
      summary: 'Permanently delete a user',
      description: [
        'Requires `user:manage`. Signs the user out and transfers staff work to you.',
        'Students with attempts or results cannot be deleted (`STUDENT_HAS_ATTEMPTS`).',
        'You cannot delete your own account (`SELF_LOCKOUT`). To block login but keep the',
        'account visible, disable it with `PATCH` and `status: "disabled"`.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Account permanently deleted.' },
        409: { $ref: '#/components/responses/Conflict' },
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/users/{id}/sessions': {
    get: {
      tags: [TAG],
      summary: 'List a user active sessions',
      description: 'Exam-day incident tooling: see where an account is currently logged in.',
      parameters: idParameters,
      responses: {
        200: arrayResponse('Active sessions.', ref('Session')),
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/users/{id}/revoke-sessions': {
    post: {
      tags: [TAG],
      summary: 'Force-logout a user',
      description:
        'Drops every refresh session for the account. The current access token still works until it expires (15 minutes by default).',
      parameters: idParameters,
      responses: {
        200: successResponse('Sessions revoked.', ref('RevokeResult')),
        ...commonErrors,
        ...notFound,
      },
    },
  },
};
