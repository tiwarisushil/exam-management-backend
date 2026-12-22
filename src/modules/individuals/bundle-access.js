import { freeIndividualBundles } from './bundle-policy.js';
import { MockExam, managedMockFilter } from '#modules/mock-exams/mock-exam.model.js';
import { ROLES, EXAM_STATUS } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { isExcludedFromPaper } from '#modules/exams/paper-audience.js';
import { BundlePurchase, MockTestBundle, validPurchaseFilter } from './bundle.models.js';

export function matchesProfile(target, learner) {
  const fields = ['class', 'board'].filter((key) => target?.[key + 'Ids']?.length);
  return (
    !fields.length ||
    fields.some((key) =>
      target[key + 'Ids'].some(
        (id) => String(id) === String(learner.academicProfile?.[key + 'Id']),
      ),
    )
  );
}
export function eligibleBundle(bundle, learner, papers) {
  return (
    bundle.status === 'published' &&
    matchesProfile(bundle, learner) &&
    bundle.tests.every(({ mockId }) => {
      const paper = papers.get(String(mockId));
      return (
        paper?.status === EXAM_STATUS.PUBLISHED &&
        !paper.ownerId &&
        !isExcludedFromPaper(paper, learner._id) &&
        matchesProfile(paper.eligibility, learner)
      );
    })
  );
}

async function relatedPapers(bundles) {
  const ids = bundles
    .filter((b) => b.status === 'published')
    .flatMap((b) => b.tests.map((t) => t.mockId));
  if (!ids.length) return new Map();
  const rows = await MockExam.find({
    ...managedMockFilter,
    status: EXAM_STATUS.PUBLISHED,
    _id: { $in: ids },
  })
    .select('status eligibility excludedStudentIds')
    .lean();
  return new Map(rows.map((row) => [String(row._id), row]));
}
export async function bundleAccess(learner, mocks) {
  const ids = mocks.filter((m) => !m.ownerId).map((m) => m._id);
  const access = new Map();
  if (learner.role !== ROLES.INDIVIDUAL || !ids.length) return access;
  const [bundles, owned, used] = await Promise.all([
    MockTestBundle.find({ protectedIds: { $in: ids } })
      .sort({ _id: 1 })
      .lean(),
    BundlePurchase.find({
      ...validPurchaseFilter,
      studentId: learner._id,
      status: 'paid',
      testIds: { $in: ids },
    })
      .select('bundleId testIds paidAt')
      .sort({ paidAt: 1, _id: 1 })
      .lean(),
    freeIndividualBundles()
      ? []
      : ExamAttempt.find({
          studentId: learner._id,
          trialBundleId: { $exists: true },
          mockExamId: { $in: ids },
        })
          .select('mockExamId status trialBundleId')
          .lean(),
  ]);
  const papers = await relatedPapers(bundles);
  const consumed = new Map(used.map((a) => [String(a.mockExamId), a]));
  for (const bundle of bundles) {
    for (const id of bundle.protectedIds) if (!access.has(String(id))) access.set(String(id), {});
    if (!eligibleBundle(bundle, learner, papers)) continue;
    for (const { mockId, trial } of bundle.tests) {
      const entry = access.get(String(mockId));
      entry.bundleId ??= bundle._id;
      if (freeIndividualBundles()) {
        (entry.freeBundles ??= new Set()).add(String(bundle._id));
        continue;
      }
      const previous = consumed.get(String(mockId));
      if (
        previous?.status === 'in_progress' &&
        String(previous.trialBundleId) === String(bundle._id)
      ) {
        entry.resumable = true;
        entry.bundleId = bundle._id;
      }
      if (trial && !previous) {
        (entry.trials ??= new Set()).add(String(bundle._id));
        entry.trialBundleId ??= bundle._id;
        entry.bundleId = entry.trialBundleId;
      }
    }
  }
  for (const sale of owned) {
    for (const id of sale.testIds) {
      const key = String(id);
      if (!access.get(key)?.owned)
        access.set(key, {
          trials: access.get(key)?.trials,
          freeBundles: access.get(key)?.freeBundles,
          owned: true,
          bundleId: sale.bundleId,
          paidAt: sale.paidAt,
          purchases: new Set(),
        });
      access.get(key).purchases.add(String(sale.bundleId));
    }
  }
  return access;
}

// Explicit bundle requests never fall back to another purchase, trial or legacy plan.
export function scopedAccess(grant, bundleId) {
  if (grant?.freeBundles?.has(bundleId) || grant?.purchases?.has(bundleId)) return 'available';
  if (grant?.trials?.has(bundleId)) return 'trial';
  return 'bundle_required';
}

export function attemptBundle(attempt, grant) {
  const explicit = attempt.bundleId ?? attempt.trialBundleId;
  if (explicit) return String(explicit);
  // Older paid attempts predate bundle tracking. Attribute them once, to the first purchase.
  if (grant?.owned && grant.paidAt <= attempt.startAt) return String(grant.bundleId);
}

function targetQuery(target) {
  const clauses = ['class', 'board']
    .filter((k) => target?.[k + 'Ids']?.length)
    .map((k) => ({ ['academicProfile.' + k + 'Id']: { $in: target[k + 'Ids'] } }));
  return clauses.length ? { $or: clauses } : {};
}
export async function individualAudience(mock) {
  const bundles = await MockTestBundle.find({ protectedIds: mock._id }).lean();
  const filter = { role: ROLES.INDIVIDUAL };
  const eligible = targetQuery(mock.eligibility);
  if (!bundles.length && !mock.bundleOnly)
    return {
      ...filter,
      ...eligible,
      ...(mock.planIds?.length ? { individualPlanId: { $in: mock.planIds } } : {}),
    };
  const buyers = await BundlePurchase.distinct('studentId', {
    ...validPurchaseFilter,
    testIds: mock._id,
    status: 'paid',
  });
  const grants = [{ _id: { $in: buyers } }];
  if (mock.planIds?.length)
    grants.push({ $and: [eligible, { individualPlanId: { $in: mock.planIds } }] });
  const trials = bundles.filter(
    (b) =>
      b.status === 'published' &&
      b.tests.some(
        (t) => (freeIndividualBundles() || t.trial) && String(t.mockId) === String(mock._id),
      ),
  );
  if (trials.length) {
    const used = freeIndividualBundles()
      ? []
      : await ExamAttempt.distinct('studentId', {
          mockExamId: mock._id,
          trialBundleId: { $exists: true },
        });
    const papers = await relatedPapers(trials);
    for (const trial of trials) {
      const tests = trial.tests.map((t) => papers.get(String(t.mockId)));
      if (tests.some((p) => !p)) continue;
      const excluded = tests
        .filter((p) => String(p._id) !== String(mock._id))
        .flatMap((p) => p.excludedStudentIds ?? []);
      grants.push({
        $and: [
          targetQuery(trial),
          ...tests.map((p) => targetQuery(p.eligibility)),
          { _id: { $nin: [...used, ...excluded] } },
        ],
      });
    }
  }
  return { ...filter, $or: grants };
}
