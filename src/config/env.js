import process from 'node:process';

import dotenv from 'dotenv';
import { z } from 'zod';

// `npm run dev` already injects .env via --env-file; this keeps `node src/server.js`
// and tooling (migrations, scripts) working without extra flags.
dotenv.config({ quiet: true });

const csv = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().min(1)));

const duration = z.string().regex(/^\d+[smhd]$/, 'Use a number and a unit, e.g. 15m or 7d');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  API_PREFIX: z.string().startsWith('/').default('/api/v1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),

  // Swagger UI and the OpenAPI document. Defaults to on outside production.
  DOCS_ENABLED: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),

  CORS_ORIGINS: csv.default('http://localhost:5173'),

  MONGO_URI: z.string().min(1),
  // Pool sizing and timeouts differ per environment: a local or shared cluster
  // wants a small pool and a patient selection timeout, production the opposite.
  MONGO_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  MONGO_MIN_POOL_SIZE: z.coerce.number().int().min(0).max(100).default(5),
  MONGO_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),

  REDIS_URL: z.string().min(1),
  REDIS_KEY_PREFIX: z.string().min(1).default('ems:'),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  // A number and a unit: 30s, 15m, 12h or 7d. Anything else is rejected at startup.
  JWT_ACCESS_TTL: duration.default('15m'),
  JWT_REFRESH_TTL: duration.default('7d'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  LOGIN_MAX_FAILED_ATTEMPTS: z.coerce.number().int().min(3).max(100).default(10),
  LOGIN_LOCK_SECONDS: z.coerce.number().int().min(30).max(86_400).default(900),

  // ImageKit media storage (planning-and-docs/08). Optional: without it, image
  // upload endpoints answer 503 MEDIA_NOT_CONFIGURED and text-only authoring still works.
  IMAGEKIT_PUBLIC_KEY: z.string().min(1).optional(),
  IMAGEKIT_PRIVATE_KEY: z.string().min(1).optional(),
  IMAGEKIT_URL_ENDPOINT: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, ''))
    .optional(),
  MEDIA_MAX_FILE_MB: z.coerce.number().positive().max(25).default(5),
  // imagekit: browser uploads to ImageKit (production). local: files on this
  // server's disk, for development without ImageKit keys; refused in production.
  // Defaults to imagekit when keys are set, otherwise local outside production.
  MEDIA_DRIVER: z.enum(['imagekit', 'local', 'none']).optional(),
  // Public origin of this API, used to build local image URLs (local driver only).
  MEDIA_PUBLIC_BASE_URL: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, ''))
    .optional(),

  // Public SPA origin — used when logging password-reset links (no SMTP in v1).
  FRONTEND_URL: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, ''))
    .optional(),

  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(10).optional(),
  SEED_ADMIN_NAME: z.string().min(2).optional(),
  SEED_DEMO_PASSWORD: z.string().min(10).optional(),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // Per IP address, and login runs before the user is known. A school lab shares one
  // address, so keep this well above one person's attempts.
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_CONTENT_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_RUNTIME_MAX: z.coerce.number().int().positive().default(600),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');

  // Logger depends on config, so this one place writes to stderr directly.
  console.error(`Invalid environment configuration:\n${details}`);
  process.exit(1);
}

export const env = Object.freeze(parsed.data);
