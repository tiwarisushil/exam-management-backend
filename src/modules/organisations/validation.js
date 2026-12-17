import { z } from 'zod';
import { config } from '#config/index.js';
import { emailSchema, passwordSchema } from '#utils/validators.js';

const localLogoPrefix = config.media.logos.urlEndpoint + '/';
const localLogoPath = /^(?:platform|[a-f0-9]{24})\/(?:s3-)?[a-f0-9]{24}\.(?:jpg|png|webp|gif)$/;
export const slug = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,47}$/)
  .refine((s) => !['platform', 'assets', 'api', 'favicon'].includes(s));
export const branding = z.object({
  name: z.string().trim().min(1).max(100),
  tagline: z.string().trim().max(180),
  themeColor: z.string().regex(/^#[a-f0-9]{6}$/i),
  logoUrl: z.union([
    z.literal(''),
    z
      .string()
      .url()
      .max(2048)
      .refine(
        (url) =>
          /^https:\/\//i.test(url) ||
          (url.startsWith(localLogoPrefix) &&
            localLogoPath.test(url.slice(localLogoPrefix.length))),
        'Use an uploaded logo or an HTTPS image URL',
      ),
  ]),
});
const optionalLoginColor = z
  .string()
  .regex(/^(?:#[a-f0-9]{6})?$/i)
  .optional();
export const organisationBrandingUpdate = branding.partial().extend({
  loginPage: z
    .strictObject({
      title: z.string().trim().max(60).optional(),
      message: z.string().trim().max(160).optional(),
      panelColor: optionalLoginColor,
      accentColor: optionalLoginColor,
    })
    .optional(),
});
const rates = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  studentRate: z.number().int().min(0).max(100000000),
  examRate: z.number().int().min(0).max(100000000),
});
export const planSelection = z.object({ planId: z.string().regex(/^[a-f\d]{24}$/i) });
const organisationLimit = z.number().int().min(1).max(1_000_000);
const monthlyAiQuestionLimit = z.number().int().min(0).max(1_000_000).nullable().optional();
const configuration = z.strictObject({
  studentLimit: organisationLimit.nullable(),
  examLimit: organisationLimit.nullable(),
  mockExamLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
  expiresOn: z.iso.date().optional(),
  amountMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  amountCurrency: rates.shape.currency.default('INR'),
});
const customTerms = z.object({
  studentLimit: organisationLimit,
  examLimit: organisationLimit,
  priceInterval: z.enum(['monthly', 'yearly']),
  expiresOn: z.iso.date().refine((date) => date >= new Date().toISOString().slice(0, 10), {
    message: 'Choose today or a future expiry date (UTC)',
  }),
  amountMinor: z.number().int().min(0).max(100_000_000).optional(),
});
export const creation = branding
  .extend({
    monthlyAiQuestionLimit,
    slug: slug.refine((value) => !['individual', 'login'].includes(value), 'This URL is reserved'),
    planId: planSelection.shape.planId.optional(),
    configuration: configuration.optional(),
    owner: z.object({
      fullName: z.string().trim().min(2).max(120),
      email: emailSchema,
      password: passwordSchema,
    }),
    customTerms: customTerms.optional(),
  })
  .refine(
    (fields) =>
      fields.configuration ? !fields.planId && !fields.customTerms : Boolean(fields.planId),
    'Provide the organisation configuration',
  );

export const planInput = rates
  .extend({
    name: z.string().trim().min(2).max(80),
    tier: z.enum(['basic', 'pro', 'custom']),
    studentLimit: z.number().int().min(1).max(1000000).nullable(),
    examLimit: z.number().int().min(1).max(1000000).nullable(),
    available: z.boolean().default(true),
  })
  .refine((p) => p.tier === 'custom' || (p.studentLimit !== null && p.examLimit !== null), {
    message: 'Basic and Pro require a student and exam limit',
  });
export const organisationUpdate = branding
  .partial()
  .extend({
    monthlyAiQuestionLimit,
    enabled: z.boolean().optional(),
    configuration: configuration.optional(),
    planId: planSelection.shape.planId.optional(),
    customTerms: customTerms.optional(),
  })
  .refine(
    (fields) =>
      fields.configuration
        ? !fields.planId && !fields.customTerms
        : !fields.customTerms || fields.planId,
    'Invalid organisation configuration',
  );
