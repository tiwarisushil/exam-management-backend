import {
  arrayResponse,
  commonErrors,
  listResponse,
  notFound,
  notImplemented,
  ref,
  successResponse,
} from '#docs/components/responses.js';
import { jsonBody, pathParams, queryParams } from '#docs/zod-openapi.js';
import {
  createExamSchema,
  idParamSchema,
  listExamsQuerySchema,
  randomPaperQuestionsSchema,
  randomPaperTopicCountsSchema,
  setExamAssignmentsSchema,
  setExamPaperSchema,
  updateExamSchema,
} from '#modules/exams/exam.validation.js';
import { printHeaderSchema } from '#modules/exams/print-header.js';
import { listResultsQuerySchema } from '#modules/reports/report.validation.js';

const TAG = 'Exams';
const idParameters = pathParams(idParamSchema, { id: 'Exam id.' });

const conflict = { 409: { $ref: '#/components/responses/Conflict' } };
const badRequest = { 400: { $ref: '#/components/responses/BadRequest' } };

const LIFECYCLE = [
  'Lifecycle: **draft** (details, paper and assignments are editable) → **published**',
  '(paper frozen into a versioned snapshot) → back to draft via unpublish, which is only',
  'possible before the window opens.',
].join(' ');

const STUB_NOTE = [
  '',
  '**Status:** route contract, RBAC and validation are final; the handler is not',
  'implemented yet and answers `501 NOT_IMPLEMENTED`.',
].join('\n');

export const examPaths = {
  '/exams': {
    get: {
      tags: [TAG],
      summary: 'List exams',
      description: `Requires \`exam:manage\` (moderator or admin). Summaries without the paper; includes \`questionCount\` and \`assignmentCount\`.`,
      parameters: queryParams(listExamsQuerySchema, {
        page: 'Page number, starting at 1.',
        limit: 'Page size, 1-100.',
        sort: 'Allowed field to sort by, prefix with `-` for descending; defaults to `-createdAt`.',
        status: 'Filter by lifecycle status.',
        subjectId: 'Filter by subject.',
        search: 'Free-text match on the exam title.',
      }),
      responses: {
        200: listResponse('Paginated exams.', ref('ExamSummary')),
        ...commonErrors,
      },
    },

    post: {
      tags: [TAG],
      summary: 'Create an exam',
      description: [
        'Creates a **draft**. Subjects must exist and be active, and the duration must fit',
        'inside the window (`DURATION_EXCEEDS_WINDOW`). The paper and assignments are set with',
        'separate calls.',
        '',
        LIFECYCLE,
      ].join('\n'),
      requestBody: jsonBody(createExamSchema, {
        example: {
          title: 'Term 1 Mathematics',
          subjectIds: ['64b7f1a2c3d4e5f6a7b8c9d0'],
          subjectQuestionTargets: [{ subjectId: '64b7f1a2c3d4e5f6a7b8c9d0', count: 30 }],
          scheduleStart: '2026-12-10T09:00:00.000Z',
          scheduleEnd: '2026-12-10T11:00:00.000Z',
          durationMinutes: 90,
          settings: { shuffleQuestions: true, graceSeconds: 60 },
        },
      }),
      responses: {
        201: successResponse('Draft exam created.', ref('ExamDetail')),
        ...badRequest,
        ...commonErrors,
      },
    },
  },

  '/exams/summary': {
    get: {
      tags: [TAG],
      summary: 'Exam counts by stage and the next published exams',
      description:
        'Requires `exam:manage`. Used by the moderator dashboard. `upcoming` lists up to five published exams whose window has not ended, soonest first.',
      responses: {
        200: successResponse('Exam summary.', ref('ExamDashboard')),
        ...commonErrors,
      },
    },
  },

  '/exams/batches': {
    get: {
      tags: [TAG],
      summary: 'Batches available for assignment',
      description: 'Requires `exam:assign`. Batches with at least one active student, with counts.',
      responses: {
        200: arrayResponse('Assignable batches.', ref('BatchCount')),
        ...commonErrors,
      },
    },
  },

  '/exams/{id}': {
    get: {
      tags: [TAG],
      summary: 'Get an exam with its paper',
      description: [
        'Returns the paper expanded with each question (no answer keys), a type and',
        'difficulty summary, and a `readiness` checklist explaining what still blocks publishing.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        200: successResponse('The exam.', ref('ExamDetail')),
        ...commonErrors,
        ...notFound,
      },
    },

    patch: {
      tags: [TAG],
      summary: 'Update exam details',
      description: [
        'Draft only (`EXAM_LOCKED` otherwise). `settings` is merged, not replaced. Changing',
        '`subjectIds` is rejected if the paper already holds questions from a removed subject.',
      ].join(' '),
      parameters: idParameters,
      requestBody: jsonBody(updateExamSchema, { example: { durationMinutes: 120 } }),
      responses: {
        200: successResponse('Updated exam.', ref('ExamDetail')),
        ...badRequest,
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },

    delete: {
      tags: [TAG],
      summary: 'Move a draft exam to the recycle bin',
      description: [
        'Requires `exam:manage`. The exam keeps its assignments and snapshots, so restoring it',
        'from the recycle bin is complete. Only drafts can be deleted (`EXAM_NOT_DRAFT`:',
        'unpublish first).',
      ].join(' '),
      parameters: idParameters,
      responses: {
        204: { description: 'Exam moved to the recycle bin.' },
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/exams/{id}/paper/random-topics': {
    get: {
      tags: [TAG],
      summary: 'List draft exam topics with eligible question counts',
      parameters: idParameters,
      responses: {
        200: arrayResponse('Topic availability.', ref('Topic')),
        ...commonErrors,
        ...notFound,
        ...conflict,
      },
    },
    post: {
      tags: [TAG],
      summary: 'Count questions by topic using the selection filters',
      parameters: idParameters,
      requestBody: jsonBody(randomPaperTopicCountsSchema),
      responses: {
        200: arrayResponse('Filtered topic availability.', ref('Topic')),
        ...commonErrors,
        ...notFound,
        ...conflict,
      },
    },
  },
  '/exams/{id}/paper/random-questions': {
    post: {
      tags: [TAG],
      summary: 'Bulk select eligible questions for a draft exam',
      description:
        'Use source all and subjectCounts to draw exact quantities per subject from the selected topics in both banks. Global results retain their source when added to the draft. A question can fill only one requested slot. The draft is saved through the paper endpoint after review.',
      parameters: idParameters,
      requestBody: jsonBody(randomPaperQuestionsSchema),
      responses: {
        200: arrayResponse('Selected questions without answer keys.', ref('Question')),
        ...commonErrors,
        ...notFound,
        ...conflict,
        ...badRequest,
      },
    },
  },
  '/exams/{id}/paper': {
    put: {
      tags: [TAG],
      summary: 'Set the exam paper (sections, questions and marking)',
      description: [
        'Draft only. Replaces the whole paper in one call: the marking scheme, the ordered',
        'sections and the ordered questions in each. Questions must exist, be active, belong',
        'to one of the exam subjects and appear only once in the paper.',
        'Section question limits cap each section. Their sum cannot exceed the total of the subject question targets. Older payloads can omit limits for the server to allocate.',
        '',
        '**Exactly one marking scheme applies to a paper:**',
        '',
        '| `markingScheme` | Required on | Fields |',
        '| --- | --- | --- |',
        '| `paper` | whole paper | `marksPerQuestion`, `negativeMarksPerQuestion` |',
        '| `section` | each section | `marksPerQuestion`, `negativeMarksPerQuestion` |',
        '',
        'Fields belonging to the other scheme are ignored and not stored. Negative marks may not',
        'exceed the marks awarded. Missing or invalid values fail with `INVALID_MARKING`,',
        'listing every offending `sections.N` / `sections.N.questions.M` path.',
        '`totalMarks` is recalculated.',
      ].join('\n'),
      parameters: idParameters,
      requestBody: jsonBody(setExamPaperSchema, {
        example: {
          markingScheme: 'section',
          sections: [
            {
              title: 'Section A: Single choice',
              marksPerQuestion: 4,
              negativeMarksPerQuestion: 1,
              questions: [{ questionId: '64b7f1a2c3d4e5f6a7b8c9d0' }],
            },
            {
              title: 'Section B: Diagrams',
              instructions: 'Refer to the figure in each question.',
              marksPerQuestion: 2,
              negativeMarksPerQuestion: 0,
              questions: [{ questionId: '64b7f1a2c3d4e5f6a7b8c9d1' }],
            },
          ],
        },
      }),
      responses: {
        200: successResponse('Paper replaced.', ref('ExamDetail')),
        ...badRequest,
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },
  '/exams/{id}/print-header': {
    patch: {
      tags: [TAG],
      summary: 'Set the header printed on the offline paper PDF',
      description:
        'Requires `exam:manage`. Replaces the heading, subtitle, time, maximum marks and note shown at the top of the printed paper. Allowed in any status because it does not change the published paper.',
      parameters: idParameters,
      requestBody: jsonBody(printHeaderSchema, {
        example: {
          title: 'Design of Question Paper',
          subtitle: 'Mathematics - Class X',
          time: 'Three hours',
          maxMarks: '80',
          note: 'Weightage and distribution of marks over different dimensions of the question paper shall be as follows:',
        },
      }),
      responses: {
        200: successResponse('Saved print header.', { type: 'object' }),
        ...badRequest,
        ...commonErrors,
        ...notFound,
      },
    },
  },
  '/exams/{id}/assignments': {
    get: {
      tags: [TAG],
      summary: 'Who may sit the exam',
      description:
        'Directly assigned students, assigned batches with their current active-student counts, and the number of distinct students reached.',
      parameters: idParameters,
      responses: {
        200: successResponse('Current assignments.', ref('ExamAssignments')),
        ...commonErrors,
        ...notFound,
      },
    },

    put: {
      tags: [TAG],
      summary: 'Assign students or batches',
      description: [
        'Requires `exam:assign`. Replaces all assignments. Allowed on published exams too, so',
        'late additions need no re-publish, but not after the window has closed',
        '(`EXAM_CLOSED`). Students must be active student accounts and batches must contain',
        'at least one active student (`INVALID_ASSIGNMENTS`).',
      ].join(' '),
      parameters: idParameters,
      requestBody: jsonBody(setExamAssignmentsSchema, {
        example: { batches: ['BATCH-A'], studentIds: [] },
      }),
      responses: {
        200: successResponse('Assignments replaced.', ref('ExamAssignments')),
        ...badRequest,
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/exams/{id}/publish': {
    post: {
      tags: [TAG],
      summary: 'Publish the exam',
      description: [
        'Requires `exam:publish`. Every readiness check must pass (`EXAM_NOT_READY` lists the',
        'failing ones): at least one question, no empty section, every question still active,',
        'a paper worth more than zero marks, at least one active student, a start time in the',
        'future, and a duration that fits the window.',
        '',
        "Each question's marks are resolved from the marking scheme at this point, so the",
        'student paper carries final marks and image URLs but never answer keys.',
        '',
        'Publishing stores an immutable, versioned snapshot in MongoDB (with the answer key),',
        'warms Redis with the student paper and, under a separate key, the answer key, and',
        'bumps `snapshotVersion`. Later edits to bank questions never change a published paper.',
      ].join('\n'),
      parameters: idParameters,
      responses: {
        200: successResponse('Exam published.', ref('ExamDetail')),
        ...badRequest,
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/exams/{id}/unpublish': {
    post: {
      tags: [TAG],
      summary: 'Return a published exam to draft',
      description: [
        'Requires `exam:publish`. Only before the window opens (`EXAM_STARTED` afterwards), so',
        'no attempt can exist. The next publish creates a new snapshot version.',
      ].join(' '),
      parameters: idParameters,
      responses: {
        200: successResponse('Exam is a draft again.', ref('ExamDetail')),
        ...conflict,
        ...commonErrors,
        ...notFound,
      },
    },
  },

  '/exams/{id}/results': {
    get: {
      tags: [TAG],
      summary: 'List results for an exam',
      description: `Requires \`result:read_all\` (moderator or admin).${STUB_NOTE}`,
      parameters: [
        ...idParameters,
        ...queryParams(listResultsQuerySchema, {
          page: 'Page number, starting at 1.',
          limit: 'Page size, 1-100.',
          sort: 'Allowed field to sort by; prefix with `-` for descending.',
          batch: 'Restrict to one batch.',
          publishedOnly: 'Filter graded rows by publication state.',
          includeAttempts: 'Include ungraded attempts when no publication filter is applied.',
        }),
      ],
      responses: {
        200: listResponse('Paginated results.', ref('Result')),
        ...commonErrors,
        ...notFound,
        ...notImplemented,
      },
    },
  },

  '/exams/{id}/publish-results': {
    post: {
      tags: [TAG],
      summary: 'Publish results to students',
      description: `Requires \`result:publish\`. Flips results to published in batches on a queue.${STUB_NOTE}`,
      parameters: idParameters,
      responses: {
        200: successResponse('Publishing enqueued.', {
          type: 'object',
          properties: {
            examId: ref('ObjectId'),
            queued: { type: 'boolean', example: true },
            resultsPublishedAt: { type: 'string', format: 'date-time' },
          },
        }),
        ...commonErrors,
        ...notFound,
        ...notImplemented,
      },
    },
  },
};
