import { ROLES } from '#config/constants.js';
import { permissionsForRole } from '#config/permissions.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { TEACHER_SELECTION, User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';

export async function getProfile(userId) {
  const user = await loadActiveUser(userId);

  return {
    ...user.toJSON(),
    permissions: permissionsForRole(user.role),
  };
}

export async function updateProfile(userId, payload) {
  const user = await loadActiveUser(userId);

  Object.assign(user, payload);
  await user.save();

  return { ...user.toJSON(), permissions: permissionsForRole(user.role) };
}

/**
 * Subjects the caller may author questions for. Teachers get their assigned
 * subjects; admins hold `question:write` everywhere, so they get the full
 * active catalog. Anyone else gets an empty list.
 */
export async function listMySubjects(user) {
  if (user.role === ROLES.ADMIN) {
    const subjects = await Subject.find({ isActive: true }).sort('code');
    return subjects.map((subject) => subject.toJSON());
  }

  if (user.role !== ROLES.TEACHER) return [];

  const subjects = await Subject.find({ _id: { $in: user.subjects } }).sort('code');
  return subjects.map((subject) => subject.toJSON());
}

async function loadActiveUser(userId) {
  const user = await User.findById(userId)
    .select(TEACHER_SELECTION)
    .populate('subjects', 'code name')
    .populate('classes', 'code name');

  if (!user) throw ApiError.unauthorized('Account no longer exists', { code: 'ACCOUNT_MISSING' });
  if (user.status !== USER_STATUS.ACTIVE) {
    throw ApiError.forbidden('Account is disabled', { code: 'ACCOUNT_DISABLED' });
  }
  return user;
}
