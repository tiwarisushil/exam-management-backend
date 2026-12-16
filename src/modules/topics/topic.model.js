import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

/**
 * Chapter / curriculum topic within a subject (e.g. "Quadratic equations" under MATH).
 * Questions may carry several topics; the bank can filter by them.
 */
const topicSchema = new Schema(
  {
    subjectId: { type: Schema.Types.ObjectId, ref: 'Subject', required: true },
    parentId: { type: Schema.Types.ObjectId, ref: 'Topic', immutable: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  baseSchemaOptions,
);

toJsonPlugin(topicSchema);
topicSchema.plugin(softDeletePlugin);

// Name is unique per subject (including archived rows still in the collection).
topicSchema.index({ organisationId: 1, subjectId: 1, name: 1 }, { unique: true });
topicSchema.index({ organisationId: 1, parentId: 1, name: 1 });
topicSchema.index({ organisationId: 1, subjectId: 1, isActive: 1, name: 1 });

topicSchema.index({ organisationId: 1, isActive: 1 });
topicSchema.index({ organisationId: 1, createdBy: 1 });

export const Topic = tenantModel('Topic', topicSchema);
