import {
  commonErrors,
  listResponse,
  notFound,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { jsonBody, pathParams, queryParams } from '#docs/zod-openapi.js';
import {
  createTopicSchema,
  idParamSchema,
  listTopicsQuerySchema,
  updateTopicSchema,
} from '#modules/topics/topic.validation.js';

const TAG = 'Topics';
const idParameters = pathParams(idParamSchema, { id: 'Topic id.' });

const ABOUT = [
  'Topics are chapters / curriculum units within a subject (for example "Quadratic equations"',
  'under MATH). They have a name under their subject — no separate code. Teachers and admins',
  'create them; a question may carry several topic ids from its subject.',
].join(' ');

export const topicPaths = {
  '/topics': {
    get: {
      tags: [TAG],
      summary: 'List topics',
      description: `Requires \`topic:read\`. Teachers only see topics for their assigned subjects. ${ABOUT}`,
      parameters: queryParams(listTopicsQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by, prefix with `-` for descending; defaults to `name`.',
        subjectId: 'Limit to one subject.',
        isActive: 'Filter archived topics in or out.',
        search: 'Free-text match on name.',
      }),
      responses: {
        200: listResponse('Paginated topics.', ref('Topic')),
        ...commonErrors,
      },
    },
    post: {
      tags: [TAG],
      summary: 'Create a topic',
      description:
        'Requires `topic:manage` (admin or teacher). Teachers may only create topics in assigned subjects. `name` is unique per subject.',
      requestBody: jsonBody(createTopicSchema, {
        example: {
          subjectId: '64b7f1a2c3d4e5f6a7b8c9d0',
          name: 'Quadratic equations',
        },
      }),
      responses: {
        201: successResponse('Topic created.', ref('Topic')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
      },
    },
  },

  '/topics/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get a topic',
      parameters: idParameters,
      responses: {
        200: successResponse('The topic.', ref('Topic')),
        ...commonErrors,
        ...notFound,
      },
    },
    patch: {
      tags: [TAG],
      summary: 'Update a topic',
      description: 'Requires `topic:manage`. `subjectId` is immutable; create a new topic instead.',
      parameters: idParameters,
      requestBody: jsonBody(updateTopicSchema, {
        example: { name: 'Quadratic equations (Class X)' },
      }),
      responses: {
        200: successResponse('Updated topic.', ref('Topic')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
    delete: {
      tags: [TAG],
      summary: 'Move a topic to the recycle bin',
      description: [
        'Requires `topic:manage`. The topic is hidden, not removed, and questions keep their tag,',
        'so restoring it from the recycle bin brings the tag back. To retire a topic but keep it',
        'visible, archive it with `PATCH` and `isActive: false`.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Topic moved to the recycle bin.' },
        ...commonErrors,
        ...notFound,
      },
    },
  },
};
