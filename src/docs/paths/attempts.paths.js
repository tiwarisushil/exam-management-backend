import {
  commonErrors,
  notFound,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { jsonBody, pathParams } from '#docs/zod-openapi.js';
import {
  examIdParamSchema,
  idParamSchema,
  integrityWarningSchema,
  saveAnswersSchema,
  submitSchema,
} from '#modules/attempts/attempt.validation.js';

const TAG = 'Exam runtime';
const attemptParameters = pathParams(idParamSchema, { id: 'Attempt id.' });
const examParameters = pathParams(examIdParamSchema, { examId: 'Exam id.' });

const RUNTIME_NOTE = [
  'This group carries exam-day traffic and has its own rate-limit budget, isolated from',
  'admin and content routes so they cannot starve it.',
].join(' ');

export const attemptPaths = {
  '/attempts/mine': {
    get: {
      tags: [TAG],
      summary: 'List assigned exams for the student',
      description: [
        'Requires `attempt:take`. Returns published exams assigned to the caller (by',
        'student id or batch), plus any attempt already started.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      responses: {
        200: successResponse('Assigned exams.', ref('AttemptMineList')),
        ...commonErrors,
      },
    },
  },

  '/attempts/{examId}/start': {
    post: {
      tags: [TAG],
      summary: 'Start an attempt',
      description: [
        'Requires `attempt:take` (students only). Validates the schedule window and the',
        'assignment, then binds one attempt per student per exam. Idempotent behind a Redis',
        'lock, so a double click or a retry returns the same attempt rather than a second one.',
        '',
        'The returned `serverEndAt` is authoritative; clients must not compute the deadline',
        'from a local clock.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      parameters: examParameters,
      responses: {
        201: successResponse('Attempt started or already in progress.', ref('AttemptStart')),
        400: { $ref: '#/components/responses/BadRequest' },
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/attempts/{id}/paper': {
    get: {
      tags: [TAG],
      summary: 'Fetch the student paper',
      description: [
        'Served from the published Redis snapshot bound to this attempt, never assembled',
        'from the live question bank. Answer keys are never included. Includes answers',
        'already buffered for the attempt so a reload can resume.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      parameters: attemptParameters,
      responses: {
        200: successResponse('The student paper.', ref('AttemptPaper')),
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/attempts/{id}/answers': {
    put: {
      tags: [TAG],
      summary: 'Autosave a batch of answers',
      description: [
        'Batch upsert, capped at 100 answers per call. Writes land in Redis and return',
        '`202 Accepted`; a queue flushes them to MongoDB as small per-question documents,',
        'so autosave never rewrites a large attempt document.',
        '',
        'Send batches rather than one call per keystroke: ~20k students autosaving',
        'concurrently is the design load.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      parameters: attemptParameters,
      requestBody: jsonBody(saveAnswersSchema, {
        example: {
          answers: [
            { questionId: '64b7f1a2c3d4e5f6a7b8c9d0', value: 'option_a' },
            { questionId: '64b7f1a2c3d4e5f6a7b8c9d1', value: ['opt_a', 'opt_c'] },
            { questionId: '64b7f1a2c3d4e5f6a7b8c9d2', value: 'photosynthesis' },
          ],
          clientSavedAt: '2026-11-25T12:00:01.000Z',
        },
      }),
      responses: {
        202: successResponse('Answers accepted into the live buffer.', ref('AttemptSaveAck')),
        400: { $ref: '#/components/responses/BadRequest' },
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/attempts/{id}/submit': {
    post: {
      tags: [TAG],
      summary: 'Submit the attempt',
      description: [
        'Idempotent finalize: hard-flushes buffered answers to MongoDB and enqueues grading.',
        'Repeating the call, with or without the same `idempotencyKey`, returns the original',
        'submission instead of creating a second one.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      parameters: attemptParameters,
      requestBody: jsonBody(submitSchema, {
        required: false,
        example: { idempotencyKey: 'attempt-9f2c1b7a-submit' },
      }),
      responses: {
        200: successResponse(
          'Attempt submitted; grading runs asynchronously.',
          ref('AttemptSubmit'),
        ),
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/attempts/{id}/integrity-warnings': {
    post: {
      tags: [TAG],
      summary: 'Record a lockdown integrity warning',
      description: [
        'Requires `attempt:take`. Appends a log on this student\'s attempt (e.g. left',
        'fullscreen). The third warning auto-submits the attempt.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      parameters: attemptParameters,
      requestBody: jsonBody(integrityWarningSchema, {
        example: {
          type: 'fullscreen_exit',
          detail: 'Left browser fullscreen during attempt',
        },
      }),
      responses: {
        200: successResponse('Warning recorded.', ref('AttemptIntegrityWarning')),
        409: { $ref: '#/components/responses/Conflict' },
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/attempts/{id}/status': {
    get: {
      tags: [TAG],
      summary: 'Poll attempt status',
      description: [
        'Cheap endpoint for the client timer and for post-submit polling. `score` appears',
        'only once results are published.',
        '',
        RUNTIME_NOTE,
      ].join('\n'),
      parameters: attemptParameters,
      responses: {
        200: successResponse('Current status.', ref('AttemptStatus')),
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/attempts/{id}/result': {
    get: {
      tags: [TAG],
      summary: 'Read an attempt result',
      description: [
        'Students read their own result and only after publication (`result:read_own`);',
        'moderators and admins read any result (`result:read_all`).',
      ].join('\n'),
      parameters: attemptParameters,
      responses: {
        200: successResponse('The result.', ref('Result')),
        ...commonErrors,
        ...notFound,
      },
    },
  },
};
