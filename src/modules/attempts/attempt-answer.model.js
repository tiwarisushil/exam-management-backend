import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/**
 * Hot collection. One small document per (attempt, question) so autosave
 * flushes never rewrite a large document (docs/03, design rule 2).
 * Redis is the live source of truth; this is the durable catch-up store.
 */
const attemptAnswerSchema = new Schema(
  {
    attemptId: { type: Schema.Types.ObjectId, ref: 'ExamAttempt', required: true },
    /** Paper owner id — scheduled exam or mock exam. */
    examId: { type: Schema.Types.ObjectId, required: true },
    questionId: { type: Schema.Types.ObjectId, ref: 'Question', required: true },

    answer: { type: Schema.Types.Mixed, default: null },
    savedAt: { type: Date, required: true },
    version: { type: Number, default: 1 }, // optimistic concurrency on flush

    answered: Boolean,
    outcome: String,
    timeSpentSeconds: Number,
    awardedMarks: { type: Number },
    isCorrect: { type: Boolean },
  },
  baseSchemaOptions,
);

toJsonPlugin(attemptAnswerSchema);

// Candidate shard key: attemptId (docs/03).
attemptAnswerSchema.index({ organisationId: 1, attemptId: 1, questionId: 1 }, { unique: true });

attemptAnswerSchema.index({ organisationId: 1, examId: 1 });

export const AttemptAnswer = tenantModel('AttemptAnswer', attemptAnswerSchema);
