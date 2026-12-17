import { Schema, model } from 'mongoose';
import { softDeletePlugin } from '#utils/soft-delete.js';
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
      monthlyAiQuestionLimit: { type: Number, min: 0, max: 1_000_000 },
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
    // Older organisations retain their plan snapshot until configured directly.
    planId: Schema.Types.ObjectId,
    name: String,
    tier: { type: String, enum: ['basic', 'pro', 'custom'] },
    studentLimit: { type: Number, default: null },
    examLimit: { type: Number, default: null },
    mockExamLimit: { type: Number, min: 0, default: null },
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
      monthlyAiQuestionLimit: { type: Number, default: null, min: 0 },
      learningThresholds: {
        strong: { type: Number, min: 0, max: 100 },
        proficient: { type: Number, min: 0, max: 100 },
        developing: { type: Number, min: 0, max: 100 },
        completion: { type: Number, min: 0, max: 100 },
        minQuestions: { type: Number, min: 1 },
        minPapers: { type: Number, min: 1 },
      },
      learningRelease: { type: Number, min: 1, max: 4, default: 3 },
      learningSkipThreshold: { type: Number, min: 1, max: 100, default: 30 },
      /** Default pass mark (percent of total marks) for papers without their own. */
      defaultPassPercent: { type: Number, min: 0, max: 100, default: 40 },
      generationQuotaVersion: { type: Number, default: 0, select: false },
    },
    { timestamps: true },
  ).plugin(softDeletePlugin, { platform: true }),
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
  mockExams: { type: Number, default: 0 },
});
periodSchema.index({ organisationId: 1, month: 1 }, { unique: true });
export const BillingPeriod = tenantModel('BillingPeriod', periodSchema);
