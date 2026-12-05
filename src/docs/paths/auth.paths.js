import { arrayResponse, commonErrors, ref, successResponse } from '#docs/components/responses.js';
import { jsonBody } from '#docs/zod-openapi.js';
import {
  changePasswordSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
} from '#modules/auth/auth.validation.js';

const TAG = 'Auth';

export const authPaths = {
  '/auth/login': {
    post: {
      tags: [TAG],
      summary: 'Log in',
      description: [
        'Returns an access token in the body and sets the refresh session as an httpOnly',
        'cookie scoped to the auth path. Unknown email and wrong password produce the same',
        '`INVALID_CREDENTIALS` error, so accounts cannot be enumerated. Repeated failures',
        'lock the account temporarily and answer `429 ACCOUNT_LOCKED`.',
        '',
        'Students should log in 30-60 minutes before the exam start so the login herd does',
        'not hit bcrypt at T0.',
      ].join('\n'),
      security: [],
      requestBody: jsonBody(loginSchema, {
        example: { email: 'admin@exam.local', password: 'ChangeMe_Admin_2026' },
      }),
      responses: {
        200: {
          ...successResponse('Authenticated.', ref('LoginResult')),
          headers: {
            'Set-Cookie': {
              description: 'httpOnly refresh cookie, path-scoped to `/auth`.',
              schema: { type: 'string' },
            },
          },
        },
        401: { $ref: '#/components/responses/Unauthorized' },
        403: { $ref: '#/components/responses/Forbidden' },
        422: { $ref: '#/components/responses/ValidationError' },
        429: { $ref: '#/components/responses/RateLimited' },
      },
    },
  },

  '/auth/refresh': {
    post: {
      tags: [TAG],
      summary: 'Rotate the access token',
      description: [
        'Consumes the refresh session and issues a new pair. The cookie is used when',
        'present; the body field is a fallback for clients that cannot send cookies.',
        '',
        'Replaying an already-rotated token is treated as a leak: every session for that',
        'user is revoked and the call fails with `SESSION_REVOKED`.',
      ].join('\n'),
      security: [{ refreshCookie: [] }],
      requestBody: jsonBody(refreshSchema, { required: false }),
      responses: {
        200: successResponse(
          'New access token issued and refresh session rotated.',
          ref('LoginResult'),
        ),
        401: { $ref: '#/components/responses/Unauthorized' },
        422: { $ref: '#/components/responses/ValidationError' },
        429: { $ref: '#/components/responses/RateLimited' },
      },
    },
  },

  '/auth/register': {
    post: {
      tags: [TAG],
      summary: 'Register an account (admin only)',
      description: [
        'Admin-driven account creation for any role. Teachers require `subjects[]` that',
        'already exist. Student classes and batch are optional. The very first admin is created with',
        '`npm run seed:admin`.',
      ].join('\n'),
      requestBody: jsonBody(registerSchema, {
        example: {
          fullName: 'Asha Rao',
          email: 'asha.rao@exam.local',
          password: 'Teach3rPass1',
          role: 'teacher',
          subjects: ['64b7f1a2c3d4e5f6a7b8c9d0'],
        },
      }),
      responses: {
        201: successResponse('Account created.', {
          type: 'object',
          properties: { user: ref('User') },
        }),
        409: { $ref: '#/components/responses/Conflict' },
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
      },
    },
  },

  '/auth/me': {
    get: {
      tags: [TAG],
      summary: 'Current user and effective permissions',
      description:
        'Reads the account from the database, so a disabled account fails here even while its access token is still inside its lifetime.',
      responses: {
        200: successResponse('Caller profile.', {
          type: 'object',
          properties: { user: ref('AuthUser') },
        }),
        ...commonErrors,
      },
    },
  },

  '/auth/sessions': {
    get: {
      tags: [TAG],
      summary: 'List own active refresh sessions',
      responses: {
        200: arrayResponse('Active sessions for the caller.', ref('Session')),
        ...commonErrors,
      },
    },
  },

  '/auth/logout': {
    post: {
      tags: [TAG],
      summary: 'Log out of the current session',
      description:
        'Revokes the refresh session bound to this access token and clears the cookie. The access token itself stays valid until it expires.',
      responses: {
        204: { description: 'Session revoked.' },
        ...commonErrors,
      },
    },
  },

  '/auth/logout-all': {
    post: {
      tags: [TAG],
      summary: 'Log out of every session',
      description: 'Used after a suspected credential leak, or by the user on a shared device.',
      responses: {
        200: successResponse('All refresh sessions revoked.', ref('RevokeResult')),
        ...commonErrors,
      },
    },
  },

  '/auth/change-password': {
    post: {
      tags: [TAG],
      summary: 'Change own password',
      description:
        "Requires the current password, rejects reuse of it, and revokes every refresh session on success, including the caller's own.",
      requestBody: jsonBody(changePasswordSchema, {
        example: { currentPassword: 'ChangeMe_Admin_2026', newPassword: 'N3wStrongPass' },
      }),
      responses: {
        200: successResponse('Password changed and sessions revoked.', ref('RevokeResult')),
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
      },
    },
  },
};
