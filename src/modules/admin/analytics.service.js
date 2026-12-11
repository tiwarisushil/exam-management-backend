import { subjectResults } from '#modules/reports/subject-results.js';
import { z } from 'zod';
import { ATTEMPT_SOURCE, EXAM_STATUS, ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { managedMockFilter, MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Organisation } from '#modules/organisations/models.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { withPlatformScope } from '#modules/organisations/platform-scope.js';
import { PlatformQuestion, Question } from '#modules/questions/question.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User } from '#modules/users/user.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { listBatches } from '#modules/batches/batch.service.js';
import { ApiError } from '#utils/api-error.js';
import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { getIndividualPerformance } from '#modules/reports/individual-performance.service.js';
import { objectIdSchema } from '#utils/validators.js';
import { paginationQuerySchema } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import {
  getAttemptResult,
  integritySubmitReason,
  listStudentAttemptHistory,
} from '#modules/reports/report.service.js';
import { listTeacherMetrics } from './admin.service.js';

const day = 86_400_000;
const periods = z.enum(['7', '30', '90']).default('30').transform(Number);
export const analyticsQuery = paginationQuerySchema.extend({
  days: periods,
  source: z.enum(['exam', 'mock_exam']).optional(),
  batch: z.string().trim().min(1).max(50).optional(),
  view: z.enum(['overview', 'students', 'exams', 'teachers', 'curriculum']).default('overview'),
  id: objectIdSchema.optional(),
});
const scoreBound = z
  .string()
  .regex(/^\d{1,3}(?:\.\d{1,2})?$/, 'Use a percentage with up to two decimal places')
  .transform(Number)
  .pipe(z.number().min(0).max(100));

export const scoreRangeQuery = analyticsQuery
  .pick({ days: true, batch: true, source: true, id: true })
  .extend({ min: scoreBound, max: scoreBound })
  .refine(({ min, max }) => min <= max, {
    path: ['max'],
    message: 'Maximum percentage must be at least the minimum',
  });

export const platformAnalyticsQuery = withDateRange(
  paginationQuerySchema.extend({
    view: z.enum(['overview', 'organisations', 'individuals', 'mock-results']).default('overview'),
    days: z.enum(['30', '90']).default('90').transform(Number),
    mockExamId: objectIdSchema.optional(),
    id: objectIdSchema.optional(),
    search: z.string().trim().max(120).default(''),
  }),
  DATE_FIELDS.attempts,
)
  .refine(({ view, id }) => view !== 'overview' || !id, {
    path: ['id'],
    message: 'Select a detail view when supplying an id',
  })
  .refine(({ view, id }) => view !== 'mock-results' || !!id, {
    path: ['id'],
    message: 'Select a mock for the results view',
  })
  .refine(({ view, id, mockExamId }) => !mockExamId || (view === 'individuals' && !!id), {
    path: ['mockExamId'],
    message: 'Select an individual to view their mock activity',
  });

const scorePercent = { $multiply: [{ $divide: ['$score', '$maxScore'] }, 100] };
const sourceFilter = (source) =>
  source === 'exam'
    ? { sourceType: { $in: ['exam', null] } }
    : source
      ? { sourceType: source }
      : {};

function windowStart(days, now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * day,
  );
}

function daily(field, start) {
  return [
    { $match: { [field]: { $gte: start } } },
    {
      $group: {
        _id: { $dateToString: { date: '$' + field, format: '%Y-%m-%d' } },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ];
}

function attemptMetrics(match) {
  return ExamAttempt.aggregate([
    { $match: match },
    {
      $facet: {
        status: [
          {
            $group: {
              _id: { $ifNull: ['$sourceType', 'exam'] },
              attempts: { $sum: 1 },
              completed: { $sum: { $cond: [{ $in: ['$status', ['submitted', 'graded']] }, 1, 0] } },
              warnings: { $sum: '$integrityWarningCount' },
            },
          },
        ],
        learners: [{ $group: { _id: '$studentId' } }, { $count: 'count' }],
        trend: daily('startAt', match.startAt?.$gte ?? new Date(0)),
      },
    },
  ]).then(([row]) => ({ ...row, uniqueLearners: row.learners[0]?.count ?? 0 }));
}

function resultMetrics(match) {
  return Result.aggregate([
    { $match: match },
    {
      $facet: {
        grading: [
          {
            $group: {
              _id: null,
              graded: { $sum: 1 },
              published: { $sum: { $cond: ['$isPublished', 1, 0] } },
            },
          },
        ],
        scores: [
          { $match: { maxScore: { $gt: 0 } } },
          { $group: { _id: null, average: { $avg: scorePercent } } },
        ],
        distribution: [
          { $match: { maxScore: { $gt: 0 } } },
          {
            $bucket: {
              groupBy: scorePercent,
              boundaries: [0, 20, 40, 60, 80, 101],
              default: 'Other',
            },
          },
        ],
      },
    },
  ]).then(([row]) => ({
    ...row.grading[0],
    average: row.scores[0]?.average ?? null,
    distribution: row.distribution,
  }));
}

async function analyticsStudentScope(batch) {
  if (!batch) return {};
  return { studentId: { $in: await User.distinct('_id', { role: ROLES.STUDENT, batch }) } };
}

async function findAnalyticsPaper(id, mock) {
  const paper = await (mock ? MockExam : Exam)
    .findOne({ _id: id, ...(mock ? managedMockFilter : {}) })
    .select('title status')
    .lean();
  if (!paper) throw ApiError.notFound('Exam not found');
  return paper;
}

export async function organisationScoreRange({ days, batch, source, id, min, max }) {
  const mock = source === 'mock_exam';
  const [students, paper] = await Promise.all([
    analyticsStudentScope(batch),
    id ? findAnalyticsPaper(id, mock) : null,
  ]);
  const paperScope = paper
    ? { [mock ? 'mockExamId' : 'examId']: paper._id }
    : sourceFilter(source);
  const [range] = await Result.aggregate([
    {
      $match: {
        ...paperScope,
        ...students,
        gradedAt: { $gte: windowStart(days) },
        maxScore: { $gt: 0 },
      },
    },
    { $project: { percentage: { $round: [scorePercent, 2] } } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        count: {
          $sum: {
            $cond: [{ $and: [{ $gte: ['$percentage', min] }, { $lte: ['$percentage', max] }] }, 1, 0],
          },
        },
      },
    },
  ]);
  return { count: range?.count ?? 0, total: range?.total ?? 0 };
}

async function pageOf(model, filter, query, fields) {
  const [items, total] = await Promise.all([
    model
      .find(filter)
      .select(fields)
      .sort({ createdAt: -1, _id: 1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    model.countDocuments(filter),
  ]);
  return { items, total };
}

async function questionBreakdown(match) {
  const dimensions = {
    types: 'type',
    difficulty: 'difficulty',
    topics: 'topicIds',
    subjects: 'subjectId',
    boards: 'boardIds',
    classes: 'classIds',
  };
  return Question.aggregate([
    { $match: match },
    {
      $facet: Object.fromEntries(
        Object.entries(dimensions).map(([key, field]) => [
          key,
          [
            ...(field.endsWith('Ids') ? [{ $unwind: '$' + field }] : []),
            { $group: { _id: '$' + field, count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
            { $limit: 100 },
          ],
        ]),
      ),
    },
  ]).then(([row]) => row);
}

async function curriculumLabels() {
  const catalogs = await Promise.all(
    [Subject, Topic, Board, SchoolClass].map((model) => model.find().select('name').lean()),
  );
  return Object.fromEntries(catalogs.flat().map(({ _id, name }) => [String(_id), name]));
}

async function organisationCatalogue() {
  const [classes, batches, subjects, boards, classEnrolments, boardEnrolments] = await Promise.all([
    SchoolClass.find().select('name code isActive').sort('order code').lean(),
    listBatches(),
    Subject.find().select('name code isActive').sort('name _id').lean(),
    Board.find().select('name code isActive').sort('order code').lean(),
    User.aggregate([
      { $match: { role: ROLES.STUDENT } },
      {
        $lookup: {
          from: SchoolClass.collection.name,
          localField: 'batch',
          foreignField: 'code',
          pipeline: [{ $match: { deletedAt: null } }, { $project: { _id: 1 } }],
          as: 'legacyClasses',
        },
      },
      {
        $project: { classes: { $setUnion: [{ $ifNull: ['$classes', []] }, '$legacyClasses._id'] } },
      },
      { $unwind: { path: '$classes', preserveNullAndEmptyArrays: true } },
      { $group: { _id: '$classes', studentCount: { $sum: 1 } } },
    ]),
    User.aggregate([
      { $match: { role: ROLES.STUDENT } },
      { $group: { _id: '$academicProfile.boardId', studentCount: { $sum: 1 } } },
    ]),
  ]);
  const byClass = new Map(classEnrolments.map((row) => [String(row._id), row.studentCount]));
  const byBoard = new Map(boardEnrolments.map((row) => [String(row._id), row.studentCount]));
  const boardRows = boards.map((item) => ({
    ...item,
    studentCount: byBoard.get(String(item._id)) ?? 0,
  }));
  return {
    classes: classes.map((item) => ({ ...item, studentCount: byClass.get(String(item._id)) ?? 0 })),
    batches,
    subjects,
    boards: boardRows,
    unassignedClasses: byClass.get('null') ?? 0,
    unassignedBoards:
      boardEnrolments.reduce((sum, row) => sum + row.studentCount, 0) -
      boardRows.reduce((sum, row) => sum + row.studentCount, 0),
  };
}

export async function organisationAnalytics(query) {
  const start = windowStart(query.days);
  const batch = query.batch ? { batch: query.batch } : {};
  const learnerFilter = { role: 'student', ...batch };
  const source = sourceFilter(query.source);

  if (query.view === 'students' && !query.id)
    return pageOf(User, learnerFilter, query, 'fullName batch status');
  if (query.view === 'teachers') {
    if (!query.id) return listTeacherMetrics({ ...query, sort: 'questions' });
    const teacher = await User.findOne({ _id: query.id, role: 'teacher' })
      .select('fullName')
      .lean();
    if (!teacher) throw ApiError.notFound('Teacher not found');
    const filter = { createdBy: teacher._id, createdAt: { $gte: start } };
    const [breakdown, trend, labels] = await Promise.all([
      questionBreakdown(filter),
      Question.aggregate([{ $match: filter }, ...daily('createdAt', start)]),
      curriculumLabels(),
    ]);
    return { teacher, breakdown, trend, labels };
  }
  if (query.view === 'curriculum') {
    const [breakdown, labels] = await Promise.all([questionBreakdown({}), curriculumLabels()]);
    return { breakdown, labels };
  }
  if (query.view === 'exams' && !query.id) {
    const mock = query.source === 'mock_exam';
    return pageOf(
      mock ? MockExam : Exam,
      mock ? managedMockFilter : {},
      query,
      mock ? 'title thumbnailUrl status createdAt' : 'title status createdAt',
    );
  }
  if (query.view === 'students') {
    const student = await User.findOne({ ...learnerFilter, _id: query.id })
      .select('_id')
      .lean();
    if (!student) throw ApiError.notFound('Student not found');
    const filter = { ...source, startAt: { $gte: start } };
    const [history, total, scoreTrend] = await Promise.all([
      listStudentAttemptHistory(query.id, { filter, page: query.page, limit: query.limit }),
      ExamAttempt.countDocuments({ ...filter, studentId: student._id }),
      Result.aggregate([
        {
          $match: {
            ...source,
            studentId: student._id,
            gradedAt: { $gte: start },
            maxScore: { $gt: 0 },
          },
        },
        {
          $group: {
            _id: { $dateToString: { date: '$gradedAt', format: '%Y-%m-%d' } },
            count: { $avg: scorePercent },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);
    return {
      student: history.student,
      summary: history.summary,
      items: history.items,
      total,
      scoreTrend,
    };
  }

  const students = await analyticsStudentScope(query.batch);
  if (query.view === 'exams') {
    const mock = query.source === 'mock_exam';
    const exam = await findAnalyticsPaper(query.id, mock);
    const examFilter = { [mock ? 'mockExamId' : 'examId']: exam._id };
    const attemptFilter = { ...students, startAt: { $gte: start } };
    const [attempts, results, matrix] = await Promise.all([
      attemptMetrics({ ...examFilter, ...attemptFilter }),
      resultMetrics({ ...examFilter, ...students, gradedAt: { $gte: start } }),
      subjectResults(examFilter, attemptFilter, { ...query, mock }),
    ]);
    return { exam, attempts, results, ...matrix };
  }

  const [
    learners,
    exams,
    mocks,
    questions,
    attempts,
    results,
    enrolment,
    examTrend,
    mockTrend,
    questionTrend,
    catalogue,
  ] = await Promise.all([
    User.countDocuments({ role: ROLES.STUDENT }),
    Exam.countDocuments(),
    MockExam.countDocuments(managedMockFilter),
    Question.countDocuments(),
    attemptMetrics({ ...source, ...students, startAt: { $gte: start } }),
    resultMetrics({ ...source, ...students, gradedAt: { $gte: start } }),
    User.aggregate([{ $match: learnerFilter }, ...daily('createdAt', start)]),
    Exam.aggregate(daily('createdAt', start)),
    MockExam.aggregate([{ $match: managedMockFilter }, ...daily('createdAt', start)]),
    Question.aggregate(daily('createdAt', start)),
    organisationCatalogue(),
  ]);
  return {
    periodStart: start.toISOString(),
    learners,
    exams,
    mocks,
    questions,
    attempts,
    results,
    enrolment,
    examTrend,
    mockTrend,
    questionTrend,
    ...catalogue,
  };
}

async function platformScopeTotals() {
  const [mocks, questions, subjects, topics, boards, classes, individuals] = await Promise.all([
    MockExam.countDocuments(managedMockFilter),
    PlatformQuestion.countDocuments(),
    Subject.countDocuments(),
    Topic.countDocuments(),
    Board.countDocuments(),
    SchoolClass.countDocuments(),
    User.countDocuments({ role: ROLES.INDIVIDUAL }),
  ]);
  return { mocks, questions, subjects, topics, boards, classes, individuals };
}

async function platformGrowth() {
  const days = 90;
  const start = windowStart(days);
  const [organisations, [individuals, questions, mocks]] = await Promise.all([
    Organisation.aggregate(daily('createdAt', start)),
    withPlatformScope(() =>
      Promise.all([
        User.aggregate([{ $match: { role: ROLES.INDIVIDUAL } }, ...daily('createdAt', start)]),
        PlatformQuestion.aggregate(daily('createdAt', start)),
        MockExam.aggregate([{ $match: managedMockFilter }, ...daily('createdAt', start)]),
      ]),
    ),
  ]);
  return { start: start.toISOString(), days, organisations, mocks, individuals, questions };
}

async function platformParticipation() {
  const now = new Date();
  const recentStart = windowStart(30, now);
  // Enrolments are unique per learner and paper. Collapse retakes inside the lookup.
  const rows = await MockExamEnrolment.aggregate([
    { $match: { enrolledAt: { $gte: windowStart(90, now), $lte: now } } },
    {
      $lookup: {
        from: ExamAttempt.collection.name,
        localField: 'mockExamId',
        foreignField: 'mockExamId',
        let: { learner: '$studentId', enrolled: '$enrolledAt' },
        pipeline: [
          {
            $match: {
              sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
              startAt: { $lte: now },
              $expr: {
                $and: [{ $eq: ['$studentId', '$$learner'] }, { $gte: ['$startAt', '$$enrolled'] }],
              },
            },
          },
          {
            $group: {
              _id: null,
              submitted: { $max: { $cond: [{ $in: ['$status', ['submitted', 'graded']] }, 1, 0] } },
            },
          },
        ],
        as: 'progress',
      },
    },
    {
      $group: {
        _id: { paper: '$mockExamId', recent: { $gte: ['$enrolledAt', recentStart] } },
        enrolled: { $sum: 1 },
        started: { $sum: { $size: '$progress' } },
        submitted: { $sum: { $ifNull: [{ $first: '$progress.submitted' }, 0] } },
      },
    },
    {
      $lookup: {
        from: MockExam.collection.name,
        localField: '_id.paper',
        foreignField: '_id',
        pipeline: [
          { $match: { ...managedMockFilter, deletedAt: null } },
          { $project: { title: 1 } },
        ],
        as: 'paper',
      },
    },
    { $unwind: '$paper' },
  ]);

  function summarise(days) {
    const totals = { enrolled: 0, started: 0, submitted: 0 };
    const papers = new Map();
    for (const row of rows) {
      if (days === 30 && !row._id.recent) continue;
      const id = String(row.paper._id);
      const paper = papers.get(id) ?? {
        title: row.paper.title,
        href: '/analytics/mocks/' + id + '/results?days=' + days,
        enrolled: 0,
        started: 0,
        submitted: 0,
      };
      for (const stage of Object.keys(totals)) {
        totals[stage] += row[stage];
        paper[stage] += row[stage];
      }
      papers.set(id, paper);
    }
    const ranked = [...papers.values()].sort(
      (a, b) =>
        b.enrolled - a.enrolled || a.title.localeCompare(b.title) || a.href.localeCompare(b.href),
    );
    return { ...totals, papers: ranked.slice(0, 5) };
  }
  return { 30: summarise(30), 90: summarise(90) };
}

async function platformCoverage() {
  const [subjects, counts] = await Promise.all([
    Subject.find({ isActive: true }).select('name').lean(),
    Topic.aggregate([
      { $match: { isActive: true } },
      {
        $lookup: {
          from: PlatformQuestion.collection.name,
          localField: '_id',
          foreignField: 'topicIds',
          let: { subject: '$subjectId' },
          pipeline: [
            {
              $match: {
                deletedAt: null,
                isActive: true,
                $expr: { $eq: ['$subjectId', '$$subject'] },
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: 'question',
        },
      },
      {
        $group: {
          _id: '$subjectId',
          topics: { $sum: 1 },
          covered: { $sum: { $size: '$question' } },
        },
      },
    ]),
  ]);
  const bySubject = new Map(counts.map((row) => [String(row._id), row]));
  return subjects
    .map(({ _id, name }) => {
      const { topics = 0, covered = 0 } = bySubject.get(String(_id)) ?? {};
      return {
        name,
        href: '/question-bank?subjectId=' + _id,
        topics,
        covered,
        uncovered: topics - covered,
      };
    })
    .sort((a, b) => b.uncovered - a.uncovered || a.name.localeCompare(b.name));
}

function weeklyExams(field, start, end, filter = {}) {
  return Exam.aggregate([
    { $match: { ...filter, [field]: { $gte: start, $lte: end } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$' + field, unit: 'week', startOfWeek: 'monday' } },
        count: { $sum: 1 },
      },
    },
    { $project: { _id: { $dateToString: { date: '$_id', format: '%Y-%m-%d' } }, count: 1 } },
  ]);
}

async function platformOrganisationDetail(id) {
  const organisation = await Organisation.findById(id).select('name').lean();
  if (!organisation) throw ApiError.notFound('Organisation not found');
  return withOrganisation(organisation._id, async () => {
    const now = new Date();
    const currentWeek = new Date(now);
    currentWeek.setUTCHours(0, 0, 0, 0);
    currentWeek.setUTCDate(currentWeek.getUTCDate() - ((currentWeek.getUTCDay() + 6) % 7));
    const weeks = 12;
    const start = new Date(+currentWeek - (weeks - 1) * 7 * day);
    const held = {
      $or: [
        { status: EXAM_STATUS.PUBLISHED },
        { status: EXAM_STATUS.ARCHIVED, firstPublishedAt: { $ne: null } },
        { status: EXAM_STATUS.ARCHIVED, publishedAt: { $ne: null } },
      ],
    };
    const [
      mocks,
      exams,
      examsHeld,
      students,
      teachers,
      moderators,
      questions,
      subjects,
      created,
      completed,
    ] = await Promise.all([
      MockExam.countDocuments(),
      Exam.countDocuments(),
      Exam.countDocuments({ ...held, scheduleEnd: { $lte: now } }),
      User.countDocuments({ role: ROLES.STUDENT }),
      User.countDocuments({ role: ROLES.TEACHER }),
      User.countDocuments({ role: ROLES.MODERATOR }),
      Question.countDocuments(),
      Subject.countDocuments(),
      weeklyExams('createdAt', start, now),
      weeklyExams('scheduleEnd', start, now, held),
    ]);
    return {
      organisation,
      totals: { mocks, exams, examsHeld, students, teachers, moderators, questions, subjects },
      examActivity: { start: start.toISOString(), weeks, created, held: completed },
    };
  });
}

const recentMockLimit = 10;

async function recentMockActivity(enrolments, firstAttempts) {
  const activity = [
    ...enrolments.map(({ mockExamId, enrolledAt }) => ({
      mockExamId,
      at: enrolledAt,
      type: 'enrolled',
    })),
    ...firstAttempts.map(({ _id, at }) => ({ mockExamId: _id, at, type: 'first_attempt' })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, recentMockLimit);
  if (activity.length === 0) return [];
  const papers = await MockExam.find({ _id: { $in: activity.map(({ mockExamId }) => mockExamId) } })
    .setOptions({ includeDeleted: true })
    .select('title thumbnailUrl')
    .lean();
  const byId = new Map(papers.map((paper) => [String(paper._id), paper]));
  return activity.map((event) => {
    const paper = byId.get(String(event.mockExamId));
    return {
      ...event,
      title: paper?.title ?? 'Unavailable mock',
      thumbnailUrl: paper?.thumbnailUrl,
    };
  });
}

function nameFilter(field, search) {
  return search ? { $or: anyFieldContains([field], search) } : {};
}

async function platformIndividuals(query) {
  const filter = { role: ROLES.INDIVIDUAL };
  if (!query.id) {
    return pageOf(
      User,
      { ...filter, ...nameFilter('fullName', query.search) },
      query,
      'fullName email',
    );
  }

  const individual = await User.findOne({ ...filter, _id: query.id })
    .select('fullName email status createdAt academicProfile')
    .lean();
  if (!individual) throw ApiError.notFound('Individual not found');

  if (query.mockExamId) {
    const studentId = individual._id;
    const mockExamId = query.mockExamId;
    const filter = { studentId, mockExamId, sourceType: ATTEMPT_SOURCE.MOCK_EXAM };
    const [enrolment, total, mock, attempt] = await Promise.all([
      MockExamEnrolment.findOne({ studentId, mockExamId }).select('enrolledAt').lean(),
      ExamAttempt.countDocuments(filter),
      MockExam.findById(mockExamId).setOptions({ includeDeleted: true }).select('title').lean(),
      ExamAttempt.findOne(filter)
        .sort({ startAt: 1, _id: 1 })
        .skip(query.page - 1)
        .select('status startAt submittedAt integrityWarningCount')
        .lean(),
    ]);
    if (!enrolment && !total) throw ApiError.notFound('No activity for this learner and mock');
    if (!attempt && query.page > 1) throw ApiError.notFound('Attempt not found');
    const title = mock?.title ?? 'Unavailable mock';
    let result = null;
    if (attempt?.status === 'graded') {
      try {
        // Apply the same publication rules as the learner's result page.
        result = await getAttemptResult(attempt._id, { id: studentId, role: ROLES.INDIVIDUAL });
      } catch (error) {
        if (!['RESULT_PENDING', 'RESULT_UNPUBLISHED'].includes(error.code)) throw error;
      }
    }
    return {
      learnerName: individual.fullName,
      title,
      enrolledAt: enrolment?.enrolledAt ?? null,
      total,
      attempt: attempt && {
        ...attempt,
        examTitle: title,
        submitReason: integritySubmitReason(attempt),
        score: result?.score,
        maxScore: result?.maxScore,
      },
      result,
    };
  }

  const { boardId, classId } = individual.academicProfile ?? {};
  const studentId = individual._id;
  const [board, course, mocksEnrolled, [attempted], enrolments, performance] = await Promise.all([
    boardId ? Board.findById(boardId).select('name').lean() : null,
    classId ? SchoolClass.findById(classId).select('name').lean() : null,
    MockExamEnrolment.countDocuments({ studentId }),
    ExamAttempt.aggregate([
      { $match: { studentId, sourceType: ATTEMPT_SOURCE.MOCK_EXAM, mockExamId: { $ne: null } } },
      { $group: { _id: '$mockExamId', at: { $min: '$startAt' } } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          recent: [{ $sort: { at: -1, _id: 1 } }, { $limit: recentMockLimit }],
        },
      },
    ]),
    MockExamEnrolment.find({ studentId, enrolledAt: { $type: 'date' } })
      .select('mockExamId enrolledAt')
      .sort({ enrolledAt: -1, _id: 1 })
      .limit(recentMockLimit)
      .lean(),
    getIndividualPerformance(studentId, query),
  ]);
  return {
    individual: { ...individual, board: board?.name ?? null, course: course?.name ?? null },
    totals: {
      mocksEnrolled,
      mocksAttempted: attempted.total[0]?.count ?? 0,
    },
    activity: await recentMockActivity(enrolments, attempted.recent),
    performance,
  };
}

export async function platformAnalytics(query) {
  if (query.view === 'mock-results') {
    return withPlatformScope(async () => {
      const exam = await MockExam.findOne({ _id: query.id, ...managedMockFilter })
        .select('title')
        .lean();
      if (!exam) throw ApiError.notFound('Platform mock not found');
      const now = new Date();
      const enrolledSince = windowStart(query.days, now);
      const matrix = await subjectResults(
        { mockExamId: exam._id },
        { sourceType: ATTEMPT_SOURCE.MOCK_EXAM, startAt: { $gte: enrolledSince, $lte: now } },
        { ...query, mock: true, enrolledSince },
      );
      return { exam, ...matrix };
    });
  }
  if (query.view === 'organisations') {
    if (query.id) return platformOrganisationDetail(query.id);
    return pageOf(Organisation, nameFilter('name', query.search), query, 'name');
  }
  if (query.view === 'individuals') return withPlatformScope(() => platformIndividuals(query));

  const [organisations, platform, growth, participation, coverage] = await Promise.all([
    Organisation.countDocuments(),
    withPlatformScope(platformScopeTotals),
    platformGrowth(),
    withPlatformScope(platformParticipation),
    withPlatformScope(platformCoverage),
  ]);
  return {
    totals: {
      ...platform,
      organisations,
    },
    growth,
    participation,
    coverage,
  };
}
