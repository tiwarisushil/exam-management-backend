import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { ATTEMPT_SOURCE, ATTEMPT_STATUS, INTEGRITY_WARNING_TYPES } from '#config/constants.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

const integrityLogSchema = new Schema(
  {
    type: {
      type: String,
      enum: Object.values(INTEGRITY_WARNING_TYPES),
      required: true,
    },
    warningNumber: { type: Number, required: true, min: 1 },
    at: { type: Date, required: true, default: Date.now },
    detail: { type: String, trim: true, maxlength: 200 },
    userAgent: { type: String, trim: true, maxlength: 300 },
  },
  { _id: false },
);

/** Scheduled exams: one attempt per student. Mocks: unlimited retakes. */
const examAttemptSchema = new Schema(
  {
    sourceType: {
      type: String,
      enum: Object.values(ATTEMPT_SOURCE),
      default: ATTEMPT_SOURCE.EXAM,
    },
    examId: { type: Schema.Types.ObjectId, ref: 'Exam' },
    bundleId: { type: Schema.Types.ObjectId },
    trialBundleId: { type: Schema.Types.ObjectId },
    mockExamId: { type: Schema.Types.ObjectId, ref: 'MockExam' },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    activeSeconds: { type: Map, of: Number },
    classIds: [Schema.Types.ObjectId],
    batchIds: [Schema.Types.ObjectId],
    analyticsAt: Date,
    snapshotVersion: { type: Number, required: true },

    status: {
      type: String,
      enum: Object.values(ATTEMPT_STATUS),
      default: ATTEMPT_STATUS.IN_PROGRESS,
    },

    startAt: { type: Date, required: true },
    serverEndAt: { type: Date, required: true },
    submittedAt: { type: Date },
    gradedAt: { type: Date },

    shuffleSeed: { type: String, required: true },
    score: { type: Number, min: 0 },
    maxScore: { type: Number, min: 0 },

    /** Leave-fullscreen / lockdown strikes for this student on this paper. */
    integrityWarningCount: { type: Number, default: 0, min: 0 },
    integrityLogs: { type: [integrityLogSchema], default: [] },
  },
  baseSchemaOptions,
);

toJsonPlugin(examAttemptSchema);

examAttemptSchema.index(
  { organisationId: 1, studentId: 1, mockExamId: 1 },
  { unique: true, partialFilterExpression: { trialBundleId: { $exists: true } } },
);
examAttemptSchema.index(
  { organisationId: 1, examId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { examId: { $type: 'objectId' } } },
);
/** Non-unique: students may retake the same mock many times. */
examAttemptSchema.index({ organisationId: 1, mockExamId: 1, studentId: 1, startAt: -1 });
examAttemptSchema.index({ organisationId: 1, examId: 1, status: 1 });
examAttemptSchema.index({ organisationId: 1, mockExamId: 1, status: 1 });

examAttemptSchema.pre('validate', function requireSource(next) {
  const isExam = this.sourceType === ATTEMPT_SOURCE.EXAM;
  if (isExam && !this.examId) this.invalidate('examId', 'examId is required for exam attempts');
  if (!isExam && !this.mockExamId) {
    this.invalidate('mockExamId', 'mockExamId is required for mock exam attempts');
  }
  next();
});

examAttemptSchema.index({ organisationId: 1, sourceType: 1 });
examAttemptSchema.index({ organisationId: 1, studentId: 1 });
examAttemptSchema.index({ organisationId: 1, status: 1 });
examAttemptSchema.index({ organisationId: 1, status: 1, serverEndAt: 1 });
examAttemptSchema.index({ organisationId: 1, status: 1, updatedAt: 1 });

export const ExamAttempt = tenantModel('ExamAttempt', examAttemptSchema);
