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
  createBoardSchema,
  idParamSchema,
  listBoardsQuerySchema,
  updateBoardSchema,
} from '#modules/boards/board.validation.js';

const TAG = 'Boards';
const idParameters = pathParams(idParamSchema, { id: 'Board id.' });

const ABOUT = [
  'Boards are admin-defined examination boards ("CBSE", "ISC", "State Board"). Subjects are',
  'one pool shared by every board; each question is tagged with the boards it suits, so the',
  'question bank can be segregated by board.',
].join(' ');

export const boardPaths = {
  '/boards': {
    get: {
      tags: [TAG],
      summary: 'List boards',
      description: `Requires \`board:read\`. Sorted by \`order\`, then code. ${ABOUT}`,
      parameters: queryParams(listBoardsQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by, prefix with `-` for descending; defaults to `order code`.',
        isActive: 'Filter archived boards in or out.',
        search: 'Free-text match on code or name.',
      }),
      responses: {
        200: listResponse('Paginated boards.', ref('Board')),
        ...commonErrors,
      },
    },
    post: {
      tags: [TAG],
      summary: 'Create a board',
      description: 'Requires `board:manage` (admin). `code` is unique and upper-cased.',
      requestBody: jsonBody(createBoardSchema, {
        example: { code: 'CBSE', name: 'Central Board of Secondary Education', order: 10 },
      }),
      responses: {
        201: successResponse('Board created.', ref('Board')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
      },
    },
  },

  '/boards/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get a board',
      parameters: idParameters,
      responses: {
        200: successResponse('The board.', ref('Board')),
        ...commonErrors,
        ...notFound,
      },
    },
    patch: {
      tags: [TAG],
      summary: 'Update a board',
      parameters: idParameters,
      requestBody: jsonBody(updateBoardSchema, { example: { name: 'CBSE (Class X exams)' } }),
      responses: {
        200: successResponse('Updated board.', ref('Board')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
    delete: {
      tags: [TAG],
      summary: 'Move a board to the recycle bin',
      description: [
        'Requires `board:manage`. The board is hidden, not removed, and questions keep their tag,',
        'so restoring it from the recycle bin brings the tag back. To retire a board but keep it',
        'visible, archive it with `PATCH` and `isActive: false`.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Board moved to the recycle bin.' },
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/admin/boards': {
    get: {
      tags: ['Admin dashboard'],
      summary: 'Boards with subject and question counts',
      description:
        'Requires `report:view` (admin). Active boards first, then by order. `subjectCount` is the number of subjects that have active questions on the board.',
      responses: {
        200: arrayResponse('Board metrics.', ref('BoardMetrics')),
        ...commonErrors,
      },
    },
  },
};
