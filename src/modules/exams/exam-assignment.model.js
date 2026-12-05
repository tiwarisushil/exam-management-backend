import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/**
 * Who may attempt an exam: individual students and/or whole batches (docs/03).
 * Resolved at `start` time, so lookups must be index-only.
 */
const examAssignmentSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User' },
    batch: { type: String, trim: true },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(examAssignmentSchema);

examAssignmentSchema.index(
  { organisationId: 1, examId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { studentId: { $exists: true } } },
);
examAssignmentSchema.index(
  { organisationId: 1, examId: 1, batch: 1 },
  { unique: true, partialFilterExpression: { batch: { $exists: true } } },
);

examAssignmentSchema.pre('validate', function requireTarget(next) {
  if (!this.studentId && !this.batch) {
    this.invalidate('studentId', 'Provide either studentId or batch');
  }
  next();
});

export const ExamAssignment = tenantModel('ExamAssignment', examAssignmentSchema);
