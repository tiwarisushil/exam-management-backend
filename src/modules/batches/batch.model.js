import { Schema } from 'mongoose';

import { tenantModel } from '#modules/organisations/tenant-model.js';
import { baseSchemaOptions } from '#utils/mongoose-plugins.js';

const schema = new Schema(
  {
    name: { type: String, trim: true, required: true, maxlength: 50 },
    revision: { type: Number, default: 0 },
    classIds: [{ type: Schema.Types.ObjectId, ref: 'SchoolClass' }],
  },
  baseSchemaOptions,
);

schema.index({ organisationId: 1, name: 1 }, { unique: true });

export const Batch = tenantModel('Batch', schema);
