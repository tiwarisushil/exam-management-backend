import {
  commonErrors,
  listResponse,
  notFound,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { jsonBody, pathParams, queryParams } from '#docs/zod-openapi.js';
import {
  generateQuestionsSchema,
  generationParamsSchema,
} from '#modules/questions/question-generation.validation.js';
import {
  createQuestionSchema,
  idParamSchema,
  listCombinedQuestionsQuerySchema,
  listQuestionsQuerySchema,
  questionStatsQuerySchema,
  updateQuestionSchema,
} from '#modules/questions/question.validation.js';

const TAG = 'Question bank';
const idParameters = pathParams(idParamSchema, { id: 'Question id.' });

const SCOPE_NOTE = [
  'Teachers are limited to the subjects assigned to them; a request for another subject',
  'fails with `403`. Moderators and admins hold `question:read_all` and see the whole bank.',
].join(' ');

const ANSWER_NOTE = [
  '`correctAnswer` is returned only to a caller who may edit the question (the subject',
  'teacher, or an admin) and never on list responses, so a moderator assembling an exam',
  'cannot read answer keys.',
].join(' ');

export const questionPaths = {
  '/questions/library': {
    get: {
      tags: [TAG],
      summary: 'List organisation and active Global questions together',
      description:
        'Organisation questions follow the caller’s subject permissions. Global questions are read-only. Only-mine and deactivated filters apply to organisation questions.',
      parameters: queryParams(listCombinedQuestionsQuerySchema, {
        localSubjectIds: 'Comma-separated organisation subject IDs for a paper.',
        localClassIds: 'Comma-separated organisation class IDs for a paper.',
        globalBoardIds:
          'Comma-separated matching Global board IDs, or `none` when the paper’s boards have no Global match.',
      }),
      responses: {
        200: listResponse('A single paginated list without answer keys.', {
          allOf: [
            ref('Question'),
            {
              type: 'object',
              properties: {
                source: {
                  type: 'string',
                  enum: ['global'],
                  description: 'Present on Global questions.',
                },
              },
            },
          ],
        }),
        ...commonErrors,
      },
    },
  },
  '/questions/generation/status': {
    get: {
      tags: [TAG],
      summary: 'Check AI question generation availability',
      responses: {
        200: successResponse(
          'Available modes, request limits and organisation quota when applicable.',
          {
            type: 'object',
            required: ['enabled', 'diagramEnabled', 'maxTextQuestions', 'maxDiagramQuestions'],
            properties: {
              enabled: { type: 'boolean' },
              diagramEnabled: { type: 'boolean' },
              maxTextQuestions: { type: 'integer' },
              maxDiagramQuestions: { type: 'integer' },
              quota: {
                type: 'object',
                properties: {
                  limit: { type: 'integer', nullable: true },
                  used: { type: 'integer' },
                  reserved: { type: 'integer' },
                  remaining: { type: 'integer', nullable: true },
                  resetsAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        ),
        ...commonErrors,
      },
    },
  },
  '/questions/generate': {
    post: {
      tags: [TAG],
      summary: 'Generate questions and save them to the question bank',
      description:
        'Requires question write permission. Requests over the monthly organisation quota return 409 before generation. Reuse the same requestId and payload when retrying a submission.',
      requestBody: jsonBody(generateQuestionsSchema),
      responses: {
        202: successResponse('The generation request was accepted.', {
          type: 'object',
          required: ['jobId'],
          properties: { jobId: { type: 'string', format: 'uuid' } },
        }),
        ...commonErrors,
        400: { $ref: '#/components/responses/BadRequest' },
        409: { $ref: '#/components/responses/Conflict' },
        503: { $ref: '#/components/responses/ServiceUnavailable' },
      },
    },
  },
  '/questions/generate/{jobId}': {
    get: {
      tags: [TAG],
      summary: 'Read the progress of your question generation request',
      parameters: pathParams(generationParamsSchema, { jobId: 'ID from the generation request.' }),
      responses: {
        200: successResponse('Generation progress and the IDs of saved questions when complete.', {
          type: 'object',
          required: ['jobId', 'status'],
          properties: {
            jobId: { type: 'string', format: 'uuid' },
            status: { type: 'string', enum: ['queued', 'generating', 'completed', 'failed'] },
            stage: {
              type: 'string',
              enum: [
                'preparing',
                'retrying',
                'analysis',
                'text',
                'composition',
                'diagrams',
                'fallback',
                'saving',
              ],
            },
            progress: {
              type: 'object',
              properties: {
                questionTotal: { type: 'integer' },
                questionsWritten: { type: 'integer' },
                diagramTotal: { type: 'integer' },
                diagramsDone: { type: 'integer' },
              },
            },
            diagramCount: { type: 'integer' },
            textFallbackCount: { type: 'integer' },
            questionIds: { type: 'array', items: { type: 'string' } },
            mockExamId: {
              type: 'string',
              description: 'Draft created by a Super Admin generation request.',
            },
            message: { type: 'string' },
          },
        }),
        ...commonErrors,
        ...notFound,
      },
    },
  },
  '/questions': {
    get: {
      tags: [TAG],
      summary: 'List questions',
      description: [`Requires \`question:read\`. ${SCOPE_NOTE}`, '', ANSWER_NOTE].join('\n'),
      parameters: queryParams(listQuestionsQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by, prefix with `-` for descending; defaults to `-createdAt`.',
        subjectId: 'Filter by subject. Teachers may only pass an assigned subject.',
        type: 'Filter by question type.',
        difficulty: 'Filter by difficulty.',
        tag: 'Filter by a single tag, matched case-insensitively.',
        isActive: 'Include only active or only deactivated questions.',
        onlyMine: 'Restrict to questions authored by the caller.',
        aiGenerated: 'Filter by whether the question was generated by AI.',
        hasImages: 'Only questions with (true) or without (false) any image.',
        search: 'Free-text match on the question stem.',
      }),
      responses: {
        200: listResponse('Paginated questions without answer keys.', ref('Question')),
        ...commonErrors,
      },
    },

    post: {
      tags: [TAG],
      summary: 'Create a question',
      description: [
        'Requires `question:write`: a teacher within an assigned subject, or an admin.',
        'The subject must exist and not be archived.',
        '',
        'The body is a discriminated union on `type`, and the answer key is additionally',
        'checked against the options you send:',
        '',
        '| type | options | correctAnswer |',
        '| --- | --- | --- |',
        '| `true_false` | exactly 2 | boolean |',
        '| `mcq_single` | 2-8 | one existing option key |',
        '| `mcq_multi` | 2-8 | 1..n-1 existing option keys, no duplicates |',
        '| `fill_blank` | none | accepted strings, stored trimmed and lower-cased |',
        '',
        'Rejections carry `INVALID_ANSWER_KEY` with the offending field.',
        '',
        '**Content.** The question and each option can be text, an image, or both',
        '(`EMPTY_QUESTION` / `EMPTY_OPTION` when neither is given). Use images for geometry',
        'figures, biology diagrams or chemical structures: upload each file with',
        '`GET /media/upload-auth`, then send the returned `url` and `fileId` in `media[]` or',
        "`options[].image`. Only URLs on this server's media endpoint are accepted",
        '(`INVALID_MEDIA_URL`). Add `alt` text so screen-reader users can follow the diagram.',
        '',
        '**Marks** are not set here. The same question can be worth different marks in different',
        'papers, so marking belongs to the exam paper (section-wise or question-wise).',
      ].join('\n'),
      requestBody: jsonBody(createQuestionSchema, {
        example: {
          subjectId: '64b7f1a2c3d4e5f6a7b8c9d0',
          type: 'mcq_single',
          stem: 'Identify the organelle marked X in the diagram.',
          media: [
            {
              url: 'https://api.example.com/api/v1/media/files/64b7f1a2c3d4e5f6a7b8c9d0/cell.png',
              fileId: '6650f1c2e3a9b1d2c3e4f5a6',
              alt: 'Plant cell with one organelle labelled X',
            },
          ],
          options: [
            { key: 'a', text: 'Chloroplast' },
            { key: 'b', text: 'Mitochondrion' },
          ],
          correctAnswer: 'a',
          difficulty: 'medium',
          tags: ['cell biology'],
        },
      }),
      responses: {
        201: successResponse('Question created, including its answer key.', ref('QuestionWithKey')),
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
      },
    },
  },

  '/questions/stats': {
    get: {
      tags: [TAG],
      summary: 'Question bank counts',
      description: [
        'Dashboard counts within whatever the caller may read: totals, active versus',
        'deactivated, questions with images, and breakdowns by subject, type and difficulty.',
        '',
        SCOPE_NOTE,
      ].join('\n'),
      parameters: queryParams(questionStatsQuerySchema, {
        subjectId: 'Restrict to one subject.',
        onlyMine: 'Count only questions authored by the caller.',
      }),
      responses: {
        200: successResponse('Counts for the caller scope.', ref('QuestionStats')),
        ...commonErrors,
      },
    },
  },

  '/questions/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get a question',
      description: [`Requires \`question:read\`. ${SCOPE_NOTE}`, '', ANSWER_NOTE].join('\n'),
      parameters: idParameters,
      responses: {
        200: successResponse(
          'The question. `correctAnswer` is present only for callers who may edit it.',
          ref('QuestionWithKey'),
        ),
        ...commonErrors,
        ...notFound,
      },
    },

    patch: {
      tags: [TAG],
      summary: 'Update a question',
      description: [
        'Requires `question:write` within the question subject. `type` and `subjectId` are',
        'immutable, because either change would invalidate the stored answer key or move the',
        'question out of its author scope; create a new question instead.',
        '',
        'Sending `options` or `correctAnswer` re-validates the answer key against the stored',
        'type. Editing never alters a published exam: papers are immutable snapshots and',
        'only pick up edits when the exam is published again.',
      ].join('\n'),
      parameters: idParameters,
      requestBody: jsonBody(updateQuestionSchema, {
        example: { difficulty: 'hard', correctAnswer: 'b' },
      }),
      responses: {
        200: successResponse('Updated question with its answer key.', ref('QuestionWithKey')),
        ...commonErrors,
        ...notFound,
      },
    },

    delete: {
      tags: [TAG],
      summary: 'Move a question to the recycle bin',
      description: [
        'Requires `question:write` within the caller scope. The question is hidden, not removed:',
        'restore it from the recycle bin. Published exams keep working because they use their own',
        'frozen copy. To only keep a question out of new papers, deactivate it with `PATCH` and',
        '`isActive: false`.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Question moved to the recycle bin.' },
        ...commonErrors,
        ...notFound,
      },
    },
  },
};
