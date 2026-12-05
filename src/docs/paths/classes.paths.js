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
  createClassSchema,
  idParamSchema,
  listClassesQuerySchema,
  updateClassSchema,
} from '#modules/classes/class.validation.js';

const TAG = 'Classes';
const idParameters = pathParams(idParamSchema, { id: 'Class id.' });

const ABOUT = [
  'Classes are admin-defined audience levels: school classes ("Class 10") and competitive',
  'exams ("JEE Main", "NEET") alike. Questions are tagged with classes, exams target classes,',
  'and teachers may only tag questions with classes assigned to them.',
].join(' ');

export const classPaths = {
  '/classes': {
    get: {
      tags: [TAG],
      summary: 'List classes',
      description: `Requires \`class:read\`. Sorted by \`order\`, then code. ${ABOUT}`,
      parameters: queryParams(listClassesQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by, prefix with `-` for descending; defaults to `order code`.',
        isActive: 'Filter archived classes in or out.',
        search: 'Free-text match on code or name.',
      }),
      responses: {
        200: listResponse('Paginated classes.', ref('SchoolClass')),
        ...commonErrors,
      },
    },
    post: {
      tags: [TAG],
      summary: 'Create a class',
      description: 'Requires `class:manage` (admin). `code` is unique and upper-cased.',
      requestBody: jsonBody(createClassSchema, {
        example: { code: 'JEE-MAIN', name: 'JEE Main', order: 20 },
      }),
      responses: {
        201: successResponse('Class created.', ref('SchoolClass')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
      },
    },
  },

  '/classes/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get a class',
      parameters: idParameters,
      responses: {
        200: successResponse('The class.', ref('SchoolClass')),
        ...commonErrors,
        ...notFound,
      },
    },
    patch: {
      tags: [TAG],
      summary: 'Update a class',
      parameters: idParameters,
      requestBody: jsonBody(updateClassSchema, { example: { name: 'Class 10 (CBSE)' } }),
      responses: {
        200: successResponse('Updated class.', ref('SchoolClass')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
    delete: {
      tags: [TAG],
      summary: 'Move a class to the recycle bin',
      description: [
        'Requires `class:manage`. The class is hidden, not removed, and keeps its links to',
        'questions, teachers and exams, so restoring it from the recycle bin changes nothing.',
        'To retire a class but keep it visible, archive it with `PATCH` and `isActive: false`.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Class moved to the recycle bin.' },
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/admin/classes': {
    get: {
      tags: ['Admin dashboard'],
      summary: 'Classes with teacher, question and exam counts',
      description: 'Requires `report:view` (admin). Active classes first, then by order.',
      responses: {
        200: arrayResponse('Class metrics.', ref('ClassMetrics')),
        ...commonErrors,
      },
    },
  },

  '/profile/classes': {
    get: {
      tags: ['Profile'],
      summary: 'Classes the caller may tag questions with',
      description:
        'Teachers get their assigned classes; admins get every active class; other roles get an empty list.',
      responses: {
        200: arrayResponse('Classes in the caller authoring scope.', ref('SchoolClass')),
        ...commonErrors,
      },
    },
  },
};
