import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/**
 * Student opted into a published mock exam. One click enrol — no staff approval.
 * Enrolment is once; the student may start / retake the mock many times afterward.
 */
const mockExamEnrolmentSchema = new Schema(
  {
    mockExamId: { type: Schema.Types.ObjectId, ref: 'MockExam', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    enrolledAt: { type: Date, default: Date.now },
  },
  baseSchemaOptions,
);

toJsonPlugin(mockExamEnrolmentSchema);

mockExamEnrolmentSchema.index({ organisationId: 1, mockExamId: 1, studentId: 1 }, { unique: true });
mockExamEnrolmentSchema.index({ organisationId: 1, studentId: 1, enrolledAt: -1 });

export const MockExamEnrolment = tenantModel('MockExamEnrolment', mockExamEnrolmentSchema);
