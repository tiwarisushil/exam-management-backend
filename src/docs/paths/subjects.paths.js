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
  createSubjectSchema,
  idParamSchema,
  listSubjectsQuerySchema,
  setSubjectTeachersSchema,
  updateSubjectSchema,
} from '#modules/subjects/subject.validation.js';

const TAG = 'Subjects';
const idParameters = pathParams(idParamSchema, { id: 'Subject id.' });

export const subjectPaths = {
  '/subjects': {
    get: {
      tags: [TAG],
      summary: 'List subjects',
      description: 'Any authenticated role may read the catalog (`subject:read`).',
      parameters: queryParams(listSubjectsQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by, prefix with `-` for descending; defaults to `code`.',
        isActive: 'Filter archived subjects in or out.',
        search: 'Free-text match on code or name.',
      }),
      responses: {
        200: listResponse('Paginated subjects.', ref('Subject')),
        ...commonErrors,
      },
    },

    post: {
      tags: [TAG],
      summary: 'Create a subject',
      description: 'Requires `subject:manage` (admin). `code` is unique and upper-cased.',
      requestBody: jsonBody(createSubjectSchema, {
        example: { code: 'MATH', name: 'Mathematics', description: 'Core mathematics' },
      }),
      responses: {
        201: successResponse('Subject created.', ref('Subject')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
      },
    },
  },

  '/subjects/suggestions': {
    get: {
      tags: [TAG],
      summary: 'List active catalog subjects available to join',
      description:
        'Requires subject:manage in an organisation. Platform learning requests return 404.',
      parameters: queryParams(listSubjectsQuerySchema),
      responses: {
        200: listResponse('Subjects available to the organisation.', ref('Subject')),
        ...commonErrors,
        ...notFound,
      },
    },
  },
  '/subjects/{id}/membership': {
    post: {
      tags: [TAG],
      summary: 'Add a catalog subject to the organisation',
      description:
        'Requires subject:manage in an organisation. Platform learning requests return 404.',
      parameters: idParameters,
      responses: {
        200: successResponse('Joined subject.', ref('Subject')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
  },
  '/subjects/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get a subject',
      parameters: idParameters,
      responses: {
        200: successResponse('The subject.', ref('Subject')),
        ...commonErrors,
        ...notFound,
      },
    },

    patch: {
      tags: [TAG],
      summary: 'Update a subject',
      parameters: idParameters,
      requestBody: jsonBody(updateSubjectSchema, { example: { name: 'Applied Mathematics' } }),
      responses: {
        200: successResponse('Updated subject.', ref('Subject')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },

    delete: {
      tags: [TAG],
      summary: 'Move a subject to the recycle bin',
      description: [
        'Requires `subject:manage`. The subject is hidden, not removed: restore it from the',
        'recycle bin, or remove it for good there. A subject that still has questions or exams',
        'cannot be deleted (`SUBJECT_IN_USE`). To retire a subject but keep it visible, archive it',
        'with `PATCH` and `isActive: false`.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Subject moved to the recycle bin.' },
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
  },
  '/subjects/{id}/teachers': {
    get: {
      tags: [TAG],
      summary: 'Teachers assigned to a subject',
      description: 'Requires `subject:manage` (admin).',
      parameters: idParameters,
      responses: {
        200: arrayResponse('Assigned teachers.', ref('User')),
        ...commonErrors,
        ...notFound,
      },
    },
    put: {
      tags: [TAG],
      summary: 'Replace the teachers assigned to a subject',
      description: [
        'Requires `subject:manage`. Every id must be an existing teacher account',
        '(`INVALID_TEACHERS`), and an archived subject cannot gain teachers.',
        '',
        'Teachers who are added get the subject on their next token refresh, within one',
        'access-token lifetime. Teachers who are removed have their sessions revoked, so they',
        'lose access straight away.',
      ].join('\n'),
      parameters: idParameters,
      requestBody: jsonBody(setSubjectTeachersSchema, {
        example: { teacherIds: ['64b7f1a2c3d4e5f6a7b8c9d0'] },
      }),
      responses: {
        200: successResponse('Assignment applied.', ref('SubjectTeachersResult')),
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
        ...notFound,
      },
    },
  },
};
