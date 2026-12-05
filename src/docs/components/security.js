import { config } from '#config/index.js';

export const securitySchemes = {
  bearerAuth: {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: [
      'Short-lived access token from `POST /auth/login` or `POST /auth/refresh`.',
      'Claims: `sub` (user id), `role`, `subjects[]` (teachers), `sid` (refresh session id).',
      'Send as `Authorization: Bearer <token>`.',
    ].join(' '),
  },
  refreshCookie: {
    type: 'apiKey',
    in: 'cookie',
    name: config.auth.refreshCookieName,
    description: [
      'httpOnly refresh cookie set by `POST /auth/login`, scoped to the auth path.',
      'Used only by `POST /auth/refresh`; a body field is accepted as a fallback',
      'for clients that cannot use cookies.',
    ].join(' '),
  },
};

/** Applied document-wide; individual public operations override it with `security: []`. */
export const defaultSecurity = [{ bearerAuth: [] }];
