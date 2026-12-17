import { randomUUID } from 'node:crypto';
import { monthOf, nextMonth } from '#modules/organisations/billing.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { ROLES } from '#config/constants.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { Organisation, Plan } from '#modules/organisations/models.js';
import { Setting } from '#modules/settings/setting.model.js';
import { ApiError } from '#utils/api-error.js';
import { transaction } from '#utils/transaction.js';

const reservationKey = (receiptId) => `question_quota:${receiptId}`;
const holdUntil = (now) => new Date(+now + 24 * 60 * 60 * 1000);

function quotaWindow(now) {
  const month = monthOf(now);
  const monthStart = new Date(`${month}-01T00:00:00Z`);
  const resetsAt = new Date(`${nextMonth(month)}-01T00:00:00Z`);
  return { month, monthStart, resetsAt };
}

function quotaPipeline(now, { month, monthStart, resetsAt }) {
  return [
    {
      $match: {
        $or: [
          {
            key: /^question_quota:/,
            'value.month': month,
            $or: [{ 'value.completed': true }, { 'value.expiresAt': { $gt: now } }],
          },
          {
            key: /^question_generation:/,
            createdAt: { $gte: monthStart, $lt: resetsAt },
            'value.quotaMetered': { $ne: true },
          },
        ],
      },
    },
    {
      $group: {
        _id: '$organisationId',
        used: {
          $sum: {
            $cond: [
              { $isArray: '$value.questionIds' },
              { $size: '$value.questionIds' },
              { $cond: ['$value.completed', '$value.quantity', 0] },
            ],
          },
        },
        reserved: { $sum: { $cond: ['$value.completed', 0, { $ifNull: ['$value.quantity', 0] }] } },
      },
    },
  ];
}

function quotaStatus(limit, totals, resetsAt) {
  const used = totals?.used ?? 0;
  const reserved = totals?.reserved ?? 0;
  return {
    limit,
    used,
    reserved,
    remaining: limit == null ? null : Math.max(0, limit - used - reserved),
    resetsAt,
  };
}

async function scopedQuotaStatus(limit, now, individualId) {
  const window = quotaWindow(now);
  const pipeline = quotaPipeline(now, window);
  if (individualId) pipeline[0].$match['value.individualId'] = individualId;
  const [totals] = await Setting.aggregate(pipeline);
  return quotaStatus(limit, totals, window.resetsAt);
}

export async function addOrganisationGenerationQuotas(organisations) {
  if (!organisations.length) return organisations;
  const now = new Date();
  const window = quotaWindow(now);
  // Only aggregate ledger entries for organisations on the current directory page.
  const totals = await Setting.collection
    .aggregate([
      { $match: { organisationId: { $in: organisations.map(({ _id }) => _id) } } },
      ...quotaPipeline(now, window),
    ])
    .toArray();
  const byOrganisation = new Map(totals.map((row) => [String(row._id), row]));
  return organisations.map((org) => ({
    ...org,
    aiQuestionQuota: quotaStatus(
      org.monthlyAiQuestionLimit ?? null,
      byOrganisation.get(String(org._id)),
      window.resetsAt,
    ),
  }));
}

export async function getOrganisationGenerationQuota(id) {
  const org = await Organisation.findById(id).select('monthlyAiQuestionLimit').lean();
  if (!org) throw ApiError.notFound('Organisation not found');
  return withOrganisation(id, () =>
    scopedQuotaStatus(org.monthlyAiQuestionLimit ?? null, new Date()),
  );
}

async function lockQuotaLimit(id, individualId) {
  // Updating the account serializes concurrent reservations and plan assignments.
  if (individualId) {
    const learner = await User.findOneAndUpdate(
      { _id: individualId, role: ROLES.INDIVIDUAL, status: USER_STATUS.ACTIVE },
      { $inc: { generationQuotaVersion: 1 } },
      { timestamps: false },
    ).select('individualPlanId aiQuotaId');
    const quotaId =
      learner?.aiQuotaId === undefined ? learner?.individualPlanId : learner.aiQuotaId;
    const plan =
      quotaId &&
      (await Plan.findOne({
        _id: quotaId,
        audience: 'individual',
      })
        .select('monthlyAiQuestionLimit')
        .lean());
    if (!plan)
      throw ApiError.forbidden('An AI question allowance is required to generate AI mock tests.');
    return plan.monthlyAiQuestionLimit;
  }
  const org = await Organisation.findOneAndUpdate(
    { _id: id, enabled: { $ne: false } },
    { $inc: { generationQuotaVersion: 1 } },
  ).select('monthlyAiQuestionLimit');
  if (!org) throw ApiError.notFound('Active organisation not found');
  return org.monthlyAiQuestionLimit;
}

export function reserveIndividualQuota(userId, receiptId, requestHash, quantity) {
  return reserveQuota(PLATFORM_LEARNER_SCOPE, receiptId, requestHash, quantity, String(userId));
}

export function reserveQuestionQuota(id, receiptId, requestHash, quantity) {
  return reserveQuota(id, receiptId, requestHash, quantity);
}

function reserveQuota(id, receiptId, requestHash, quantity, individualId) {
  return withOrganisation(id, () =>
    transaction(async () => {
      const limit = await lockQuotaLimit(id, individualId);

      const now = new Date();
      const key = reservationKey(receiptId);
      const existing = await Setting.findOne({ key });
      if (existing && existing.value.requestHash !== requestHash) {
        throw ApiError.conflict('This request has already been used with different selections');
      }
      if (existing && (existing.value.completed || existing.value.expiresAt > now)) {
        return { organisationId: String(id), key, token: existing.value.token };
      }

      if (limit != null) {
        const quota = await scopedQuotaStatus(limit, now, individualId);
        if (quantity > quota.remaining) {
          throw ApiError.conflict(
            `This request needs ${quantity} ${quantity === 1 ? 'question' : 'questions'}. ${individualId ? 'You have' : 'The organisation has'} ${quota.remaining} left to generate this month.`,
            { code: 'AI_QUESTION_LIMIT_REACHED' },
          );
        }
      }
      const value = {
        requestHash,
        ...(individualId && { individualId }),
        month: monthOf(now),
        quantity,
        token: randomUUID(),
        expiresAt: holdUntil(now),
      };
      if (existing) {
        existing.value = value;
        await existing.save();
      } else {
        await Setting.create({ key, value });
      }
      return { organisationId: String(id), key, token: value.token };
    }),
  );
}

function withReservation({ organisationId, key, token }, handler) {
  return withOrganisation(organisationId, () =>
    handler({ key, 'value.token': token, 'value.completed': { $ne: true } }),
  );
}

async function updateReservation(quota, changes) {
  if (!quota) return;
  const result = await withReservation(quota, (identity) =>
    Setting.updateOne(
      { ...identity, 'value.expiresAt': { $gt: new Date() } },
      { $set: changes },
    ).exec(),
  );
  if (!result.matchedCount)
    throw ApiError.conflict('The monthly AI question reservation expired. Submit a new request.');
}

export function renewQuestionQuota(quota) {
  return updateReservation(quota, { 'value.expiresAt': holdUntil(new Date()) });
}

export function consumeQuestionQuota(quota, source) {
  return updateReservation(quota, {
    'value.completed': true,
    'value.completedAt': new Date(),
    'value.source': source,
  });
}

export async function releaseQuestionQuota(quota) {
  if (quota) await withReservation(quota, (identity) => Setting.deleteOne(identity).exec());
}
