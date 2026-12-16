import { ATTEMPT_SOURCE, EXAM_STATUS, ROLES } from '#config/constants.js';
import { Result } from '#modules/reports/result.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import { MockExam } from './mock-exam.model.js';
import { authorMockFilter } from './mock-exam-rules.js';

// Recheck the author, current teaching assignments and student membership on every request.
async function resultScope(id, user, batch) {
  const mock = await MockExam.findOne({
    _id: id,
    ...(await authorMockFilter(user)),
    status: { $in: [EXAM_STATUS.PUBLISHED, EXAM_STATUS.ARCHIVED] },
  })
    .select('title organisationAudience excludedStudentIds')
    .lean();
  const batches = mock?.organisationAudience?.batches;
  if (!batches?.length) throw ApiError.notFound('Mock exam results not found');
  if (batch !== undefined && !batches.includes(batch)) {
    throw ApiError.forbidden('Choose a batch assigned to this mock exam');
  }
  return {
    title: mock.title,
    batches,
    students: {
      role: ROLES.STUDENT,
      status: USER_STATUS.ACTIVE,
      batch: { $in: batches },
      _id: { $nin: mock.excludedStudentIds ?? [] },
    },
    results: {
      mockExamId: mock._id,
      sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
      isPublished: true,
    },
  };
}

const newestFirst = { gradedAt: -1, _id: -1 };
const resultFields = {
  score: 1,
  maxScore: 1,
  correctCount: 1,
  wrongCount: 1,
  unansweredCount: 1,
  gradedAt: 1,
  percentage: {
    $cond: [
      { $gt: ['$maxScore', 0] },
      { $multiply: [{ $divide: ['$score', '$maxScore'] }, 100] },
      null,
    ],
  },
};

const studentFields = {
  _id: 0,
  fullName: 1,
  registrationNumber: 1,
  attempts: '$performance.attempts',
  best: '$performance.best',
  latest: '$performance.latest',
};

function studentPerformance(students, results) {
  return [
    { $match: students },
    { $project: { fullName: 1, registrationNumber: 1, batch: 1 } },
    {
      $lookup: {
        from: Result.collection.name,
        localField: '_id',
        foreignField: 'studentId',
        pipeline: [
          { $match: results },
          { $sort: newestFirst },
          { $project: resultFields },
          // One score per student keeps retakes from weighting the batch average.
          {
            $group: {
              _id: null,
              attempts: { $sum: 1 },
              latest: { $first: '$$ROOT' },
              best: { $max: '$percentage' },
            },
          },
        ],
        as: 'performance',
      },
    },
    { $set: { performance: { $first: '$performance' } } },
  ];
}

export async function mockResults(id, user, query) {
  const { students, batches, results } = await resultScope(id, user, query.batch);
  const { skip, limit } = toMongoPagination(query);
  const filter = {
    'performance.attempts': { $gt: 0 },
    ...(query.batch && { batch: query.batch }),
    ...(query.search && {
      $or: anyFieldContains(['fullName', 'registrationNumber'], query.search),
    }),
  };
  const [report] = await User.aggregate([
    ...studentPerformance(students, results),
    {
      $facet: {
        batches: [
          {
            $group: {
              _id: '$batch',
              eligible: { $sum: 1 },
              graded: { $sum: { $cond: [{ $gt: ['$performance.attempts', 0] }, 1, 0] } },
              attempts: { $sum: '$performance.attempts' },
              average: { $avg: '$performance.latest.percentage' },
              highest: { $max: '$performance.latest.percentage' },
            },
          },
        ],
        items: [
          { $match: filter },
          { $sort: { 'performance.latest.gradedAt': -1, _id: 1 } },
          { $skip: skip },
          { $limit: limit },
          { $project: { ...studentFields, studentId: '$_id', batch: 1 } },
        ],
        total: [{ $match: filter }, { $count: 'count' }],
      },
    },
  ]);
  const byBatch = new Map(report.batches.map(({ _id, ...row }) => [_id, row]));
  return {
    batches: batches.map((name) => ({
      name,
      ...(byBatch.get(name) ?? {
        eligible: 0,
        graded: 0,
        attempts: 0,
        average: null,
        highest: null,
      }),
    })),
    items: report.items,
    total: report.total[0]?.count ?? 0,
  };
}

// Filter before the lookup and return individual documents so a full batch isn't
// limited to a single MongoDB facet document or the current page of results.
export async function exportMockResults(id, user, { batch }) {
  const { title, students, results } = await resultScope(id, user, batch);
  const items = await User.aggregate([
    ...studentPerformance({ ...students, batch }, results),
    { $match: { 'performance.attempts': { $gt: 0 } } },
    { $sort: { fullName: 1, _id: 1 } },
    { $project: studentFields },
    { $unset: 'latest._id' },
  ]);
  return { title, batch, items };
}

export async function mockStudentResults({ id, studentId }, user, query) {
  const { students, results } = await resultScope(id, user);
  const student = await User.findOne({ $and: [students, { _id: studentId }] })
    .select('_id')
    .lean();
  if (!student) throw ApiError.notFound('Student results not found');
  const { skip, limit } = toMongoPagination(query);
  const [history] = await Result.aggregate([
    { $match: { ...results, studentId: student._id } },
    { $sort: newestFirst },
    {
      $facet: {
        items: [{ $skip: skip }, { $limit: limit }, { $project: resultFields }],
        total: [{ $count: 'count' }],
      },
    },
  ]);
  if (!history.total.length) throw ApiError.notFound('Student results not found');
  return { items: history.items, total: history.total[0].count };
}
