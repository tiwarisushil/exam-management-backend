import { Schema } from 'mongoose';
import { z } from 'zod';
import { MAX_PAPER_QUESTIONS } from '#config/constants.js';
import { ApiError } from '#utils/api-error.js';
import { objectIdSchema } from '#utils/validators.js';

const targetSchema = new Schema(
  {
    subjectId: { type: Schema.Types.ObjectId, required: true },
    count: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_PAPER_QUESTIONS,
      validate: Number.isInteger,
    },
  },
  { _id: false },
);

export const subjectQuestionTargetsField = { type: [targetSchema], default: undefined };

export const subjectQuestionTargetsInput = z
  .array(
    z.object({
      subjectId: objectIdSchema,
      count: z.number().int().min(1).max(MAX_PAPER_QUESTIONS),
    }),
  )
  .min(1)
  .max(20)
  .describe(
    'Provide one count for each selected subject, with no duplicates or extra subjects. The total must not exceed 10,000.',
  );

export function assertSubjectQuestionTargets(subjectIds, targets) {
  if (!targets) return;
  const selected = new Set(subjectIds.map(String));
  const planned = new Set(targets.map(({ subjectId }) => String(subjectId)));
  if (
    planned.size !== targets.length ||
    planned.size !== selected.size ||
    [...planned].some((id) => !selected.has(id))
  ) {
    throw ApiError.badRequest('Enter one question count for every selected subject', {
      code: 'INVALID_SUBJECT_QUESTION_TARGETS',
    });
  }
  if (targets.reduce((sum, { count }) => sum + count, 0) > MAX_PAPER_QUESTIONS) {
    throw ApiError.badRequest('A paper can have at most 10,000 questions', {
      code: 'INVALID_SUBJECT_QUESTION_TARGETS',
    });
  }
}

/** Applies across the whole paper, including questions copied from the global bank. */
export function subjectQuestionTargetCheck(targets, questions) {
  const counts = new Map();
  for (const { subjectId } of questions) {
    const id = String(subjectId?._id ?? subjectId);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return {
    code: 'SUBJECT_QUESTION_TARGETS',
    label: 'Question counts match the targets set in Details',
    passed:
      counts.size === targets.length &&
      targets.every(({ subjectId, count }) => counts.get(String(subjectId)) === count),
  };
}
