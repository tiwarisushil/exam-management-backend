import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { z } from 'zod';

import { QUESTION_TYPES, QUESTION_TYPE_VALUES } from '#config/constants.js';
import { MAX_STEM_IMAGES } from '#modules/media/media.schema.js';
import { mediaItemSchema } from '#modules/media/media.validation.js';
import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { objectIdSchema } from '#utils/validators.js';

export { idParamSchema } from '#utils/validators.js';

/**
 * Text, an image (diagram, structural formula), or both. "Neither" is
 * rejected in question.rules.js so the error names the exact option.
 */
const optionSchema = z.object({
  key: z.string().trim().min(1).max(16),
  // Inline rich text (bold, italic, sub/superscript for formulas such as H₂O or x²).
  text: z.string().trim().max(4000).default(''),
  image: mediaItemSchema.optional(),
});

export const difficultySchema = z.enum(['easy', 'medium', 'hard']);
const explanationSchema = z
  .object({
    text: z.string().trim().max(4000).optional(),
    html: z.string().trim().max(20_000).optional(),
    media: z.array(mediaItemSchema).max(1).optional(),
  })
  .nullable();

/** Marks are not part of a bank question; they are set per exam paper. */
const classIdsSchema = z
  .array(objectIdSchema, { error: 'Choose at least one class' })
  .min(1, 'Choose at least one class')
  .max(30);
const boardIdsSchema = z
  .array(objectIdSchema, { error: 'Choose at least one board' })
  .min(1, 'Choose at least one board')
  .max(20);
const topicIdsSchema = z
  .array(objectIdSchema, { error: 'Choose at least one topic' })
  .min(1, 'Choose at least one topic')
  .max(30);

const baseQuestion = {
  subjectId: objectIdSchema,
  classIds: classIdsSchema,
  boardIds: boardIdsSchema,
  primaryTopicId: objectIdSchema.optional(),
  primarySubtopicId: objectIdSchema.nullable().optional(),
  topicIds: topicIdsSchema,
  stem: z.string().trim().max(20_000).default(''),
  media: z.array(mediaItemSchema).max(MAX_STEM_IMAGES).default([]),
  difficulty: difficultySchema,
  explanation: explanationSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
};

/**
 * One variant per question type, so `correctAnswer` is validated against the
 * shape documented in planning-and-docs/03. Whether the key references options
 * that exist is checked in question.rules.js.
 */
export const createQuestionSchema = z.discriminatedUnion('type', [
  z.object({
    ...baseQuestion,
    type: z.literal(QUESTION_TYPES.TRUE_FALSE),
    options: z.array(optionSchema).length(2),
    correctAnswer: z.boolean(),
  }),
  z.object({
    ...baseQuestion,
    type: z.literal(QUESTION_TYPES.MCQ_SINGLE),
    optionsInImage: z.boolean().optional(),
    options: z.array(optionSchema).min(2).max(8),
    correctAnswer: z.string().trim().min(1),
  }),
  z.object({
    ...baseQuestion,
    type: z.literal(QUESTION_TYPES.MCQ_MULTI),
    options: z.array(optionSchema).min(2).max(8),
    correctAnswer: z.array(z.string().trim().min(1)).min(1).max(8),
  }),
  z.object({
    ...baseQuestion,
    type: z.literal(QUESTION_TYPES.FILL_BLANK),
    correctAnswer: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
  }),
]);

/**
 * `type` and `subjectId` are immutable: changing either would invalidate the
 * stored answer key or move the question out of its author's scope. Create a
 * new question instead.
 */
export const updateQuestionSchema = z
  .object({
    classIds: classIdsSchema,
    boardIds: boardIdsSchema,
    primaryTopicId: objectIdSchema.optional(),
    primarySubtopicId: objectIdSchema.nullable().optional(),
    topicIds: topicIdsSchema,
    stem: z.string().trim().max(20_000),
    media: z.array(mediaItemSchema).max(MAX_STEM_IMAGES),
    options: z.array(optionSchema).min(2).max(8),
    optionsInImage: z.boolean(),
    correctAnswer: z.union([
      z.boolean(),
      z.string().trim().min(1),
      z.array(z.string().trim().min(1).max(200)).min(1).max(10),
    ]),
    difficulty: difficultySchema,
    explanation: explanationSchema,
    tags: z.array(z.string().trim().min(1).max(40)).max(20),
    isActive: z.boolean(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

const booleanQuery = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')
  .optional();

const questionIdsQuery = z
  .string()
  .max(749)
  .transform((value) => value.split(','))
  .pipe(z.array(objectIdSchema).min(1).max(30));

export const listQuestionsQuerySchema = withDateRange(
  paginationQuerySchema.extend({
    sort: sortSchema(['createdAt', 'updatedAt', 'difficulty', 'type']),
    subjectId: objectIdSchema.optional(),
    boardId: objectIdSchema.optional(),
    boardIds: questionIdsQuery.optional(),
    classId: objectIdSchema.optional(),
    topicId: objectIdSchema.optional(),
    type: z.enum(QUESTION_TYPE_VALUES).optional(),
    difficulty: difficultySchema.optional(),
    tag: z.string().trim().max(40).optional(),
    isActive: booleanQuery,
    unclassified: booleanQuery,
    onlyMine: booleanQuery,
    aiGenerated: booleanQuery,
    hasImages: booleanQuery,
    search: z.string().trim().max(200).optional(),
  }),
  DATE_FIELDS.questions,
);

export const listCombinedQuestionsQuerySchema = listQuestionsQuerySchema.safeExtend({
  localSubjectIds: questionIdsQuery.optional(),
  localClassIds: questionIdsQuery.optional(),
  globalBoardIds: z.union([questionIdsQuery, z.literal('none').transform(() => [])]).optional(),
});

export const questionStatsQuerySchema = z.object({
  subjectId: objectIdSchema.optional(),
  onlyMine: booleanQuery,
});
