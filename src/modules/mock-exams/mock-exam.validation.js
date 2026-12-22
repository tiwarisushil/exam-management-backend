import { curriculumTargetsInput } from '#modules/exams/blueprint.js';
import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { subjectQuestionTargetsInput } from '#modules/exams/subject-question-targets.js';
import { examInstructionsSchema } from '#modules/exams/exam-instructions.validation.js';
import { sectionQuestionLimitInput } from '#modules/exams/exam.validation.js';
import { z } from 'zod';

import { EXAM_STATUS, MARKING_SCHEMES, MAX_SECTION_QUESTIONS } from '#config/constants.js';
import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { objectIdSchema } from '#utils/validators.js';
import {
  diagramQuantityFits,
  MAX_DIAGRAM_QUESTIONS,
  questionGenerationGroupSchema,
  requestIdSchema,
} from '#modules/questions/question-generation.validation.js';

export { idParamSchema } from '#utils/validators.js';

const settingsShape = {
  cameraEnabled: z.boolean(),
  shuffleQuestions: z.boolean(),
  shuffleOptions: z.boolean(),
  allowReview: z.boolean(),
};

const marksValue = z.number().min(0).max(100);
const sectionSettings = z.object({
  title: z.string().trim().min(1, 'Name the section').max(120),
  instructions: z.string().trim().max(1000).optional(),
  questionLimit: sectionQuestionLimitInput,
  marksPerQuestion: marksValue.optional(),
  negativeMarksPerQuestion: marksValue.optional(),
});
const paperMarking = z.object({
  markingScheme: z.enum([MARKING_SCHEMES.PAPER, MARKING_SCHEMES.SECTION]),
  marksPerQuestion: marksValue.optional(),
  negativeMarksPerQuestion: marksValue.optional(),
});

const teacherBatches = z
  .array(z.string().trim().min(1).max(50))
  .min(1, 'Select at least one assigned batch')
  .max(100)
  .describe('Assigned batch names for teacher drafts. Required when a teacher creates a mock.');

export const createMockExamSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: examInstructionsSchema.optional(),
  subjectIds: z.array(objectIdSchema).min(1, 'Pick at least one subject').max(20),
  subjectQuestionTargets: subjectQuestionTargetsInput,
  boardId: objectIdSchema.nullable().optional(),
  boardIds: z.array(objectIdSchema).max(30).optional(),
  classIds: z.array(objectIdSchema).max(30).default([]),
  batches: teacherBatches.optional(),
  durationMinutes: z.number().int().min(1).max(600),
  settings: z.object(settingsShape).partial().default({}),
  initialPaper: paperMarking
    .extend({
      sections: z.array(sectionSettings).min(1, 'A paper needs at least one section').max(20),
    })
    .optional(),
});

export const MAX_GENERATED_MOCK_QUESTIONS = 50;
export const MAX_GENERATED_MOCK_DIAGRAMS = 6;

export const generateMockExamSchema = z
  .object({
    requestId: requestIdSchema,
    mockExam: createMockExamSchema,
    quotaOrganisationId: objectIdSchema.optional(),
    classId: objectIdSchema,
    boardId: objectIdSchema,
    subjectTopics: z
      .array(
        z.object({
          subjectId: objectIdSchema,
          topicIds: z.array(objectIdSchema).min(1),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    groups: z
      .array(
        questionGenerationGroupSchema
          .extend({
            sectionIndex: z.number().int().min(0).max(19),
          })
          .refine(diagramQuantityFits, {
            path: ['quantity'],
            message: `Generate up to ${MAX_DIAGRAM_QUESTIONS} questions with diagrams per group`,
          }),
      )
      .min(1)
      .max(MAX_GENERATED_MOCK_QUESTIONS)
      .optional(),
  })
  .superRefine(({ mockExam, classId, boardId, groups, subjectTopics }, ctx) => {
    if (
      !mockExam.classIds.includes(classId) ||
      !(mockExam.boardIds ?? [mockExam.boardId]).includes(boardId)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['groups'],
        message: 'Choose a generation class and board from the mock exam.',
      });
    }
    if (!groups) {
      const subjects = new Set(subjectTopics?.map(({ subjectId }) => subjectId));
      if (
        !subjectTopics ||
        subjects.size !== subjectTopics.length ||
        subjects.size !== mockExam.subjectIds.length ||
        mockExam.subjectIds.some((id) => !subjects.has(id))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['subjectTopics'],
          message: 'Choose at least one topic for each selected subject.',
        });
      }
      const total = mockExam.subjectQuestionTargets.reduce((sum, { count }) => sum + count, 0);
      const sections = mockExam.initialPaper?.sections ?? [{}];
      const capacity = sections.reduce(
        (sum, section) => sum + (section.questionLimit ?? MAX_SECTION_QUESTIONS),
        0,
      );
      if (total > MAX_GENERATED_MOCK_QUESTIONS || total < sections.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['mockExam', 'subjectQuestionTargets'],
          message: `Generate up to ${MAX_GENERATED_MOCK_QUESTIONS} questions, with at least one per section.`,
        });
      }
      if (total > capacity) {
        ctx.addIssue({
          code: 'custom',
          path: ['mockExam', 'initialPaper', 'sections'],
          message: 'The section limits must fit the requested questions.',
        });
      }
      return;
    }
    if (subjectTopics) {
      ctx.addIssue({
        code: 'custom',
        path: ['subjectTopics'],
        message: 'Use subject topics with automatic paper generation.',
      });
    }
    const counts = new Map();
    for (const group of groups) {
      counts.set(group.subjectId, (counts.get(group.subjectId) ?? 0) + group.quantity);
    }
    const total = groups.reduce((sum, group) => sum + group.quantity, 0);
    const diagrams = groups.reduce(
      (sum, group) => sum + (group.includeDiagram ? group.quantity : 0),
      0,
    );
    if (
      groups.some(
        ({ sectionIndex }) => sectionIndex >= (mockExam.initialPaper?.sections.length ?? 1),
      )
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['groups'],
        message: 'Choose an existing section for each question group.',
      });
    }
    mockExam.initialPaper?.sections.forEach((section, index) => {
      const count = groups
        .filter(({ sectionIndex }) => sectionIndex === index)
        .reduce((sum, group) => sum + group.quantity, 0);
      if (section.questionLimit != null && count > section.questionLimit) {
        ctx.addIssue({
          code: 'custom',
          path: ['mockExam', 'initialPaper', 'sections', index, 'questionLimit'],
          message: 'The requested questions exceed this section’s limit.',
        });
      }
    });
    if (
      counts.size !== mockExam.subjectQuestionTargets.length ||
      mockExam.subjectQuestionTargets.some(
        ({ subjectId, count }) => counts.get(subjectId) !== count,
      )
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['groups'],
        message: 'Generated quantities must match every subject target.',
      });
    }
    if (total > MAX_GENERATED_MOCK_QUESTIONS || diagrams > MAX_GENERATED_MOCK_DIAGRAMS) {
      ctx.addIssue({
        code: 'custom',
        path: ['groups'],
        message: `Generate up to ${MAX_GENERATED_MOCK_QUESTIONS} questions per mock, including up to ${MAX_GENERATED_MOCK_DIAGRAMS} with diagrams.`,
      });
    }
  });

export const regenerateMockQuestionSchema = z.object({
  requestId: requestIdSchema,
  sectionId: objectIdSchema.toLowerCase(),
  questionId: objectIdSchema.toLowerCase(),
});

export const updateMockExamSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    description: examInstructionsSchema,
    subjectIds: z.array(objectIdSchema).min(1).max(20),
    subjectQuestionTargets: subjectQuestionTargetsInput,
    boardId: objectIdSchema.nullable(),
    boardIds: z.array(objectIdSchema).max(30).optional(),
    classIds: z.array(objectIdSchema).max(30),
    batches: teacherBatches,
    durationMinutes: z.number().int().min(1).max(600),
    settings: z.object(settingsShape).partial(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const setMockExamPaperSchema = paperMarking.extend({
 curriculumTargets: curriculumTargetsInput,
  sections: z
    .array(
      sectionSettings.extend({
        id: objectIdSchema.optional(),
        questions: z
          .array(
            z.object({
              questionId: objectIdSchema,
              source: z.enum(['private', 'global']).optional(),
              marks: marksValue.optional(),
              negativeMarks: marksValue.optional(),
            }),
          )
          .max(MAX_SECTION_QUESTIONS),
      }),
    )
    .min(1, 'A paper needs at least one section')
    .max(20),
});

export const mockResultsQuerySchema = paginationQuerySchema.extend({
  batch: z.string().trim().min(1).max(50).optional(),
  search: z.string().trim().max(120).optional(),
});

export const mockResultsExportQuerySchema = mockResultsQuerySchema.pick({ batch: true }).required();

export const listMockExamsQuerySchema = withDateRange(
  paginationQuerySchema.extend({
    sort: sortSchema([
      'title',
      'status',
      'scheduleStart',
      'scheduleEnd',
      'publishedAt',
      'createdAt',
      'updatedAt',
      'landingOrder',
    ]).transform((sort) => sort?.replace(/\bschedule(?:Start|End)\b/g, 'publishedAt')),
    status: z.enum(Object.values(EXAM_STATUS)).optional(),
    subjectId: objectIdSchema.optional(),
    boardId: objectIdSchema.optional(),
    classId: objectIdSchema.optional(),
    listedOnLanding: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => (value === undefined ? undefined : value === 'true')),
    search: z.string().trim().max(200).optional(),
  }),
  DATE_FIELDS.mocks,
);

export const landingVisibilitySchema = z.object({
  listedOnLanding: z.boolean(),
  landingOrder: z.number().int().min(0).max(10_000).optional(),
});
