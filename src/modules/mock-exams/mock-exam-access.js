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

export function mockAccess(mock, learner, classes) {
  if (isExcludedFromPaper(mock, learner._id)) return 'hidden';

  if (mock.ownerId) {
    return [ROLES.INDIVIDUAL,ROLES.STUDENT].includes(learner.role) && String(mock.ownerId) === String(learner._id)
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

  const dimensions = ['class', 'board'];
  const targets = dimensions.filter((dimension) => mock.eligibility?.[dimension + 'Ids']?.length);
  if (
    targets.length &&
    !targets.some((dimension) =>
      mock.eligibility[dimension + 'Ids'].some(
        (id) => String(id) === String(learner.academicProfile?.[dimension + 'Id']),
      ),
    )
  )
    return 'hidden';

  if (
    mock.planIds?.length &&
    !mock.planIds.some((id) => String(id) === String(learner.individualPlanId))
  )
    return 'plan_required';

  return 'available';
}

export async function assertMockAccess(mock, learner) {
  const classes = await resolveMockClasses(learner, [mock]);
  const access = mockAccess(mock, learner, classes);
  if (access === 'hidden') throw ApiError.notFound('Mock exam not found');
  if (access === 'plan_required') {
    throw ApiError.forbidden('This mock requires an eligible plan', { code: 'MOCK_PLAN_REQUIRED' });
  }
}
