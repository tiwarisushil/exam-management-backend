import { organisationId } from '#modules/organisations/context.js';
import { permissionsForRole } from '#config/permissions.js';
import { ROLES } from '#config/constants.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { verifyAccessToken } from '#utils/jwt.js';

/**
 * Verifies the bearer access token and attaches the caller to req.user.
 * Claims follow planning-and-docs/02: userId, role, subjects[] (teachers).
 *
 * Check current student status before authorising exam and workspace requests.
 */
export async function authenticate(req, _res, next) {
  // Already verified earlier in the stack (the rate limiter needs the user first).
  if (req.user) return next();

  const header = req.get('authorization');

  if (!header?.startsWith('Bearer ')) {
    return next(ApiError.unauthorized('Missing bearer token', { code: 'TOKEN_MISSING' }));
  }

  const claims = verifyAccessToken(header.slice('Bearer '.length).trim());

  if (!claims.sub || !claims.role || claims.organisationId !== String(organisationId())) {
    return next(ApiError.unauthorized('Malformed token claims', { code: 'TOKEN_INVALID' }));
  }

  if ([ROLES.STUDENT, ROLES.INDIVIDUAL].includes(claims.role)) {
    const active = await User.exists({
      _id: claims.sub,
      role: claims.role,
      status: USER_STATUS.ACTIVE,
    });
    if (!active) return next(ApiError.forbidden('Student account is disabled', { code: 'ACCOUNT_DISABLED' }));
  }

  req.user = {
    id: claims.sub,
    role: claims.role,
    subjects: claims.subjects ?? [],
    sessionId: claims.sid,
    permissions: permissionsForRole(claims.role),
  };

  return next();
}
