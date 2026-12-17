import { env } from '#config/env.js';
import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

const id = Schema.Types.ObjectId;
const bundle = new Schema(
  {
    name: { type: String, required: true },
    description: String,
    thumbnailUrl: String,
    categoryIds: [id],
    classIds: [id],
    boardIds: [id],
    amountMinor: Number,
    tests: [{ _id: false, mockId: { type: id, required: true }, trial: Boolean }],
    // Keep retired papers private even when removed from the latest edition.
    protectedIds: [id],
    status: { type: String, enum: ['draft', 'published', 'archived'], default: 'draft' },
  },
  { timestamps: true },
);
bundle.index({ organisationId: 1, protectedIds: 1 });

const category = new Schema(
  {
    name: { type: String, required: true },
    subtitle: String,
    icon: { type: String, default: 'exam' },
    position: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
category.index(
  { organisationId: 1, name: 1 },
  { unique: true, collation: { locale: 'en', strength: 2 } },
);

const purchase = new Schema(
  {
    studentId: { type: id, required: true },
    bundleId: { type: id, required: true },
    name: String,
    amountMinor: Number,
    testIds: [id],
    status: { type: String, enum: ['creating', 'pending', 'paid'], default: 'creating' },
    orderId: String,
    paymentId: String,
    simulated: Boolean,
    paidAt: Date,
  },
  { timestamps: true },
);
purchase.index({ organisationId: 1, studentId: 1, bundleId: 1 }, { unique: true });
purchase.index({ orderId: 1 }, { unique: true, sparse: true });
purchase.index({ paymentId: 1 }, { unique: true, sparse: true });
purchase.index({ organisationId: 1, testIds: 1, status: 1 });

// The opt-in database has an empty legacy applications collection and no free
// collection slots. Discriminators isolate both record types from legacy rows.
function registerModels() {
  const database = env.MONGO_URI.split('?')[0].split('/').at(-1);
  if (!env.BUNDLE_SHARED_DATABASE || env.BUNDLE_SHARED_DATABASE !== database) {
    return [
      tenantModel('MockTestBundle', bundle),
      tenantModel('BundlePurchase', purchase),
      tenantModel('ExamCategory', category),
    ];
  }
  const base = new Schema(
    { examId: { type: id, immutable: true, select: false } },
    { timestamps: true, discriminatorKey: 'bundleRecordType' },
  );
  // Keep the original application indexes. Use the bundle ID as the legacy exam key.
  base.index({ organisationId: 1, examId: 1, studentId: 1 }, { unique: true });
  base.index({ organisationId: 1, studentId: 1, status: 1 });
  base.index({ organisationId: 1, status: 1 });
  base.pre('validate', function () {
    if (this.isNew) this.examId = this.bundleId ?? this._id;
  });
  const records = tenantModel('BundleRecord', base, 'examapplications');
  return [
    records.discriminator('MockTestBundle', bundle),
    records.discriminator('BundlePurchase', purchase),
    records.discriminator('ExamCategory', category),
  ];
}
export const [MockTestBundle, BundlePurchase, ExamCategory] = registerModels();
const preview = env.NODE_ENV === 'development' ? env.BUNDLE_PREVIEW_ID : undefined;
export function isPreviewBundle(id) {
  return preview === 'all' || (preview !== undefined && String(id) === preview);
}

// Simulated orders grant access only while their preview is enabled.
export const validPurchaseFilter =
  preview === 'all'
    ? {}
    : preview
      ? { $or: [{ simulated: { $ne: true } }, { bundleId: preview }] }
      : { simulated: { $ne: true } };
