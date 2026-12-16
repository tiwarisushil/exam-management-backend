import assert from 'node:assert/strict';
import test from 'node:test';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { listMockExams } from '#modules/mock-exams/mock-exam.service.js';
import { listMockExamsQuerySchema } from '#modules/mock-exams/mock-exam.validation.js';

test('Attempted filters mock IDs by start date before counting and paging', async (t) => {
  const ids = ['507f1f77bcf86cd799439011'];
  t.mock.method(ExamAttempt, 'distinct', async (field, filter) => {
    assert.equal(field, 'mockExamId');
    assert.deepEqual(filter, {
      sourceType: 'mock_exam',
      startAt: { $gte: new Date('2026-12-16'), $lt: new Date('2026-12-17') },
    });
    return ids;
  });
  let applied;
  t.mock.method(MockExam, 'find', (filter) => {
    applied = filter;
    const rows = [];
    for (const key of ['sort', 'skip', 'limit', 'populate']) rows[key] = () => rows;
    return rows;
  });
  t.mock.method(MockExam, 'countDocuments', async (filter) => {
    assert.deepEqual(filter, applied);
    return 0;
  });
  const range = { dateFrom: '2026-12-16', dateTo: '2026-12-16' };
  await listMockExams(listMockExamsQuerySchema.parse({ ...range, dateField: 'startAt' }));
  assert.deepEqual(applied._id, { $in: ids });
  assert.equal(applied.startAt, undefined);
  for (const dateField of ['createdAt', 'publishedAt']) {
    await listMockExams(listMockExamsQuerySchema.parse({ ...range, dateField }));
    assert.equal(applied._id, undefined);
    assert.deepEqual(applied[dateField].$gte, new Date(range.dateFrom));
  }
  assert.equal(ExamAttempt.distinct.mock.callCount(), 1);
});
