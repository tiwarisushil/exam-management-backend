import { ApiError } from '#utils/api-error.js';
import { transaction } from '#utils/transaction.js';
import { organisationId } from './context.js';
import { BillingPeriod, Organisation, Plan } from './models.js';

export const isSeat = (user) =>
  Boolean(user && user.role === 'student' && user.status === 'active' && !user.deletedAt);
export const monthOf = (date) => date.toISOString().slice(0, 7);
export function nextMonth(month) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + 1);
  return monthOf(date);
}

// Called in the same transaction as the account transition or first exam publication.
// The directory write serialises concurrent changes, including UTC month rollover.
export async function recordUsage(seatDelta = 0, examDelta = 0) {
  const org = await Organisation.findByIdAndUpdate(
    organisationId(),
    { $inc: { meterVersion: 1 } },
    { new: true },
  );
  if (!org) throw new Error('Organisation missing');
  const month = monthOf(new Date());
  let period = await BillingPeriod.findOne().sort('-month');
  let cursor = period ? nextMonth(period.month) : monthOf(org.createdAt);
  const plan = await Plan.findById(org.subscription.planId)
    .select('currency studentRate examRate')
    .lean();
  if (!plan) throw new Error('Organisation subscription plan missing');
  while (cursor <= month) {
    const price = {
      effectiveMonth: cursor,
      currency: org.subscription.amountCurrency ?? plan.currency,
      externalSettlement: Boolean(org.subscription.priceInterval),
      studentRate: plan.studentRate,
      examRate: plan.examRate,
    };
    const seats = period?.seats ?? 0;
    period = await BillingPeriod.create({
      month: cursor,
      price,
      seats,
      peakSeats: seats,
      exams: 0,
    });
    cursor = nextMonth(cursor);
  }
  const { studentLimit, examLimit } = org.subscription ?? {};
  if (seatDelta > 0 && studentLimit != null && period.seats + seatDelta > studentLimit) {
    throw ApiError.conflict('This organisation reached its active student limit', {
      code: 'STUDENT_LIMIT_REACHED',
    });
  }
  if (examDelta > 0 && examLimit != null && period.exams + examDelta > examLimit) {
    throw ApiError.conflict('This organisation reached its regular exam limit for this UTC month', {
      code: 'EXAM_LIMIT_REACHED',
    });
  }
  period.seats += seatDelta;
  if (period.seats < 0) throw new Error('Invalid student seat count');
  period.peakSeats = Math.max(period.peakSeats, period.seats);
  period.exams += examDelta;
  await period.save();
}
export async function billingSummary(month = monthOf(new Date())) {
  let period = await BillingPeriod.findOne({ month }).lean();
  if (!period) {
    await transaction(() => recordUsage());
    period = await BillingPeriod.findOne({ month }).lean();
  }
  if (!period) return null;
  const { price, exams, peakSeats, seats } = period;
  return {
    month,
    price,
    exams,
    peakSeats,
    seats,
    amountMinor: price.externalSettlement
      ? null
      : exams * price.examRate + peakSeats * price.studentRate,
  };
}
