import { curriculumTargetsInput } from '#modules/exams/blueprint.js';
import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { subjectQuestionTargetsInput } from '#modules/exams/subject-question-targets.js';
import { examInstructionsSchema } from '#modules/exams/exam-instructions.validation.js';
import { difficultySchema } from '#modules/questions/question.validation.js';
import { z } from 'zod';

import {
  EXAM_STATUS,
  MARKING_SCHEMES,
  MAX_PAPER_QUESTIONS,
  MAX_SECTION_QUESTIONS,
} from '#config/constants.js';
import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { objectIdSchema } from '#utils/validators.js';

export { idParamSchema } from '#utils/validators.js';

const settingsShape = {
  cameraEnabled: z.boolean(),
  shuffleQuestions: z.boolean(),
  shuffleOptions: z.boolean(),
  graceSeconds: z.number().int().min(0).max(600),
  allowReview: z.boolean(),
};

const marksValue = z.number().min(0).max(100);
export const sectionQuestionLimitInput = z
  .number()
  .int()
  .min(1)
  .max(MAX_SECTION_QUESTIONS)
  .optional();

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
    sections: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(120),
          questionLimit: sectionQuestionLimitInput,
          marksPerQuestion: marksValue.optional(),
          negativeMarksPerQuestion: marksValue.optional(),
          questions: z.array(z.never()).max(0).default([]),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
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
  curriculumTargets: curriculumTargetsInput,
  markingScheme: z.enum([MARKING_SCHEMES.PAPER, MARKING_SCHEMES.SECTION]),
  marksPerQuestion: marksValue.optional(),
  negativeMarksPerQuestion: marksValue.optional(),
  sections: z
    .array(
      z.object({
        id: objectIdSchema.optional(),
        title: z.string().trim().min(1, 'Name the section').max(120),
        instructions: z.string().trim().max(1000).optional(),
        questionLimit: sectionQuestionLimitInput,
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
          .max(MAX_SECTION_QUESTIONS),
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

export const randomPaperTopicCountsSchema = z.object({
  source: z.enum(['private', 'global', 'all']).default('private'),
  difficulties: z.array(difficultySchema).max(difficultySchema.options.length),
  excludeLastExams: z.number().int().min(0).max(50).default(0),
  existingQuestionIds: z.array(objectIdSchema.toLowerCase()).max(10_000).optional(),
  globalQuestionIds: z.array(objectIdSchema.toLowerCase()).max(10_000).optional(),
});

export const blueprintSchema = randomPaperTopicCountsSchema
  .extend({
    curriculumTargets: curriculumTargetsInput,
    generate: z.boolean().default(false),
  })
  .refine(
    (x) =>
      x.source !== 'all' &&
      (x.curriculumTargets ?? []).reduce((s, t) => s + t.questionCount, 0) <=
        MAX_PAPER_QUESTIONS * 2,
    'Choose one bank and stay within paper limits',
  );
export const randomPaperQuestionsSchema = randomPaperTopicCountsSchema
  .extend({
    topicIds: z.array(objectIdSchema.toLowerCase()).min(1).max(1000),
    difficulties: randomPaperTopicCountsSchema.shape.difficulties.min(1),
    count: z.number().int().min(1).max(MAX_PAPER_QUESTIONS),
    subjectCounts: z
      .array(
        z.object({
          subjectId: objectIdSchema.toLowerCase(),
          count: z.number().int().min(1).max(MAX_PAPER_QUESTIONS),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    topicCounts: z
      .array(
        z.object({
          topicId: objectIdSchema.toLowerCase(),
          count: z.number().int().min(1).max(500),
        }),
      )
      .min(1)
      .max(500)
      .optional(),
    replaceQuestionIds: z.array(objectIdSchema.toLowerCase()).min(1).max(500).optional(),
    privateQuestionIds: z.array(objectIdSchema.toLowerCase()).max(10_000).optional(),
  })
  .refine(
    ({ count, subjectCounts, replaceQuestionIds }) =>
      (subjectCounts && !replaceQuestionIds) || count <= MAX_SECTION_QUESTIONS,
    {
      path: ['count'],
      message: `Only subject-based additions can draw more than ${MAX_SECTION_QUESTIONS} questions.`,
    },
  )
  .refine(
    ({ count, subjectCounts }) =>
      !subjectCounts ||
      (new Set(subjectCounts.map(({ subjectId }) => subjectId)).size === subjectCounts.length &&
        subjectCounts.reduce((sum, subject) => sum + subject.count, 0) === count),
    {
      path: ['subjectCounts'],
      message: 'Provide one count per subject. The counts must add up to the requested total.',
    },
  )
  .refine(
    ({ count, topicIds, subjectCounts, topicCounts, replaceQuestionIds }) =>
      !topicCounts ||
      (!subjectCounts &&
        !replaceQuestionIds &&
        new Set(topicCounts.map(({ topicId }) => topicId)).size === topicCounts.length &&
        new Set(topicIds).size === topicCounts.length &&
        topicCounts.every(({ topicId }) => topicIds.includes(topicId)) &&
        topicCounts.reduce((sum, topic) => sum + topic.count, 0) === count),
    {
      path: ['topicCounts'],
      message:
        'Provide one count per selected topic for additions. The counts must add up to the requested total.',
    },
  )
  .refine(({ source, topicCounts }) => source !== 'global' || Boolean(topicCounts), {
    path: ['topicCounts'],
    message: 'Provide a quantity for each selected topic.',
  })
  .refine(
    ({ source, topicCounts, subjectCounts, replaceQuestionIds }) =>
      source !== 'all' || (!replaceQuestionIds && Boolean(subjectCounts || topicCounts)),
    {
      path: ['subjectCounts'],
      message: 'Provide quantities for a combined draw.',
    },
  );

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
