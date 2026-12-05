import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

/**
 * Admin-defined examination boards ("CBSE", "ISC", "State Board"). Subjects
 * are one pool shared by every board; each question is tagged with the boards
 * it suits, so the question bank can be segregated by board. Archived, never
 * deleted: questions keep referencing them.
 */
const boardSchema = new Schema(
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

toJsonPlugin(boardSchema);
boardSchema.plugin(softDeletePlugin);

boardSchema.index({ organisationId: 1, code: 1 }, { unique: true });

boardSchema.index({ organisationId: 1, order: 1 });
boardSchema.index({ organisationId: 1, isActive: 1 });

export const Board = tenantModel('Board', boardSchema);
