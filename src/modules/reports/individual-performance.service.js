import { Types } from 'mongoose';
import { z } from 'zod';

import { ATTEMPT_SOURCE, ATTEMPT_STATUS } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Result } from '#modules/reports/result.model.js';
import {
  listPublishedAttemptRows,
  loadCumulativePerformance,
} from '#modules/reports/report.service.js';
import { DATE_FIELDS, dateMatch, withDateRange } from '#utils/date-range.js';
import { paginationQuerySchema } from '#utils/pagination.js';

export const individualPerformanceQuery = withDateRange(
  paginationQuerySchema,
  DATE_FIELDS.attempts,
);
export const studentPerformanceQuery = withDateRange(
  paginationQuerySchema.extend({ sourceType: z.enum(Object.values(ATTEMPT_SOURCE)).optional() }),
  DATE_FIELDS.attempts,
);

const trendLimit = 20;
const retakeLimit = 10;
const scoreAvailable = { $match: { percentage: { $ne: null } } };
const newest = { $sort: { startAt: -1, _id: -1 } };

function performanceTotals(studentId, filter) {
  return ExamAttempt.aggregate([
    { $match: { ...filter, studentId } },
    {
      $lookup: {
        from: Result.collection.name,
        localField: '_id',
        foreignField: 'attemptId',
        pipeline: [
          { $match: { isPublished: true, maxScore: { $gt: 0 } } },
          {
            $project: { score: 1, maxScore: 1, correctCount: 1, wrongCount: 1, unansweredCount: 1 },
          },
        ],
        as: 'published',
      },
    },
    { $set: { result: { $first: '$published' } } },
    {
      $project: {
        mockExamId: 1,
        startAt: 1,
        status: 1,
        result: 1,
        percentage: {
          $cond: [
            { $gt: ['$result.maxScore', 0] },
            { $multiply: [{ $divide: ['$result.score', '$result.maxScore'] }, 100] },
            null,
          ],
        },
      },
    },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              started: { $sum: 1 },
              completed: {
                $sum: {
                  $cond: [
                    { $in: ['$status', [ATTEMPT_STATUS.SUBMITTED, ATTEMPT_STATUS.GRADED]] },
                    1,
                    0,
                  ],
                },
              },
              scored: { $sum: { $cond: [{ $ne: ['$percentage', null] }, 1, 0] } },
              average: { $avg: '$percentage' },
              best: { $max: '$percentage' },
              correct: { $sum: '$result.correctCount' },
              wrong: { $sum: '$result.wrongCount' },
              unanswered: { $sum: '$result.unansweredCount' },
            },
          },
        ],
        trend: [
          scoreAvailable,
          newest,
          { $limit: trendLimit },
          { $project: { startAt: 1, percentage: 1 } },
          { $sort: { startAt: 1, _id: 1 } },
        ],
        distribution: [
          scoreAvailable,
          {
            $bucket: {
              groupBy: '$percentage',
              boundaries: [0, 20, 40, 60, 80, 101],
              default: 'Other',
            },
          },
        ],
        retakes: [
          { $match: { mockExamId: { $type: 'objectId' } } },
          scoreAvailable,
          { $sort: { startAt: 1, _id: 1 } },
          {
            $group: {
              _id: '$mockExamId',
              attempts: { $sum: 1 },
              first: { $first: '$percentage' },
              latest: { $last: '$percentage' },
              best: { $max: '$percentage' },
              latestAt: { $last: '$startAt' },
              latestAttemptId: { $last: '$_id' },
            },
          },
          { $match: { attempts: { $gt: 1 } } },
          { $sort: { latestAt: -1, _id: 1 } },
          { $limit: retakeLimit },
        ],
      },
    },
  ]).then(([data]) => data);
}

export async function getIndividualPerformance(userId, query) {
  return getPerformance(userId, query, {
    sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
    mockExamId: { $type: 'objectId' },
  });
}

export async function getStudentPerformance(userId, query) {
  const paperField = {
    [ATTEMPT_SOURCE.EXAM]: 'examId',
    [ATTEMPT_SOURCE.MOCK_EXAM]: 'mockExamId',
  }[query.sourceType];
  return getPerformance(userId, query, paperField ? { [paperField]: { $type: 'objectId' } } : {});
}

async function getPerformance(userId, query, paperFilter) {
  const studentId = new Types.ObjectId(String(userId));
  const filter = {
    ...paperFilter,
    ...dateMatch(query, DATE_FIELDS.attempts),
  };
  const [data, items, cumulative] = await Promise.all([
    performanceTotals(studentId, filter),
    listPublishedAttemptRows(studentId, { filter, page: query.page, limit: query.limit }),
    loadCumulativePerformance(studentId, { filter, publishedOnly: true }),
  ]);

  const papers = data.retakes.length
    ? await MockExam.find({ _id: { $in: data.retakes.map(({ _id }) => _id) } })
        .setOptions({ includeDeleted: true })
        .select('title')
        .lean()
    : [];
  const titles = new Map(papers.map(({ _id, title }) => [String(_id), title]));
  const { _id, ...summary } = data.summary[0] ?? {
    started: 0,
    completed: 0,
    scored: 0,
    average: null,
    best: null,
    correct: 0,
    wrong: 0,
    unanswered: 0,
  };
  return {
    summary,
    trend: data.trend,
    distribution: data.distribution,
    trendLimit,
    retakeLimit,
    retakes: data.retakes.map((row) => ({
      ...row,
      title: titles.get(String(row._id)) ?? 'Unavailable mock',
    })),
    subjects: cumulative.subjects,
    topics: cumulative.topics,
    items,
  };
}
