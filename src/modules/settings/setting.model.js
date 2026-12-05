import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

/**
 * Key/value platform settings. One document per key keeps writes atomic per
 * setting and avoids a single hot "config" document.
 */
const settingSchema = new Schema(
  {
    key: { type: String, required: true, trim: true },
    value: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  baseSchemaOptions,
);

toJsonPlugin(settingSchema);

settingSchema.index({ organisationId: 1, key: 1 }, { unique: true });

export const Setting = tenantModel('Setting', settingSchema);
