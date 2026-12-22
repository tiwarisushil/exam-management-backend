import { randomUUID } from 'node:crypto';
import { Router, raw } from 'express';
import { Types } from 'mongoose';
import { config } from '#config/index.js';
import { savePaperThumbnail } from '#modules/media/s3-storage.js';
import { z } from 'zod';
import { ATTEMPT_STATUS, EXAM_STATUS, ROLES } from '#config/constants.js';
import { validate } from '#middlewares/validate.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { freeIndividualBundles } from './bundle-policy.js';
import { MockExam, managedMockFilter } from '#modules/mock-exams/mock-exam.model.js';
import { mockAccess } from '#modules/mock-exams/mock-exam-access.js';
import { Result } from '#modules/reports/result.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { sendCreated, sendSuccess } from '#utils/api-response.js';
import { idParamSchema, objectIdSchema } from '#utils/validators.js';
import { academicTargetFields, validateAcademicOptions } from './individual-curriculum.js';
import { attemptBundle, bundleAccess, eligibleBundle } from './bundle-access.js';
import {
  ExamCategory,
  MockTestBundle,
  BundlePurchase,
  isPreviewBundle,
  validPurchaseFilter,
} from './bundle.models.js';
import { checkout, verifyCheckout } from './bundle-payment.js';

export const bundleAdmin = Router();
export const bundleLearner = Router();
const params = idParamSchema;
const published = { ...managedMockFilter, status: EXAM_STATUS.PUBLISHED };
export const bundleInput = z.strictObject({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(5000).default(''),
  thumbnailUrl: z
    .union([
      z.literal(''),
      z
        .string()
        .url()
        .max(2048)
        .regex(/^https?:\/\//i),
    ])
    .default(''),
  categoryIds: z.array(objectIdSchema.toLowerCase()).max(100).optional(),
  ...academicTargetFields,
  amountMinor: z.number().int().min(0).max(100000000).default(0),
  tests: z
    .array(z.strictObject({ mockId: objectIdSchema.toLowerCase(), trial: z.boolean() }))
    .max(500)
    .default([]),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
});

const thumbnailLimit = config.media.thumbnails.maxFileBytes;
const parseBundle = [
  raw({ type: 'multipart/form-data', limit: thumbnailLimit + 128 * 1024 }),
  async (req, _res, next) => {
    if (!req.is('multipart/form-data')) return next();
    let fields;
    try {
      fields = await new Response(req.body, {
        headers: { 'Content-Type': req.get('Content-Type') },
      }).formData();
      req.body = JSON.parse(fields.get('bundle'));
    } catch {
      throw ApiError.badRequest('Invalid bundle upload form');
    }
    const file = fields.get('thumbnail');
    if (fields.getAll('thumbnail').length !== 1 || !file?.size || file.size > thumbnailLimit)
      throw ApiError.badRequest('Choose one non-empty thumbnail up to 5 MB');
    req.bundleThumbnail = Buffer.from(await file.arrayBuffer());
    next();
  },
];

async function save(req, res) {
  const data = req.body;
  if (data.categoryIds) {
    data.categoryIds = [...new Set(data.categoryIds)];
    if (
      (await ExamCategory.countDocuments({ _id: { $in: data.categoryIds } })) !==
      data.categoryIds.length
    )
      throw ApiError.badRequest('Choose existing exam categories');
  }
  const ids = data.tests.map((t) => t.mockId);
  if (new Set(ids).size !== ids.length) throw ApiError.badRequest('Select each mock only once');
  if (
    data.status === 'published' &&
    (!data.tests.some((t) => t.trial) ||
      !data.tests.some((t) => !t.trial) ||
      data.amountMinor < 100)
  )
    throw ApiError.badRequest('Include a trial, a paid test and a price of at least INR 1');
  if (data.status !== 'archived') {
    await validateAcademicOptions(data, true);
    if ((await MockExam.countDocuments({ ...published, _id: { $in: ids } })) !== ids.length)
      throw ApiError.badRequest('Choose published platform tests only');
  }
  const protectedIds = data.status === 'published' ? ids : [];
  const id = req.params.id ?? new Types.ObjectId();
  if (req.bundleThumbnail) {
    if (req.params.id && !(await MockTestBundle.exists({ _id: id })))
      throw ApiError.notFound('Bundle not found');
    data.thumbnailUrl = await savePaperThumbnail(req.bundleThumbnail, id);
  }
  if (!req.params.id)
    return sendCreated(res, await MockTestBundle.create({ ...data, _id: id, protectedIds }));
  const updated = await MockTestBundle.findByIdAndUpdate(
    req.params.id,
    {
      $set: { ...data, boardIds: data.boardIds ?? [], classIds: data.classIds ?? [] },
      $addToSet: { protectedIds: { $each: protectedIds } },
    },
    { new: true },
  );
  if (!updated) throw ApiError.notFound('Bundle not found');
  return sendSuccess(res, updated);
}
bundleAdmin.post('/', parseBundle, validate({ body: bundleInput }), save);
bundleAdmin.patch('/:id', parseBundle, validate({ params, body: bundleInput }), save);
bundleAdmin.get('/', async (req, res) => {
  const [categories, bundles, mocks] = await Promise.all([
    ExamCategory.find()
      .select('name subtitle icon position active')
      .sort({ position: 1, name: 1 })
      .lean(),
    MockTestBundle.find().sort({ updatedAt: -1 }).lean(),
    MockExam.find(published).select('title durationMinutes').sort({ title: 1 }).lean(),
  ]);
  return sendSuccess(res, { bundles, mocks, categories });
});

bundleAdmin.get('/sales', async (req, res) => {
  const [transactions, trials] = await Promise.all([
    BundlePurchase.find({ status: 'paid', simulated: { $ne: true } })
      .sort({ paidAt: -1 })
      .select('studentId bundleId name amountMinor paidAt paymentId')
      .lean(),
    ExamAttempt.aggregate([
      { $match: { trialBundleId: { $exists: true } } },
      {
        $group: {
          _id: { bundle: '$trialBundleId', student: '$studentId' },
          first: { $min: '$startAt' },
        },
      },
    ]),
  ]);
  const students = await User.find({ _id: { $in: transactions.map((p) => p.studentId) } })
    .select('fullName email')
    .lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  const stats = {};
  function metrics(id) {
    return (stats[id] ??= { participants: 0, purchases: 0, revenue: 0, converted: 0 });
  }
  const started = new Map();
  for (const row of trials) {
    metrics(row._id.bundle).participants++;
    started.set(row._id.bundle + ':' + row._id.student, row.first);
  }
  for (const p of transactions) {
    const m = metrics(p.bundleId);
    m.purchases++;
    m.revenue += p.amountMinor;
    if (started.get(p.bundleId + ':' + p.studentId) <= p.paidAt) m.converted++;
    p.learner = byId.get(String(p.studentId));
  }
  return sendSuccess(res, { stats, transactions });
});

async function loadLearner(studentId) {
  const learner = await User.findOne({
    _id: studentId,
    role: ROLES.INDIVIDUAL,
    status: USER_STATUS.ACTIVE,
  })
    .select('academicProfile role individualPlanId')
    .lean();
  if (!learner) throw ApiError.forbidden();
  return learner;
}
async function loadPapers(ids) {
  const papers = await MockExam.find({ ...published, _id: { $in: ids } })
    .select(
      'title thumbnailUrl durationMinutes status eligibility excludedStudentIds planIds bundleOnly',
    )
    .lean();
  return new Map(papers.map((p) => [String(p._id), p]));
}

async function catalog(studentId, id, ownedOnly) {
  const learner = await loadLearner(studentId);
  const free = freeIndividualBundles();
  const payments = await BundlePurchase.find({
    ...validPurchaseFilter,
    studentId,
    status: ownedOnly || free ? 'paid' : { $in: ['pending', 'paid'] },
    ...(id && { bundleId: id }),
  }).lean();
  const pending = new Map(
    payments.filter((p) => p.status === 'pending').map((p) => [String(p.bundleId), p]),
  );
  const owned = new Map(
    payments.filter((p) => p.status === 'paid').map((p) => [String(p.bundleId), p]),
  );
  const bundles = await MockTestBundle.find({
    ...(id && { _id: id }),
    $or: [
      { _id: { $in: [...owned.keys()] } },
      ...(free || !ownedOnly ? [{ status: 'published' }] : []),
    ],
  })
    .sort({ createdAt: -1 })
    .lean();
  const ids = [
    ...payments.flatMap((p) => p.testIds),
    ...bundles.flatMap((b) => b.tests.map((t) => t.mockId)),
  ];
  const categories = await ExamCategory.find({
    active: true,
    _id: { $in: bundles.flatMap((b) => b.categoryIds ?? []) },
  })
    .select('name icon')
    .sort({ position: 1, name: 1 })
    .lean();
  const papers = await loadPapers(ids);
  const [grants, attempts] = await Promise.all([
    bundleAccess(learner, [...papers.values()]),
    ExamAttempt.find({ studentId, mockExamId: { $in: ids } })
      .select('mockExamId bundleId trialBundleId status startAt score maxScore')
      .sort({ startAt: -1 })
      .lean(),
  ]);
  const latest = new Map(),
    finished = new Map();
  for (const a of attempts) {
    const origin = attemptBundle(a, grants.get(String(a.mockExamId)));
    if (!origin) continue;
    const key = origin + ':' + a.mockExamId;
    if (!latest.has(key)) latest.set(key, a);
    if (a.status !== ATTEMPT_STATUS.IN_PROGRESS && !finished.has(key)) finished.set(key, a);
  }
  const visible = new Set(
    (
      await Result.distinct('attemptId', {
        attemptId: { $in: [...finished.values()].map((a) => a._id) },
        isPublished: true,
      })
    ).map(String),
  );
  const rows = [];
  for (const b of bundles) {
    const sale = owned.get(String(b._id));
    if (!sale && !eligibleBundle(b, learner, papers)) continue;
    const order = sale ?? pending.get(String(b._id));
    const tests = order
      ? order.testIds.map((mockId) => ({
          mockId,
          trial: !sale && b.tests.some((t) => t.trial && String(t.mockId) === String(mockId)),
        }))
      : b.tests;
    if (order && !sale && !eligibleBundle({ ...b, tests }, learner, papers)) continue;
    rows.push({
      preview: isPreviewBundle(b._id),
      id: b._id,
      categories: categories
        .filter((c) => b.categoryIds?.some((id) => String(id) === String(c._id)))
        .map((c) => ({ id: c._id, name: c.name, icon: c.icon })),
      pending: !!order && !sale,
      name: order?.name ?? b.name,
      thumbnailUrl: b.thumbnailUrl,
      description: b.description,
      amountMinor: free ? 0 : (order?.amountMinor ?? b.amountMinor),
      purchase: sale
        ? { simulated: sale.simulated, paidAt: sale.paidAt, paymentId: sale.paymentId }
        : null,
      tests: tests.map(({ mockId, trial }) => {
        const key = String(mockId),
          paper = papers.get(key),
          progressKey = b._id + ':' + key;
        const last = latest.get(progressKey);
        const done = finished.get(progressKey);
        const access = paper ? mockAccess(paper, learner, [], grants, String(b._id)) : 'hidden';
        return {
          mockId,
          title: paper?.title ?? 'Unavailable test',
          thumbnailUrl: paper?.thumbnailUrl,
          durationMinutes: paper?.durationMinutes,
          trial: !free && trial,
          access:
            access !== 'hidden' && last?.status === ATTEMPT_STATUS.IN_PROGRESS ? 'resume' : access,
          completed: !!done,
          attemptId: done?._id,
          ...(done &&
            visible.has(String(done._id)) && { score: done.score, maxScore: done.maxScore }),
        };
      }),
    });
  }
  return rows;
}
bundleLearner.get('/', async (req, res) => sendSuccess(res, await catalog(req.user.id)));
bundleLearner.get('/owned', async (req, res) =>
  sendSuccess(res, await catalog(req.user.id, null, true)),
);
bundleLearner.get('/:id', validate({ params }), async (req, res) => {
  const [row] = await catalog(req.user.id, req.params.id);
  if (!row) throw ApiError.notFound('Bundle unavailable');
  return sendSuccess(res, row);
});
bundleLearner.post('/:id/checkout', validate({ params }), async (req, res) => {
  const learner = await loadLearner(req.user.id);
  if (freeIndividualBundles()) throw ApiError.conflict('Bundles are free. Open the test directly.');
  const bundle = await MockTestBundle.findById(req.params.id).lean();
  if (
    !bundle ||
    !eligibleBundle(bundle, learner, await loadPapers(bundle.tests.map((t) => t.mockId)))
  )
    throw ApiError.notFound('Bundle unavailable');
  if (isPreviewBundle(bundle._id)) {
    if (req.body?.simulate !== true)
      throw ApiError.badRequest('Confirm the simulated purchase first');
    const filter = { bundleId: bundle._id, studentId: learner._id };
    if (!(await BundlePurchase.exists(filter))) {
      try {
        await BundlePurchase.create({
          ...filter,
          name: bundle.name,
          amountMinor: bundle.amountMinor,
          testIds: bundle.tests.map((t) => t.mockId),
          status: 'paid',
          simulated: true,
          paidAt: new Date(),
          paymentId: 'preview_' + randomUUID(),
          orderId: 'preview_' + randomUUID(),
        });
      } catch (error) {
        if (error.code !== 11000 || !(await BundlePurchase.exists({ ...filter, status: 'paid' })))
          throw error;
      }
    }
    if (!(await BundlePurchase.exists({ ...filter, status: 'paid' })))
      throw ApiError.conflict('An order is pending');
    return sendSuccess(res, { simulated: true, status: 'paid' });
  }
  if (req.body?.simulate) throw ApiError.forbidden('Simulated checkout is unavailable');
  return sendSuccess(res, await checkout(req.user.id, bundle));
});
bundleLearner.post(
  '/:id/verify',
  validate({
    params,
    body: z.object({
      razorpay_order_id: z.string().regex(/^order_[a-zA-Z0-9]+$/),
      razorpay_payment_id: z.string().regex(/^pay_[a-zA-Z0-9]+$/),
      razorpay_signature: z.string().max(128),
    }),
  }),
  async (req, res) => sendSuccess(res, await verifyCheckout(req.user.id, req.params.id, req.body)),
);
