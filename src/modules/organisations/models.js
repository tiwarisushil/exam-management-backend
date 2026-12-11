import { Schema, model } from 'mongoose';
import { tenantModel } from './tenant-model.js';

const price = new Schema(
  {
    effectiveMonth: { type: String, required: true },
    currency: { type: String, required: true },
    externalSettlement: Boolean,
    studentRate: { type: Number, required: true },
    examRate: { type: Number, required: true },
  },
  { _id: false },
);
const planFields = {
  name: { type: String, required: true },
  tier: { type: String, enum: ['basic', 'pro', 'custom'], required: true },
  studentLimit: { type: Number, default: null },
  examLimit: { type: Number, default: null },
  currency: { type: String, required: true },
  studentRate: { type: Number, required: true },
  examRate: { type: Number, required: true },
};
export const Plan = model(
  'Plan',
  new Schema(
    {
      ...planFields,
      name: { type: String, required: true, unique: true },
      available: { type: Boolean, default: true },
      audience: {
        type: String,
        enum: ['organisation', 'individual'],
        default: 'organisation',
        immutable: true,
      },
    },
    { timestamps: true },
  ),
);
const subscription = new Schema(
  {
    planId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    tier: { type: String, enum: ['basic', 'pro', 'custom'], required: true },
    studentLimit: { type: Number, default: null },
    examLimit: { type: Number, default: null },
    amountMinor: { type: Number, min: 0 },
    amountCurrency: String,
    priceInterval: { type: String, enum: ['monthly', 'yearly'] },
    expiresOn: String,
  },
  { _id: false },
);
const loginPage = new Schema(
  { title: String, message: String, panelColor: String, accentColor: String },
  { _id: false },
);

export const Organisation = model(
  'Organisation',
  new Schema(
    {
      slug: { type: String, required: true, immutable: true, unique: true },
      name: { type: String, required: true },
      themeColor: { type: String, default: '#ff9b60' },
      tagline: { type: String, default: '' },
      loginPage: { type: loginPage, default: undefined },
      logoUrl: { type: String, default: '' },
      enabled: { type: Boolean, default: true },
      subscription: { type: subscription, required: true },
      meterVersion: { type: Number, default: 0 },
    },
    { timestamps: true },
  ),
);
export const PlatformAdmin = model(
  'PlatformAdmin',
  new Schema({
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
  }),
);
const periodSchema = new Schema({
  month: { type: String, required: true },
  price,
  seats: Number,
  peakSeats: Number,
  exams: Number,
});
periodSchema.index({ organisationId: 1, month: 1 }, { unique: true });
export const BillingPeriod = tenantModel('BillingPeriod', periodSchema);
