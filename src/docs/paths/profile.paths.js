import { arrayResponse, commonErrors, ref, successResponse } from '#docs/components/responses.js';
import { jsonBody } from '#docs/zod-openapi.js';
import { updateProfileSchema } from '#modules/profile/profile.validation.js';

const TAG = 'Profile';

export const profilePaths = {
  '/profile': {
    get: {
      tags: [TAG],
      summary: 'Read own profile',
      description: [
        'Self-service view of the caller account, with assigned subjects expanded and the',
        'effective permission list. Available to every role.',
        '',
        'Related: `POST /auth/change-password` to change the password,',
        '`GET /auth/sessions` to see where the account is logged in.',
      ].join('\n'),
      responses: {
        200: successResponse('The caller profile.', ref('AuthUser')),
        ...commonErrors,
      },
    },

    patch: {
      tags: [TAG],
      summary: 'Update own profile',
      description: [
        'Only `fullName` is editable here. Role, status, subject scope, batch and email stay',
        'admin-controlled: email is the login identity and has no verification flow yet, and',
        'a teacher must not be able to widen their own subject scope. Sending any other',
        'field fails with `422`.',
      ].join('\n'),
      requestBody: jsonBody(updateProfileSchema, { example: { fullName: 'Asha M. Rao' } }),
      responses: {
        200: successResponse('Updated profile.', ref('AuthUser')),
        ...commonErrors,
      },
    },
  },

  '/profile/subjects': {
    get: {
      tags: [TAG],
      summary: 'Subjects the caller may author for',
      description: [
        'Teachers get the subjects assigned to them, which is the scope every question-bank',
        'write is checked against. Admins get the full active catalog. Other roles get an',
        'empty list.',
      ].join('\n'),
      responses: {
        200: arrayResponse('Subjects in the caller authoring scope.', ref('Subject')),
        ...commonErrors,
      },
    },
  },
};
