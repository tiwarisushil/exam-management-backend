import { organisationId } from '#modules/organisations/context.js';
import { permissionsForRole } from '#config/permissions.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { verifyAccessToken } from '#utils/jwt.js';

/**
 * Verifies the bearer access token and attaches the caller to req.user.
 * Claims follow planning-and-docs/02: userId, role, subjects[] (teachers).
 *
 * Use the current account role, status and subject assignments for authorization.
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

  const account = await User.findById(claims.sub).select('role subjects status').lean();
  if (!account || account.status !== USER_STATUS.ACTIVE || account.role !== claims.role) {
    return next(ApiError.forbidden('Account access has changed', { code: 'ACCOUNT_DISABLED' }));
  }
  req.user = {
    id: claims.sub,
    role: claims.role,
    subjects: (account.subjects ?? []).map(String),
    sessionId: claims.sid,
    permissions: permissionsForRole(claims.role),
  };

  return next();
}
