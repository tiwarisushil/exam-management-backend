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
  BUNDLE_SHARED_DATABASE: z.string().min(1).optional(),
  BUNDLE_PREVIEW_ID: z.union([z.literal('all'), z.string().regex(/^[a-f0-9]{24}$/)]).optional(),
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

  S3_MEDIA_BUCKET: z.string().trim().min(1).optional(),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_IMAGE_MODEL: z.string().trim().min(1).default('gpt-image-2'),
  AWS_REGION: z.string().trim().min(1).optional(),
  MEDIA_MAX_FILE_MB: z.coerce.number().positive().max(25).default(5),
  MEDIA_PUBLIC_BASE_URL: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, ''))
    .optional(),

  SMTP_URL: z
    .string()
    .url()
    .regex(/^smtps?:\/\//)
    .optional(),
  SMTP_FROM: z.string().email().optional(),
  INDIVIDUAL_DEV_FIXED_OTP: z.enum(['true', 'false']).default('false'),
  GOOGLE_CLIENT_ID: z.string().trim().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().trim().min(1).optional(),
  GOOGLE_REDIRECT_URI: z.url({ protocol: /^https?$/ }).optional(),

  // Public SPA origin used in password recovery emails.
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
  RATE_LIMIT_QUESTION_GENERATION_MAX: z.coerce.number().int().positive().default(5),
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
