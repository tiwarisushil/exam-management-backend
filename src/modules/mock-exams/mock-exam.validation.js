import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { subjectQuestionTargetsInput } from '#modules/exams/subject-question-targets.js';
import { examInstructionsSchema } from '#modules/exams/exam-instructions.validation.js';
import { z } from 'zod';

import { EXAM_STATUS, MARKING_SCHEMES } from '#config/constants.js';
import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { objectIdSchema } from '#utils/validators.js';

export { idParamSchema } from '#utils/validators.js';

const settingsShape = {
  shuffleQuestions: z.boolean(),
  shuffleOptions: z.boolean(),
  allowReview: z.boolean(),
};

const marksValue = z.number().min(0).max(100);
const sectionSettings = z.object({
  title: z.string().trim().min(1, 'Name the section').max(120),
  instructions: z.string().trim().max(1000).optional(),
  marksPerQuestion: marksValue.optional(),
  negativeMarksPerQuestion: marksValue.optional(),
});
const paperMarking = z.object({
  markingScheme: z.enum([MARKING_SCHEMES.PAPER, MARKING_SCHEMES.SECTION]),
  marksPerQuestion: marksValue.optional(),
  negativeMarksPerQuestion: marksValue.optional(),
});

export const createMockExamSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: examInstructionsSchema.optional(),
  subjectIds: z.array(objectIdSchema).min(1, 'Pick at least one subject').max(20),
  subjectQuestionTargets: subjectQuestionTargetsInput,
  boardId: objectIdSchema.nullable().optional(),
  boardIds: z.array(objectIdSchema).max(30).optional(),
  classIds: z.array(objectIdSchema).max(30).default([]),
  durationMinutes: z.number().int().min(1).max(600),
  settings: z.object(settingsShape).partial().default({}),
  initialPaper: paperMarking
    .extend({
      sections: z.array(sectionSettings).min(1, 'A paper needs at least one section').max(20),
    })
    .optional(),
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
    durationMinutes: z.number().int().min(1).max(600),
    settings: z.object(settingsShape).partial(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const setMockExamPaperSchema = paperMarking.extend({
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
          .max(500),
      }),
    )
    .min(1, 'A paper needs at least one section')
    .max(20),
});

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
