import { platformAnalytics, platformAnalyticsQuery } from '#modules/admin/analytics.service.js';
import express, { Router } from 'express';
import { z } from 'zod';
import { config } from '#config/index.js';
import { authenticate } from '#middlewares/authenticate.js';
import { authLimiter, contentLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import { loginSchema } from '#modules/auth/auth.validation.js';
import { saveLogo } from '#modules/media/s3-storage.js';
import { User } from '#modules/users/user.model.js';
import { listOrganisationGenerationUsage } from '#modules/questions/question-generation.history.js';
import {
  addOrganisationGenerationQuotas,
  getOrganisationGenerationQuota,
} from '#modules/questions/question-generation.quota.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, sendSuccess, sendCreated, sendNoContent } from '#utils/api-response.js';
import { moveToBin } from '#utils/soft-delete.js';
import { paginationQuerySchema, toMongoPagination } from '#utils/pagination.js';
import { DATE_FIELDS, dateMatch, withDateRange } from '#utils/date-range.js';
import { anyFieldContains } from '#utils/search.js';
import { signAccessToken, verifyAccessToken } from '#utils/jwt.js';
import { hashPassword, verifyPassword } from '#utils/password.js';
import {
  slug,
  organisationBrandingUpdate,
  creation,
  planInput,
  planSelection,
  organisationUpdate,
} from './validation.js';
import { withOrganisation } from './context.js';
import { transaction } from '#utils/transaction.js';
import { billingSummary, monthOf } from './billing.js';
import { BillingPeriod, Organisation, Plan, PlatformAdmin } from './models.js';

const publicFields = 'slug name tagline themeColor logoUrl';
const publicBrandingFields = publicFields + ' loginPage';

async function findOrganisation(slugValue) {
  if (!slug.safeParse(slugValue).success) throw ApiError.notFound('Organisation not found');
  const org = await Organisation.findOne({ slug: slugValue })
    .select('slug enabled subscription.expiresOn learningRelease learningSkipThreshold learningThresholds defaultPassPercent')
    .lean();
  if (!org) throw ApiError.notFound('Organisation not found');
  return org;
}

export async function resolveOrganisation(req, res, next) {
  const org = await findOrganisation(req.params.slug);
  if (org.enabled === false) {
    throw ApiError.forbidden('This organisation is disabled. Contact your administrator.', {
      code: 'ORGANISATION_DISABLED',
    });
  }
  if (org.subscription?.expiresOn < new Date().toISOString().slice(0, 10)) {
    throw ApiError.forbidden('Organisation access has expired. Contact your administrator.', {
      code: 'ORGANISATION_EXPIRED',
    });
  }
  req.organisation = org;
  withOrganisation(org._id, next);
}

async function resolveManagedOrganisation(req, res, next) {
  req.organisation = await findOrganisation(req.params.slug);
  withOrganisation(req.organisation._id, next);
}

const planFields = 'name tier studentLimit examLimit currency studentRate examRate available';
const organisationPlans = { audience: { $ne: 'individual' } };
const publicPlans = { ...organisationPlans, available: true, tier: { $in: ['basic', 'pro'] } };

function snapshot(plan, customTerms) {
  const { _id, name, tier, studentLimit, examLimit } = plan;
  const terms = { planId: _id, name, tier, studentLimit, examLimit };
  if (tier === 'custom') {
    if (!customTerms) {
      throw ApiError.badRequest('Enter the custom plan limits, price interval and expiry date');
    }
    return { ...terms, ...customTerms, amountCurrency: plan.currency };
  }
  if (customTerms) throw ApiError.badRequest('Custom terms require a Custom organisation plan');
  return terms;
}

async function provision({ owner, planId, customTerms, configuration, ...fields }) {
  const passwordHash = await hashPassword(owner.password);
  await transaction(async () => {
    const plan = planId && (await Plan.findOne({ _id: planId, ...organisationPlans }));
    if (planId && !plan) throw ApiError.badRequest('Select a plan that is available');
    const org = await Organisation.create({
      ...fields,
      subscription: configuration ?? snapshot(plan, customTerms),
    });
    await withOrganisation(org._id, () =>
      User.create({ email: owner.email, fullName: owner.fullName, passwordHash, role: 'admin' }),
    );
  });
  return { slug: fields.slug, loginPath: '/' + fields.slug + '/login' };
}

export const publicSaasRouter = Router();
publicSaasRouter.get('/plans', async (_req, res) =>
  sendSuccess(res, await Plan.find(publicPlans).sort('tier name').select(planFields).lean()),
);

export const organisationRouter = Router();
organisationRouter.get('/branding', async (req, res) => {
  const { slug, name, logoUrl, themeColor, tagline, loginPage } = await Organisation.findById(
    req.organisation._id,
  )
    .select(publicBrandingFields)
    .lean();
  return sendSuccess(res, { slug, name, logoUrl, themeColor, tagline, loginPage });
});
function orgAdmin(req, res, next) {
  if (req.user.role !== 'admin') throw ApiError.forbidden();
  next();
}
const logoBody = express.raw({
  type: 'application/octet-stream',
  limit: config.media.logos.maxFileBytes,
});
async function uploadLogo(req, res) {
  const owner = req.organisation?._id.toString() ?? 'platform';
  return sendCreated(res, await saveLogo(req.body, owner));
}
organisationRouter.post(
  '/branding/logo',
  authenticate,
  orgAdmin,
  contentLimiter,
  logoBody,
  uploadLogo,
);
organisationRouter.patch(
  '/branding',
  authenticate,
  orgAdmin,
  validate({ body: organisationBrandingUpdate }),
  async (req, res) => {
    const { loginPage, ...brandingFields } = req.body;
    for (const [key, value] of Object.entries(loginPage ?? {})) {
      brandingFields['loginPage.' + key] = value;
    }
    return sendSuccess(
      res,
      await Organisation.findByIdAndUpdate(
        req.organisation._id,
        { $set: brandingFields },
        { new: true },
      ).select(publicBrandingFields),
    );
  },
);
const billingQuery = validate({
  query: z.object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
  }),
});
async function usage(req, res) {
  const result = await billingSummary(req.query.month);
  if (!result) throw ApiError.notFound('Billing period not found');
  return sendSuccess(res, result);
}
organisationRouter.get('/billing', authenticate, orgAdmin, billingQuery, usage);

export const platformRouter = Router();
const dummy = hashPassword('unused-platform-password');
platformRouter.post('/login', authLimiter, validate({ body: loginSchema }), async (req, res) => {
  const admin = await PlatformAdmin.findOne({ email: req.body.email }).select('+passwordHash');
  const valid = await verifyPassword(req.body.password, admin?.passwordHash ?? (await dummy));
  if (!admin || !valid) throw ApiError.unauthorized('Invalid credentials');
  return sendSuccess(res, {
    accessToken: signAccessToken({ sub: admin.id, role: 'super-admin', aud: 'platform' }),
  });
});
platformRouter.use((req, res, next) => {
  const claims = verifyAccessToken((req.get('authorization') ?? '').replace(/^Bearer /, ''));
  if (claims.aud !== 'platform' || claims.role !== 'super-admin') throw ApiError.forbidden();
  req.platformAdminId = claims.sub;
  next();
});
platformRouter.post('/organisations/logo', contentLimiter, logoBody, uploadLogo);
platformRouter.post(
  '/organisations/:slug/logo',
  resolveManagedOrganisation,
  contentLimiter,
  logoBody,
  uploadLogo,
);
platformRouter.get(
  '/organisations',
  validate({
    query: withDateRange(
      z.object({
        page: paginationQuerySchema.shape.page.removeDefault().optional(),
        limit: paginationQuerySchema.shape.limit.removeDefault().optional(),
        after: slug.optional(),
        status: z.enum(['enabled', 'suspended', 'expired']).optional(),
        search: z.string().trim().max(120).optional(),
      }),
      DATE_FIELDS.created,
    ),
  }),
  async (req, res) => {
    const { page, limit, search, status } = req.query;
    const filter = dateMatch(req.query, DATE_FIELDS.created);
    if (status) {
      const today = new Date().toISOString().slice(0, 10);
      // Expiry takes precedence over the enabled flag in the directory.
      if (status === 'expired') {
        filter['subscription.expiresOn'] = { $lt: today };
      } else {
        filter['subscription.expiresOn'] = { $not: { $lt: today } };
        filter.enabled = status === 'suspended' ? false : { $ne: false };
      }
    }
    if (page !== undefined || limit !== undefined || search) {
      const paging = { page: page ?? 1, limit: limit ?? 20 };
      const { skip } = toMongoPagination(paging);
      if (search) filter.$or = anyFieldContains(['name', 'slug'], search);
      const [items, total] = await Promise.all([
        Organisation.find(filter)
          .sort('slug')
          .skip(skip)
          .limit(paging.limit)
          .select(publicFields + ' enabled subscription createdAt monthlyAiQuestionLimit')
          .lean(),
        Organisation.countDocuments(filter),
      ]);
      return sendSuccess(res, await addOrganisationGenerationQuotas(items), {
        meta: paginationMeta({ ...paging, total }),
      });
    }
    if (req.query.after) filter.slug = { $gt: req.query.after };
    const rows = await Organisation.find(filter)
      .sort('slug')
      .limit(51)
      .select(publicFields + ' enabled subscription createdAt monthlyAiQuestionLimit')
      .lean();
    const items = rows.slice(0, 50);
    return sendSuccess(res, await addOrganisationGenerationQuotas(items), {
      meta: { next: rows.length > 50 ? items.at(-1).slug : null },
    });
  },
);
platformRouter.post('/organisations', validate({ body: creation }), async (req, res) =>
  sendCreated(res, await provision(req.body)),
);
platformRouter.get(
  '/organisations/:slug/generation-quota',
  resolveManagedOrganisation,
  async (req, res) => sendSuccess(res, await getOrganisationGenerationQuota(req.organisation._id)),
);
platformRouter.get(
  '/organisations/:slug/generation-usage',
  resolveManagedOrganisation,
  validate({ query: paginationQuerySchema }),
  async (req, res) => {
    const { items, total } = await listOrganisationGenerationUsage(req.query);
    return sendSuccess(res, items, { meta: paginationMeta({ ...req.query, total }) });
  },
);
platformRouter.get('/plans', async (req, res) =>
  sendSuccess(res, await Plan.find(organisationPlans).sort('tier name').select(planFields).lean()),
);
platformRouter.post('/plans', validate({ body: planInput }), async (req, res) =>
  sendCreated(res, await Plan.create(req.body)),
);
platformRouter.patch(
  '/plans/:id',
  validate({ params: z.object({ id: planSelection.shape.planId }), body: planInput }),
  async (req, res) => {
    const plan = await Plan.findOneAndUpdate(
      { _id: req.params.id, ...organisationPlans },
      { $set: req.body },
      { new: true },
    );
    if (!plan) throw ApiError.notFound('Plan not found');
    return sendSuccess(res, plan);
  },
);
platformRouter.delete('/organisations/:slug', resolveManagedOrganisation, async (req, res) => {
  await moveToBin(Organisation, req.organisation._id, { id: req.platformAdminId });
  return sendNoContent(res);
});
platformRouter.patch(
  '/organisations/:slug',
  resolveManagedOrganisation,
  validate({ body: organisationUpdate }),
  async (req, res) => {
    const { planId, customTerms, configuration, ...fields } = req.body;
    await transaction(async () => {
      const org = await Organisation.findById(req.organisation._id);
      if (configuration || planId) {
        const plan = planId && (await Plan.findOne({ _id: planId, ...organisationPlans }));
        if (planId && !plan) throw ApiError.notFound('Plan not found');
        org.subscription = configuration ?? snapshot(plan, customTerms);
        await BillingPeriod.findOneAndUpdate(
          { month: monthOf(new Date()) },
          {
            $set: {
              price: {
                effectiveMonth: monthOf(new Date()),
                currency: configuration?.amountCurrency ?? plan.currency,
                externalSettlement: Boolean(configuration || customTerms),
                studentRate: plan?.studentRate ?? 0,
                examRate: plan?.examRate ?? 0,
              },
            },
          },
        );
      }
      Object.assign(org, fields);
      await org.save();
      await Organisation.collection.updateOne(
        { _id: org._id },
        {
          $unset: {
            prices: '',
            'subscription.currency': '',
            'subscription.studentRate': '',
            'subscription.examRate': '',
          },
        },
        { session: org.$session() },
      );
    });
    return sendSuccess(res, { slug: req.organisation.slug });
  },
);
platformRouter.get(
  '/analytics/dashboard',
  validate({ query: platformAnalyticsQuery }),
  async (req, res) => sendSuccess(res, await platformAnalytics(req.query)),
);

platformRouter.get('/analytics', async (req, res) => {
  const month = monthOf(new Date());
  const [totals] = await Organisation.aggregate([
    {
      $lookup: {
        from: BillingPeriod.collection.name,
        localField: '_id',
        foreignField: 'organisationId',
        pipeline: [
          { $match: { month: { $lte: month } } },
          { $sort: { month: -1 } },
          { $limit: 1 },
          { $project: { seats: 1, exams: { $cond: [{ $eq: ['$month', month] }, '$exams', 0] } } },
        ],
        as: 'usage',
      },
    },
    {
      $group: {
        _id: null,
        organisations: { $sum: 1 },
        active: { $sum: { $cond: [{ $ifNull: ['$enabled', true] }, 1, 0] } },
        students: { $sum: { $ifNull: [{ $first: '$usage.seats' }, 0] } },
        exams: { $sum: { $ifNull: [{ $first: '$usage.exams' }, 0] } },
      },
    },
    { $project: { _id: 0 } },
  ]);
  return sendSuccess(res, {
    month,
    ...(totals ?? { organisations: 0, active: 0, students: 0, exams: 0 }),
  });
});
platformRouter.get('/organisations/:slug/billing', resolveManagedOrganisation, billingQuery, usage);
