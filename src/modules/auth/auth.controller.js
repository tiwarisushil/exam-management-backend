import { config } from '#config/index.js';
import * as authService from '#modules/auth/auth.service.js';
import * as profileService from '#modules/profile/profile.service.js';
import * as userService from '#modules/users/user.service.js';
import { ApiError } from '#utils/api-error.js';
import { sendCreated, sendNoContent, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

const { refreshCookieName } = config.auth;

/**
 * The refresh token is scoped to the auth path so it is never attached to
 * exam-runtime requests, and is httpOnly so the SPA cannot read it.
 */
const refreshCookieOptions = (req) => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: 'strict',
  path: `${config.server.apiPrefix}${req.authPath ?? '/orgs/' + req.organisation.slug + '/auth'}`,
});

export const register = asyncHandler(async (req, res) => {
  const user = await userService.createUser(req.body);
  return sendCreated(res, { user });
});

export const login = asyncHandler(async (req, res) =>
  sendSession(req, res, await authService.login(req.body, requestMeta(req))),
);

export function sendSession(req, res, { user, accessToken, expiresIn, refreshToken }) {
  setRefreshCookie(req, res, refreshToken);
  return sendSuccess(res, { user, accessToken, expiresIn });
}

export function setRefreshCookie(req, res, refreshToken) {
  res.cookie(refreshCookieName, refreshToken, refreshCookieOptions(req));
}

export const refresh = asyncHandler(async (req, res) => {
  const token = req.cookies?.[refreshCookieName] ?? req.body?.refreshToken;
  if (!token) {
    throw ApiError.unauthorized('Refresh token missing', { code: 'REFRESH_TOKEN_MISSING' });
  }

  const { user, accessToken, expiresIn, refreshToken } = await authService.refresh(
    token,
    requestMeta(req),
  );

  setRefreshCookie(req, res, refreshToken);
  return sendSuccess(res, { user, accessToken, expiresIn });
});

export const logout = asyncHandler(async (req, res) => {
  await authService.logout(req.user.id, req.user.sessionId);
  res.clearCookie(refreshCookieName, refreshCookieOptions(req));
  return sendNoContent(res);
});

export const logoutAll = asyncHandler(async (req, res) => {
  const result = await authService.logoutEverywhere(req.user.id);
  res.clearCookie(refreshCookieName, refreshCookieOptions(req));
  return sendSuccess(res, result);
});

export const sessions = asyncHandler(async (req, res) =>
  sendSuccess(res, await authService.getSessions(req.user.id)),
);

export const me = asyncHandler(async (req, res) =>
  sendSuccess(res, { user: await profileService.getProfile(req.user.id) }),
);

export const changePassword = asyncHandler(async (req, res) => {
  const result = await authService.changePassword(req.user.id, req.body);
  res.clearCookie(refreshCookieName, refreshCookieOptions(req));
  return sendSuccess(res, result);
});

export const forgotPassword = asyncHandler(async (req, res) =>
  sendSuccess(res, await authService.forgotPassword(req.body, req.organisation.slug)),
);

export const resetPassword = asyncHandler(async (req, res) =>
  sendSuccess(res, await authService.resetPassword(req.body)),
);

export function requestMeta(req) {
  return { ip: req.ip, userAgent: req.get('user-agent') };
}
