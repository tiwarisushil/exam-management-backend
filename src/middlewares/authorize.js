import { ROLES } from '#config/constants.js';
import { roleHasAnyPermission, roleHasPermission } from '#config/permissions.js';
import { ApiError } from '#utils/api-error.js';

/** Caller must hold every listed permission. */
export function requirePermissions(...permissions) {
  const required = permissions.flat();

  return function checkPermissions(req, _res, next) {
    if (!req.user) return next(ApiError.unauthorized());

    const missing = required.filter((permission) => !roleHasPermission(req.user.role, permission));

    if (missing.length > 0) {
      return next(
        ApiError.forbidden('Missing required permission', {
          details: { required, missing, role: req.user.role },
        }),
      );
    }
    return next();
  };
}

/** Caller must hold at least one of the listed permissions. */
export function requireAnyPermission(...permissions) {
  const required = permissions.flat();

  return function checkAnyPermission(req, _res, next) {
    if (!req.user) return next(ApiError.unauthorized());

    if (!roleHasAnyPermission(req.user.role, required)) {
      return next(
        ApiError.forbidden('Missing required permission', {
          details: { requiredAnyOf: required, role: req.user.role },
        }),
      );
    }
    return next();
  };
}

/** Teachers may only touch subjects assigned to them; admins are unrestricted. */
export function assertSubjectScope(user, subjectId) {
  if (user.role === ROLES.ADMIN) return;

  if (user.role !== ROLES.TEACHER) {
    throw ApiError.forbidden('Only teachers and admins can manage question content');
  }
  if (!user.subjects.map(String).includes(String(subjectId))) {
    throw ApiError.forbidden('Subject is not assigned to this teacher', {
      details: { subjectId: String(subjectId) },
    });
  }
}

/**
 * Ownership guard for "own resource, or a privileged reader" routes
 * (e.g. a student reading their own result vs. a moderator reading any).
 */
export function assertSelfOrPermission(user, ownerId, permission) {
  if (String(user.id) === String(ownerId)) return;
  if (roleHasPermission(user.role, permission)) return;

  throw ApiError.forbidden('Resource belongs to another user');
}
