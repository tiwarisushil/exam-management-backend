import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { APPLICATION_STATUS } from '#config/constants.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/**
 * Student request to sit a scheduled exam that has applicationsOpen.
 * Approving creates an ExamAssignment for that student.
 */
const examApplicationSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: {
      type: String,
      enum: Object.values(APPLICATION_STATUS),
      default: APPLICATION_STATUS.PENDING,
    },
    note: { type: String, trim: true, maxlength: 500 },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    reviewNote: { type: String, trim: true, maxlength: 500 },
  },
  baseSchemaOptions,
);

toJsonPlugin(examApplicationSchema);

examApplicationSchema.index({ organisationId: 1, examId: 1, studentId: 1 }, { unique: true });
examApplicationSchema.index({ organisationId: 1, studentId: 1, status: 1 });

examApplicationSchema.index({ organisationId: 1, status: 1 });

export const ExamApplication = tenantModel('ExamApplication', examApplicationSchema);
