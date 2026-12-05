import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';

export const NOTIFICATION_TYPES = Object.freeze({
  RESULTS_PUBLISHED: 'results_published',
});

const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: {
      type: String,
      required: true,
      enum: Object.values(NOTIFICATION_TYPES),
    },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, required: true, trim: true, maxlength: 500 },
    link: { type: String, trim: true, maxlength: 300, default: '' },
    meta: { type: Schema.Types.Mixed, default: {} },
    readAt: { type: Date, default: null },
  },
  baseSchemaOptions,
);

toJsonPlugin(notificationSchema);
notificationSchema.index({ organisationId: 1, userId: 1, createdAt: -1 });
notificationSchema.index({ organisationId: 1, userId: 1, readAt: 1 });

notificationSchema.index({ organisationId: 1, type: 1 });
notificationSchema.index({ organisationId: 1, readAt: 1 });

export const Notification = tenantModel('Notification', notificationSchema);
