import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

const subjectSchema = new Schema(
  {
    code: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      maxlength: 20,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(subjectSchema);
subjectSchema.plugin(softDeletePlugin);

subjectSchema.index({ organisationId: 1, code: 1 }, { unique: true });

subjectSchema.index({ organisationId: 1, isActive: 1 });

export const Subject = tenantModel('Subject', subjectSchema);
