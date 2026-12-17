import {
  commonErrors,
  listResponse,
  notFound,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { pathParams, queryParams } from '#docs/zod-openapi.js';
import {
  binItemParamSchema,
  binTypeParamSchema,
  listBinQuerySchema,
} from '#modules/recycle-bin/recycle-bin.validation.js';

const TAG = 'Recycle bin';
const conflict = { 409: { $ref: '#/components/responses/Conflict' } };

const ABOUT = [
  'Deleting a question, exam, mock exam, subject, board, topic or class moves it here instead of removing',
  'it. It disappears from every list but stays linked to everything it was connected to, so',
  'restoring it is complete. `type` is one of `question`, `exam`, `mock_exam`, `subject`, `board`,',
  '`topic` or `class`. Requires `recycle_bin:manage` (admin).',
].join(' ');

export const recycleBinPaths = {
  '/recycle-bin/summary': {
    get: {
      tags: [TAG],
      summary: 'How many items of each kind are in the recycle bin',
      description: ABOUT,
      responses: {
        200: successResponse('Counts by type.', ref('RecycleBinSummary')),
        ...commonErrors,
      },
    },
  },

  '/recycle-bin/{type}': {
    get: {
      tags: [TAG],
      summary: 'List the deleted items of one kind',
      description: `Most recently deleted first. ${ABOUT}`,
      parameters: [
        ...pathParams(binTypeParamSchema, { type: 'Kind of item.' }),
        ...queryParams(listBinQuerySchema, {
          page: 'Page number, starting at 1.',
          limit: 'Page size, 1-100.',
        }),
      ],
      responses: {
        200: listResponse('Paginated deleted items.', ref('RecycleBinItem')),
        ...commonErrors,
      },
    },
  },

  '/recycle-bin/{type}/{id}/restore': {
    post: {
      tags: [TAG],
      summary: 'Restore a deleted item',
      description: [
        'Brings the item back exactly as it was. A question or exam whose subject is itself in',
        'the bin cannot be restored until the subject is (`PARENT_IN_BIN`).',
      ].join(' '),
      parameters: pathParams(binItemParamSchema, { type: 'Kind of item.', id: 'Item id.' }),
      responses: {
        200: successResponse('The restored item.', ref('RecycleBinRestored')),
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/recycle-bin/{type}/{id}': {
    delete: {
      tags: [TAG],
      summary: 'Delete an item for good',
      description: [
        'Removes an item that is already in the bin, permanently. It is refused while something',
        'still needs the item: a subject that questions or exams use (`SUBJECT_IN_USE`), a class',
        'that exams target (`CLASS_IN_USE`), a question in an exam paper (`QUESTION_IN_USE`), an',
        'exam or student with attempts (`EXAM_HAS_ATTEMPTS`, `STUDENT_HAS_ATTEMPTS`). Deleting a',
        'teacher, moderator or admin hands their questions and exams to the admin doing it.',
      ].join(' '),
      parameters: pathParams(binItemParamSchema, { type: 'Kind of item.', id: 'Item id.' }),
      responses: {
        204: { description: 'Item deleted for good.' },
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },
};
