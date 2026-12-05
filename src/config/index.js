import { fileURLToPath } from 'node:url';

import { env } from '#config/env.js';

export const config = Object.freeze({
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',

  server: Object.freeze({
    port: env.PORT,
    apiPrefix: env.API_PREFIX,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    shutdownTimeoutMs: 10_000,
    bodyLimit: '1mb',
  }),

  media: buildMediaConfig(),

  docs: Object.freeze({
    enabled: env.DOCS_ENABLED ?? env.NODE_ENV !== 'production',
    path: '/docs',
  }),

  log: Object.freeze({
    level: env.LOG_LEVEL,
  }),

  cors: Object.freeze({
    origins: Object.freeze([...env.CORS_ORIGINS]),
  }),

  mongo: Object.freeze({
    uri: env.MONGO_URI,
    options: Object.freeze({
      maxPoolSize: env.MONGO_MAX_POOL_SIZE,
      minPoolSize: env.MONGO_MIN_POOL_SIZE,
      serverSelectionTimeoutMS: env.MONGO_SERVER_SELECTION_TIMEOUT_MS,
      // Building indexes at startup can stall a busy production database. There, indexes
      // are applied on purpose with `npm run db:indexes` instead.
      autoIndex: env.NODE_ENV !== 'production',
      socketTimeoutMS: 45_000,
    }),
  }),

  redis: Object.freeze({
    url: env.REDIS_URL,
    keyPrefix: env.REDIS_KEY_PREFIX,
  }),

  auth: Object.freeze({
    accessSecret: env.JWT_ACCESS_SECRET,
    refreshSecret: env.JWT_REFRESH_SECRET,
    accessTtl: env.JWT_ACCESS_TTL,
    refreshTtl: env.JWT_REFRESH_TTL,
    refreshTtlSeconds: durationToSeconds(env.JWT_REFRESH_TTL),
    bcryptRounds: env.BCRYPT_ROUNDS,
    issuer: 'exam-management-system',
    refreshCookieName: 'ems_refresh',
    maxFailedLogins: env.LOGIN_MAX_FAILED_ATTEMPTS,
    lockSeconds: env.LOGIN_LOCK_SECONDS,
    frontendUrl: env.FRONTEND_URL ?? env.CORS_ORIGINS[0] ?? 'http://localhost:5173',
  }),

  rateLimit: Object.freeze({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    auth: env.RATE_LIMIT_AUTH_MAX,
    content: env.RATE_LIMIT_CONTENT_MAX,
    runtime: env.RATE_LIMIT_RUNTIME_MAX,
  }),
});

/** Turns a validated duration such as "7d" into seconds. */
function durationToSeconds(value) {
  const secondsPerUnit = { s: 1, m: 60, h: 3_600, d: 86_400 };
  return Number.parseInt(value, 10) * secondsPerUnit[value.slice(-1)];
}

/**
 * Image storage. ImageKit is the production design (planning-and-docs/08):
 * the API assigns the organisation folder and sends uploads to its CDN. The local driver keeps files on this
 * server's disk so images work in development without ImageKit keys; it does
 * not scale past one server and is refused in production.
 */
function buildMediaConfig() {
  const hasImageKit = Boolean(
    env.IMAGEKIT_PRIVATE_KEY && env.IMAGEKIT_URL_ENDPOINT,
  );
  const isProduction = env.NODE_ENV === 'production';

  let driver = env.MEDIA_DRIVER ?? (hasImageKit ? 'imagekit' : isProduction ? 'none' : 'local');
  if (driver === 'imagekit' && !hasImageKit) driver = 'none';
  if (driver === 'local' && isProduction) driver = 'none';

  const localPublicPath = `${env.API_PREFIX}/media/files`;
  const localMediaOrigin = env.MEDIA_PUBLIC_BASE_URL ?? `http://localhost:${env.PORT}`;

  return Object.freeze({
    driver,
    enabled: driver !== 'none',
    privateKey: env.IMAGEKIT_PRIVATE_KEY,
    urlEndpoint:
      driver === 'local'
        ? `${localMediaOrigin}${localPublicPath}`
        : env.IMAGEKIT_URL_ENDPOINT,
    uploadUrl: 'https://upload.imagekit.io/api/v1/files/upload',
    folderRoot: '/exams/questions',
    localDir: fileURLToPath(new URL('../../uploads/questions', import.meta.url)),
    logos: Object.freeze({
      directory: fileURLToPath(new URL('../../uploads/logos', import.meta.url)),
      route: '/media/logos',
      urlEndpoint: `${localMediaOrigin}${env.API_PREFIX}/media/logos`,
      maxFileBytes: 10 * 1024 * 1024 - 1,
    }),
    localPublicPath,
    maxFileBytes: Math.round(env.MEDIA_MAX_FILE_MB * 1024 * 1024),
    // SVG can carry script, so it is only accepted when served from ImageKit's
    // separate origin, never from this API's origin.
    allowedTypes: Object.freeze(
      ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].concat(
        driver === 'imagekit' ? ['image/svg+xml'] : [],
      ),
    ),
  });
}

export { env };
