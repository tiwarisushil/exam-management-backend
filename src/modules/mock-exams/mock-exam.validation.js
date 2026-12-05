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

export const createMockExamSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: examInstructionsSchema.optional(),
  subjectIds: z.array(objectIdSchema).min(1, 'Pick at least one subject').max(20),
  classIds: z.array(objectIdSchema).max(30).default([]),
  durationMinutes: z.number().int().min(1).max(600),
  settings: z.object(settingsShape).partial().default({}),
});

export const updateMockExamSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    description: examInstructionsSchema,
    subjectIds: z.array(objectIdSchema).min(1).max(20),
    classIds: z.array(objectIdSchema).max(30),
    durationMinutes: z.number().int().min(1).max(600),
    settings: z.object(settingsShape).partial(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

const marksValue = z.number().min(0).max(100);

export const setMockExamPaperSchema = z.object({
  markingScheme: z.enum(Object.values(MARKING_SCHEMES)),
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

export const listMockExamsQuerySchema = paginationQuerySchema.extend({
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
  classId: objectIdSchema.optional(),
  listedOnLanding: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  search: z.string().trim().max(200).optional(),
});

export const landingVisibilitySchema = z.object({
  listedOnLanding: z.boolean(),
  landingOrder: z.number().int().min(0).max(10_000).optional(),
});
