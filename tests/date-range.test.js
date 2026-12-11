import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';

import { DATE_FIELDS, dateMatch, withDateRange } from '#utils/date-range.js';

const querySchema = withDateRange(z.object({}), DATE_FIELDS.exams);

test('calendar date filters include the entire end date in UTC', () => {
  const query = querySchema.parse({
    dateField: 'publishedAt',
    dateFrom: '2024-02-29',
    dateTo: '2024-02-29',
  });
  assert.deepEqual(dateMatch(query, DATE_FIELDS.exams), {
    publishedAt: {
      $gte: new Date('2024-02-29T00:00:00Z'),
      $lt: new Date('2024-03-01T00:00:00Z'),
    },
  });
});

test('date filters support open-ended ranges and use the list default', () => {
  assert.deepEqual(dateMatch(querySchema.parse({ dateTo: '2026-01-31' }), DATE_FIELDS.exams), {
    scheduleStart: { $lt: new Date('2026-02-01T00:00:00Z') },
  });
  assert.deepEqual(
    dateMatch(querySchema.parse({ dateFrom: '2026-01-31' }), DATE_FIELDS.exams),
    { scheduleStart: { $gte: new Date('2026-01-31T00:00:00Z') } },
  );
  assert.deepEqual(dateMatch(querySchema.parse({ dateField: 'createdAt' }), DATE_FIELDS.exams), {});
});

test('date filters reject unsupported fields, invalid calendar dates, and reversed ranges', () => {
  for (const query of [
    { dateField: 'lastLoginAt', dateFrom: '2026-02-01' },
    { dateFrom: '2026-02-29' },
    { dateFrom: '2026-02-03', dateTo: '2026-02-01' },
  ]) {
    assert.equal(querySchema.safeParse(query).success, false);
  }
});
