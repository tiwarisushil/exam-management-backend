import jwt from 'jsonwebtoken';

import { config } from '#config/index.js';
import { ApiError } from '#utils/api-error.js';

const { auth } = config;

export function signAccessToken(payload) {
  return jwt.sign(payload, auth.accessSecret, {
    expiresIn: auth.accessTtl,
    issuer: auth.issuer,
  });
}

export function signRefreshToken(payload) {
  return jwt.sign(payload, auth.refreshSecret, {
    expiresIn: auth.refreshTtl,
    issuer: auth.issuer,
  });
}

export function verifyAccessToken(token) {
  return verify(token, auth.accessSecret);
}

export function signDirectExamToken(payload, expiresIn) {
  return jwt.sign(payload, auth.accessSecret, {
    expiresIn,
    issuer: auth.issuer,
  });
}

export function verifyRefreshToken(token) {
  return verify(token, auth.refreshSecret);
}

function verify(token, secret) {
  try {
    return jwt.verify(token, secret, { issuer: auth.issuer });
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw ApiError.unauthorized('Token expired', { code: 'TOKEN_EXPIRED', cause: error });
    }
    throw ApiError.unauthorized('Invalid token', { code: 'TOKEN_INVALID', cause: error });
  }
}
