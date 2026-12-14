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
  graceSeconds: z.number().int().min(0).max(600),
  allowReview: z.boolean(),
};

const marksValue = z.number().min(0).max(100);

const windowRefinement = [
  (value) => !value.scheduleStart || !value.scheduleEnd || value.scheduleEnd > value.scheduleStart,
  { path: ['scheduleEnd'], message: 'End must be after the start' },
];

export const createExamSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    accessMode: z.enum(['platform', 'direct_link']).default('platform'),
    description: examInstructionsSchema.optional(),
    subjectIds: z.array(objectIdSchema).min(1, 'Pick at least one subject').max(20),
    subjectQuestionTargets: subjectQuestionTargetsInput,
    boardId: objectIdSchema.nullable().optional(),
    boardIds: z.array(objectIdSchema).max(30).optional(),
    classIds: z.array(objectIdSchema).max(30).default([]),
    scheduleStart: z.coerce.date(),
    scheduleEnd: z.coerce.date(),
    durationMinutes: z.number().int().min(1).max(600),
    settings: z.object(settingsShape).partial().default({}),
    markingScheme: z.enum([MARKING_SCHEMES.PAPER, MARKING_SCHEMES.SECTION]).optional(),
    marksPerQuestion: marksValue.optional(),
    negativeMarksPerQuestion: marksValue.optional(),
    sections: z.array(z.object({
      title: z.string().trim().min(1).max(120),
      marksPerQuestion: marksValue.optional(),
      negativeMarksPerQuestion: marksValue.optional(),
      questions: z.array(z.never()).max(0).default([]),
    })).min(1).max(20).optional(),
  })
  .refine(...windowRefinement);

export const updateExamSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    accessMode: z.enum(['platform', 'direct_link']),
    description: examInstructionsSchema,
    subjectIds: z.array(objectIdSchema).min(1).max(20),
    subjectQuestionTargets: subjectQuestionTargetsInput,
    boardId: objectIdSchema.nullable(),
    boardIds: z.array(objectIdSchema).max(30).optional(),
    classIds: z.array(objectIdSchema).max(30),
    scheduleStart: z.coerce.date(),
    scheduleEnd: z.coerce.date(),
    durationMinutes: z.number().int().min(1).max(600),
    settings: z.object(settingsShape).partial(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update')
  .refine(...windowRefinement);

/**
 * The paper: ordered sections, each with ordered questions. Which marks fields
 * are required depends on `markingScheme` (checked in marking.js, so errors
 * can name the exact section or question):
 *   section  -> marksPerQuestion / negativeMarksPerQuestion on each section
 *   question -> marks / negativeMarks on each question
 */
export const setExamPaperSchema = z.object({
  markingScheme: z.enum([MARKING_SCHEMES.PAPER, MARKING_SCHEMES.SECTION]),
  marksPerQuestion: marksValue.optional(),
  negativeMarksPerQuestion: marksValue.optional(),
  sections: z
    .array(
      z.object({
        id: objectIdSchema.optional(),
        title: z.string().trim().min(1, 'Name the section').max(120),
        instructions: z.string().trim().max(1000).optional(),
        marksPerQuestion: marksValue.optional(),
        negativeMarksPerQuestion: marksValue.optional(),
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
export const setExamAssignmentsSchema = z.object({
  studentIds: z.array(objectIdSchema).max(20_000).default([]),
  batches: z.array(z.string().trim().min(1).max(50)).max(200).default([]),
  excludedStudentIds: z.array(objectIdSchema).max(20_000).optional(),
});

export const listExamsQuerySchema = withDateRange(
  paginationQuerySchema.extend({
    sort: sortSchema(['title', 'status', 'scheduleStart', 'scheduleEnd', 'createdAt', 'updatedAt']),
    status: z.enum(Object.values(EXAM_STATUS)).optional(),
    subjectId: objectIdSchema.optional(),
    classId: objectIdSchema.optional(),
    boardId: objectIdSchema.optional(),
    search: z.string().trim().max(200).optional(),
  }),
  DATE_FIELDS.exams,
);
