import { bundleAccess, matchesProfile, scopedAccess } from '#modules/individuals/bundle-access.js';
import { ROLES } from '#config/constants.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { isExcludedFromPaper } from '#modules/exams/paper-audience.js';
import { ApiError } from '#utils/api-error.js';

export async function resolveMockClasses(learner, mocks) {
  if (
    learner.role !== ROLES.STUDENT ||
    !mocks.some(
      (mock) =>
        mock.organisationAudience?.classIds?.length || mock.organisationAudience?.batches?.length,
    )
  )
    return [];

  const memberships = [];
  if (learner.classes?.length) memberships.push({ _id: { $in: learner.classes } });
  if (learner.batch) memberships.push({ code: learner.batch });
  if (!memberships.length) return [];
  return SchoolClass.find({ isActive: true, $or: memberships }).select('code').lean();
}

export function mockAccess(mock, learner, classes, grants, bundleId) {
  if (isExcludedFromPaper(mock, learner._id)) return 'hidden';

  if (learner.role === ROLES.INDIVIDUAL && bundleId != null)
    return scopedAccess(grants?.get(String(mock._id)), bundleId);

  if (mock.ownerId) {
    return [ROLES.INDIVIDUAL, ROLES.STUDENT].includes(learner.role) &&
      String(mock.ownerId) === String(learner._id)
      ? 'available'
      : 'hidden';
  }

  if (learner.role === ROLES.STUDENT) {
    const { batches = [], classIds = [] } = mock.organisationAudience ?? {};
    if (!batches.length && !classIds.length) return 'available';
    return batches.includes(learner.batch) ||
      classes.some(
        (item) =>
          batches.includes(item.code) || classIds.some((id) => String(id) === String(item._id)),
      )
      ? 'available'
      : 'hidden';
  }
  if (learner.role !== ROLES.INDIVIDUAL) return 'hidden';

  const grant = grants?.get(String(mock._id));
  if (grant?.owned || grant?.freeBundles?.size) return 'available';
  if (!matchesProfile(mock.eligibility, learner)) return 'hidden';
  if (mock.planIds?.some((id) => String(id) === String(learner.individualPlanId)))
    return 'available';
  if (grant?.trialBundleId) return 'trial';
  if (grant || mock.bundleOnly) return 'bundle_required';
  return mock.planIds?.length ? 'plan_required' : 'available';
}

export async function assertMockAccess(mock, learner, preferredBundleId) {
  const classes = await resolveMockClasses(learner, [mock]);
  const grants = await bundleAccess(learner, [mock]);
  const access = mockAccess(mock, learner, classes, grants, preferredBundleId);
  const grant = grants.get(String(mock._id));
  if (access === 'trial') return { trialBundleId: preferredBundleId ?? grant.trialBundleId };
  if (access === 'available' && (grant?.owned || grant?.freeBundles?.size))
    return { bundleId: preferredBundleId ?? grant.bundleId };
  if (access === 'bundle_required')
    throw ApiError.forbidden('Purchase a bundle to unlock this test', {
      code: 'MOCK_BUNDLE_REQUIRED',
    });
  if (access === 'hidden') throw ApiError.notFound('Mock exam not found');
  if (access === 'plan_required') {
    throw ApiError.forbidden('This mock requires an eligible plan', { code: 'MOCK_PLAN_REQUIRED' });
  }
  return {};
}
