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
  openai: Object.freeze({
    apiKey: env.OPENAI_API_KEY,
    imageModel: env.OPENAI_IMAGE_MODEL,
  }),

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
    smtpUrl: env.SMTP_URL,
    smtpFrom: env.SMTP_FROM,
    individualFixedOtp: env.NODE_ENV !== 'production' && env.INDIVIDUAL_DEV_FIXED_OTP === 'true',
    google: Object.freeze({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI,
    }),
    frontendUrl: env.FRONTEND_URL ?? env.CORS_ORIGINS[0] ?? 'http://localhost:5173',
  }),

  rateLimit: Object.freeze({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    auth: env.RATE_LIMIT_AUTH_MAX,
    content: env.RATE_LIMIT_CONTENT_MAX,
    questionGeneration: env.RATE_LIMIT_QUESTION_GENERATION_MAX,
    runtime: env.RATE_LIMIT_RUNTIME_MAX,
  }),
});

/** Turns a validated duration such as "7d" into seconds. */
function durationToSeconds(value) {
  const secondsPerUnit = { s: 1, m: 60, h: 3_600, d: 86_400 };
  return Number.parseInt(value, 10) * secondsPerUnit[value.slice(-1)];
}

function buildMediaConfig() {
  const enabled = Boolean(env.S3_MEDIA_BUCKET && env.AWS_REGION);
  const localPublicPath = `${env.API_PREFIX}/media/files`;
  const localMediaOrigin = env.MEDIA_PUBLIC_BASE_URL ?? `http://localhost:${env.PORT}`;

  return Object.freeze({
    driver: enabled ? 's3' : 'none',
    bucket: env.S3_MEDIA_BUCKET,
    region: env.AWS_REGION,
    enabled,
    urlEndpoint: `${localMediaOrigin}${localPublicPath}`,
    logos: Object.freeze({
      route: '/media/logos',
      urlEndpoint: `${localMediaOrigin}${env.API_PREFIX}/media/logos`,
      maxFileBytes: 10 * 1024 * 1024 - 1,
    }),
    thumbnails: Object.freeze({
      route: '/media/thumbnails',
      urlEndpoint: `${localMediaOrigin}${env.API_PREFIX}/media/thumbnails`,
      maxFileBytes: 5 * 1024 * 1024,
    }),
    localPublicPath,
    maxFileBytes: Math.round(env.MEDIA_MAX_FILE_MB * 1024 * 1024),
    allowedTypes: Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  });
}

export { env };
