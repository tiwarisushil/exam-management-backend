import nodemailer from 'nodemailer';
import { individualResetEmail } from '#modules/individuals/individual-email.js';
import { INDIVIDUAL_SLUG } from '#modules/organisations/platform-scope.js';
import { organisationId } from '#modules/organisations/context.js';
import { config } from '#config/index.js';
import { permissionsForRole } from '#config/permissions.js';
import {
  getFailedAttempts,
  recordFailure,
  resetFailures,
  secondsUntilUnlock,
} from '#modules/auth/login-attempt.store.js';
import { consumeResetToken, issueResetToken } from '#modules/auth/password-reset.store.js';
import {
  listSessions,
  newSessionId,
  revokeAllSessions,
  revokeSession,
  saveSession,
} from '#modules/auth/refresh-session.store.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '#utils/jwt.js';
import { createLogger } from '#utils/logger.js';
import { hashPassword, verifyPassword } from '#utils/password.js';

const log = createLogger('auth');

/** Compared against when the email is unknown, so a miss takes as long as a wrong password. */
const DUMMY_HASH = hashPassword('not-a-real-password');

// Production recovery requires a configured mailbox. Development keeps the local preview.
export async function forgotPassword({ email }, slug) {
  const generic = {
    message: 'If an account exists for that email, a reset link is ready.',
  };
  const { smtpUrl, smtpFrom } = config.auth;
  if ((config.isProduction || smtpUrl || smtpFrom) && !(smtpUrl && smtpFrom)) {
    throw new ApiError(503, 'Password recovery is unavailable', { code: 'RECOVERY_UNAVAILABLE' });
  }

  const user = await User.findOne({ email }).select('email status');
  if (!user || user.status !== USER_STATUS.ACTIVE) return generic;

  const { token, expiresInSeconds } = await issueResetToken(user.id);
  const resetPath = `/${slug}/reset-password?token=${token}`;
  const resetUrl = `${config.auth.frontendUrl}${resetPath}`;
  if (smtpUrl) {
    try {
      const transport = nodemailer.createTransport({ url: smtpUrl, requireTLS: true });
      await transport.sendMail(
        slug === INDIVIDUAL_SLUG
          ? individualResetEmail({
              from: smtpFrom,
              to: user.email,
              resetUrl,
              minutes: expiresInSeconds / 60,
            })
          : {
              from: smtpFrom,
              to: user.email,
              subject: 'Reset your exam account password',
              text: `Open this link within ${expiresInSeconds / 60} minutes to reset your password:\n${resetUrl}`,
            },
      );
    } catch {
      // Mail errors may include message contents. Keep credentials out of logs.
      log.error({ userId: user.id }, 'Password recovery email delivery failed');
    }
    return generic;
  }

  return {
    ...generic,
    // Dev/test only — copy into /reset-password when email is not configured.
    resetToken: token,
    resetUrl,
    expiresInSeconds,
  };
}

export async function resetPassword({ token, newPassword }) {
  const userId = await consumeResetToken(token);
  if (!userId) {
    throw ApiError.badRequest('This reset link is invalid or has expired', {
      code: 'RESET_TOKEN_INVALID',
    });
  }

  const user = await User.findById(userId).select('+passwordHash');
  if (!user || user.status !== USER_STATUS.ACTIVE) {
    throw ApiError.badRequest('This reset link is invalid or has expired', {
      code: 'RESET_TOKEN_INVALID',
    });
  }

  if (await verifyPassword(newPassword, user.passwordHash)) {
    throw ApiError.badRequest('New password must differ from the current one', {
      code: 'PASSWORD_REUSED',
    });
  }

  user.passwordHash = await hashPassword(newPassword);
  await user.save();
  const revoked = await revokeAllSessions(userId);
  log.info({ userId, revoked }, 'Password reset via token');
  return { revoked };
}

export async function login({ email, password }, context = {}) {
  await assertNotLocked(email);
  const user = await User.findOne({ email }).select('+passwordHash');
  const passwordMatches = await verifyPassword(password, user?.passwordHash ?? (await DUMMY_HASH));

  // Identical error for unknown email and wrong password: no account enumeration.
  if (!user || !passwordMatches) {
    const attempts = await recordFailure(email);
    log.warn({ email, attempts, ip: context.ip }, 'Failed login');

    throw ApiError.unauthorized('Invalid email or password', {
      code: 'INVALID_CREDENTIALS',
      details: { attemptsRemaining: Math.max(config.auth.maxFailedLogins - attempts, 0) },
    });
  }

  if (user.status !== USER_STATUS.ACTIVE) {
    throw ApiError.forbidden('Account is disabled', { code: 'ACCOUNT_DISABLED' });
  }

  await resetFailures(email);

  return startSession(user, context);
}

export async function startSession(user, context) {
  const tokens = await issueTokens(user, context);
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });

  log.info({ userId: user.id, role: user.role }, 'Login succeeded');
  return { user: toAuthUser(user), ...tokens };
}

/**
 * Rotates the refresh session: the presented token is invalidated on use.
 * A valid token for an already-rotated session means the token leaked, so
 * every session for that user is dropped.
 */
export async function refresh(token, context = {}) {
  const claims = verifyRefreshToken(token);
  if (claims.organisationId !== String(organisationId()))
    throw ApiError.unauthorized('Wrong organisation');
  const userId = claims.sub;

  // Using up the session is the one atomic step: of two requests presenting the same
  // token, only one can remove it. The other is a replay.
  const consumed = await revokeSession(userId, claims.sid);
  if (!consumed) {
    const removed = await revokeAllSessions(userId);
    log.warn({ userId, sessionId: claims.sid, removed }, 'Refresh token reuse detected');

    throw ApiError.unauthorized('Refresh session is no longer valid', { code: 'SESSION_REVOKED' });
  }

  const user = await User.findById(userId);
  if (!user || user.status !== USER_STATUS.ACTIVE) {
    await revokeAllSessions(userId);
    throw ApiError.unauthorized('Account is not active', { code: 'ACCOUNT_DISABLED' });
  }

  return { user: toAuthUser(user), ...(await issueTokens(user, context)) };
}

export async function logout(userId, sessionId) {
  if (userId && sessionId) await revokeSession(userId, sessionId);
}

export async function logoutEverywhere(userId) {
  const revoked = await revokeAllSessions(userId);
  log.info({ userId, revoked }, 'All sessions revoked');
  return { revoked };
}

export function getSessions(userId) {
  return listSessions(userId);
}

/** Changing a password invalidates every refresh session, including this one. */
export async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) throw ApiError.unauthorized('Account no longer exists', { code: 'ACCOUNT_MISSING' });

  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    throw ApiError.unauthorized('Current password is incorrect', { code: 'INVALID_CREDENTIALS' });
  }
  if (await verifyPassword(newPassword, user.passwordHash)) {
    throw ApiError.badRequest('New password must differ from the current one', {
      code: 'PASSWORD_REUSED',
    });
  }

  user.passwordHash = await hashPassword(newPassword);
  await user.save();

  const revoked = await revokeAllSessions(userId);
  log.info({ userId, revoked }, 'Password changed, sessions revoked');
  return { revoked };
}

async function issueTokens(user, { ip, userAgent } = {}) {
  const sessionId = newSessionId();
  const claims = { ...user.toClaims(sessionId), organisationId: String(organisationId()) };

  await saveSession(user._id.toString(), sessionId, { ip, userAgent, role: user.role });

  return {
    accessToken: signAccessToken(claims),
    refreshToken: signRefreshToken({
      sub: claims.sub,
      sid: sessionId,
      organisationId: claims.organisationId,
    }),
    expiresIn: config.auth.accessTtl,
  };
}

async function assertNotLocked(email) {
  if ((await getFailedAttempts(email)) < config.auth.maxFailedLogins) return;

  const retryAfter = await secondsUntilUnlock(email);
  throw ApiError.tooManyRequests('Too many failed login attempts, try again later', {
    code: 'ACCOUNT_LOCKED',
    details: { retryAfterSeconds: retryAfter },
  });
}

function toAuthUser(user) {
  return { ...user.toJSON(), permissions: permissionsForRole(user.role) };
}
