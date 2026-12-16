import { Schema, Types } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';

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
    thumbnailUrl: String,
    description: { type: String, trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true },
    organisationIds: { type: [Schema.Types.ObjectId], select: false, default: undefined },
    nameKey: { type: String, select: false },
    catalogSubjectId: { type: Schema.Types.ObjectId, select: false },
  },
  baseSchemaOptions,
);

toJsonPlugin(subjectSchema, { hide: ['organisationIds', 'nameKey', 'catalogSubjectId'] });
subjectSchema.plugin(softDeletePlugin);

subjectSchema.index({ organisationId: 1, code: 1 }, { unique: true });

subjectSchema.index({ organisationId: 1, isActive: 1 });
subjectSchema.index({ organisationIds: 1, isActive: 1 });
subjectSchema.index(
  { organisationId: 1, nameKey: 1 },
  {
    unique: true,
    partialFilterExpression: { nameKey: { $type: 'string' } },
  },
);

const platformId = new Types.ObjectId(PLATFORM_LEARNER_SCOPE);
export const Subject = tenantModel('Subject', subjectSchema, undefined, {
  readScope: (id) =>
    id.equals(platformId)
      ? { organisationId: id }
      : {
          $or: [
            { organisationId: id, catalogSubjectId: null },
            { organisationId: platformId, organisationIds: id, deletedAt: null },
          ],
        },
});
