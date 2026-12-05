import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { ATTEMPT_SOURCE } from '#config/constants.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/** Finalized scoring, written by the grading worker and read by reporting. */
const resultSchema = new Schema(
  {
    sourceType: {
      type: String,
      enum: Object.values(ATTEMPT_SOURCE),
      default: ATTEMPT_SOURCE.EXAM,
    },
    examId: { type: Schema.Types.ObjectId, ref: 'Exam' },
    mockExamId: { type: Schema.Types.ObjectId, ref: 'MockExam' },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    attemptId: { type: Schema.Types.ObjectId, ref: 'ExamAttempt', required: true },

    score: { type: Number, required: true, min: 0 },
    maxScore: { type: Number, required: true, min: 0 },
    correctCount: { type: Number, default: 0 },
    wrongCount: { type: Number, default: 0 },
    unansweredCount: { type: Number, default: 0 },

    /** Mock results publish immediately; scheduled exams wait for staff publish. */
    isPublished: { type: Boolean, default: false },
    publishedAt: { type: Date },
    gradedAt: { type: Date, required: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(resultSchema);

resultSchema.index(
  { organisationId: 1, examId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { examId: { $type: 'objectId' } } },
);
/** Non-unique: one result row per mock attempt when students retake. */
resultSchema.index({ organisationId: 1, mockExamId: 1, studentId: 1, gradedAt: -1 });
resultSchema.index({ organisationId: 1, examId: 1, score: -1 });
resultSchema.index({ organisationId: 1, mockExamId: 1, score: -1 });
resultSchema.index({ organisationId: 1, studentId: 1, gradedAt: -1 });

resultSchema.index({ organisationId: 1, attemptId: 1 }, { unique: true });

resultSchema.index({ organisationId: 1, sourceType: 1 });
resultSchema.index({ organisationId: 1, isPublished: 1 });

export const Result = tenantModel('Result', resultSchema);
