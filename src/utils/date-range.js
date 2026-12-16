import { z } from 'zod';

export const DATE_FIELDS = {
  exams: ['scheduleStart', 'createdAt', 'publishedAt'],
  mocks: ['createdAt', 'publishedAt', 'startAt'],
  accounts: ['createdAt', 'lastLoginAt'],
  attempts: ['startAt'],
  questions: ['createdAt', 'updatedAt'],
  created: ['createdAt'],
  deleted: ['deletedAt'],
};

export function withDateRange(schema, fields) {
  return schema
    .extend({
      dateField: z.enum(fields).optional(),
      dateFrom: z.iso.date().optional(),
      dateTo: z.iso.date().optional(),
    })
    .refine(({ dateFrom, dateTo }) => !dateFrom || !dateTo || dateFrom <= dateTo, {
      path: ['dateTo'],
      message: 'The end date must be on or after the start date',
    });
}

export function dateBounds({ dateFrom, dateTo }) {
  const end = dateTo && new Date(dateTo);
  if (end) end.setUTCDate(end.getUTCDate() + 1);
  return {
    ...(dateFrom && { $gte: new Date(dateFrom) }),
    ...(end && { $lt: end }),
  };
}

export function dateMatch(query, fields) {
  const bounds = dateBounds(query);
  if (!Object.keys(bounds).length) return {};
  const field = fields.includes(query.dateField) ? query.dateField : fields[0];
  return { [field]: bounds };
}
