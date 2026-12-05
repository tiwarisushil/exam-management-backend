import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

/**
 * Admin-defined audience levels: school classes ("Class 10") and competitive
 * exams ("JEE Main", "NEET") alike. Questions are tagged with classes, exams
 * target classes, and teachers are assigned to the classes they author for.
 * `order` sorts the catalog in a meaningful sequence rather than alphabetically.
 */
const schoolClassSchema = new Schema(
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
    order: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(schoolClassSchema);
schoolClassSchema.plugin(softDeletePlugin);

// "Class" is a reserved word in JavaScript, hence the model name.
schoolClassSchema.index({ organisationId: 1, code: 1 }, { unique: true });

schoolClassSchema.index({ organisationId: 1, order: 1 });
schoolClassSchema.index({ organisationId: 1, isActive: 1 });

export const SchoolClass = tenantModel('SchoolClass', schoolClassSchema, 'classes');
