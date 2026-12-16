import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';
import { EXAM_STATUS, QUESTION_TYPE_VALUES, ROLES } from '#config/constants.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { Question, questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { toObjectId } from '#utils/object-id.js';
import { anyFieldContains } from '#utils/search.js';

const DAY_MS = 86_400_000;
const TREND_WEEKS = 8;

/** Platform-wide counts for the admin overview. Each block is one aggregation. */
export async function getOverview() {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);
  const trendStart = startOfWeek(new Date(now.getTime() - (TREND_WEEKS - 1) * 7 * DAY_MS));

  const [users, teacherFacts, subjects, questions, trend, exams, upcoming, openNow, topTeachers] =
    await Promise.all([
      User.aggregate([
        { $group: { _id: { role: '$role', status: '$status' }, count: { $sum: 1 } } },
      ]),
      teacherHealth(thirtyDaysAgo),
      subjectCoverage(),
      questionTotals(thirtyDaysAgo),
      questionTrend(trendStart),
      Exam.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Exam.find({ status: EXAM_STATUS.PUBLISHED, scheduleStart: { $gt: now } })
        .sort('scheduleStart')
        .limit(5)
        .select('title scheduleStart scheduleEnd durationMinutes totalMarks questions')
        .lean(),
      Exam.find({
        status: EXAM_STATUS.PUBLISHED,
        scheduleStart: { $lte: now },
        scheduleEnd: { $gt: now },
      })
        .sort('scheduleEnd _id')
        .limit(5)
        .select('title scheduleEnd')
        .lean(),
      listTeacherMetrics({ page: 1, limit: 5, sort: 'questions' }),
    ]);

  return {
    generatedAt: now,
    users: summarizeUsers(users),
    teachers: teacherFacts,
    subjects,
    questions: { ...questions, weeklyTrend: fillWeeks(trend, trendStart) },
    exams: {
      openNow: openNow.map(({ _id, title, scheduleEnd }) => ({
        id: String(_id),
        title,
        scheduleEnd,
      })),
      byStatus: Object.fromEntries(
        Object.values(EXAM_STATUS).map((status) => [
          status,
          exams.find((row) => row._id === status)?.count ?? 0,
        ]),
      ),
      upcoming: upcoming.map(({ _id, questions: paper, ...exam }) => ({
        id: String(_id),
        ...exam,
        questionCount: paper.length,
      })),
    },
    topTeachers: topTeachers.items,
  };
}

/**
 * One row per teacher with authoring metrics. Questions are counted with a
 * correlated $lookup on the indexed `createdBy` field, so the cost grows with
 * the page size, not the size of the bank.
 */
export async function listTeacherMetrics({
  page = 1,
  limit = 20,
  sort = 'name',
  search,
  status,
  subjectId,
  classId,
  dateField,
  dateFrom,
  dateTo,
}) {
  const thirtyDaysAgo = new Date(Date.now() - 30 * DAY_MS);

  const match = { role: ROLES.TEACHER, ...dateMatch({ dateField, dateFrom, dateTo }, DATE_FIELDS.accounts) };
  if (status) match.status = status;
  if (subjectId) match.subjects = toObjectId(subjectId);
  if (classId) match.classes = toObjectId(classId);
  if (search) match.$or = anyFieldContains(['fullName', 'email'], search);

  const typeCounters = Object.fromEntries(
    QUESTION_TYPE_VALUES.map((type) => [
      type,
      { $sum: { $cond: [{ $eq: ['$type', type] }, 1, 0] } },
    ]),
  );

  const [result] = await User.aggregate([
    { $match: match },
    {
      $lookup: {
        from: Question.collection.name,
        let: { teacherId: '$_id' },
        pipeline: [
          { $match: { deletedAt: null, $expr: { $eq: ['$createdBy', '$$teacherId'] } } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: ['$isActive', 1, 0] } },
              last30Days: { $sum: { $cond: [{ $gte: ['$createdAt', thirtyDaysAgo] }, 1, 0] } },
              lastQuestionAt: { $max: '$createdAt' },
              ...typeCounters,
            },
          },
        ],
        as: 'stats',
      },
    },
    {
      $lookup: {
        from: Subject.collection.name,
        localField: 'subjects',
        foreignField: '_id',
        pipeline: [
          { $match: { deletedAt: null } },
          { $project: { code: 1, name: 1, isActive: 1 } },
        ],
        as: 'subjectDocs',
      },
    },
    {
      $lookup: {
        from: SchoolClass.collection.name,
        localField: 'classes',
        foreignField: '_id',
        pipeline: [
          { $match: { deletedAt: null } },
          { $project: { code: 1, name: 1, isActive: 1, order: 1 } },
          { $sort: { order: 1, code: 1 } },
        ],
        as: 'classDocs',
      },
    },
    {
      $addFields: {
        stats: { $ifNull: [{ $first: '$stats' }, {}] },
        questionTotal: {
          $ifNull: [{ $getField: { field: 'total', input: { $first: '$stats' } } }, 0],
        },
      },
    },
    { $sort: sortStage(sort) },
    {
      $facet: {
        items: [{ $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'count' }],
      },
    },
  ]);

  return {
    items: result.items.map(toTeacherRow),
    total: result.total[0]?.count ?? 0,
  };
}

/** Subjects with how many teachers and active questions each has. */
export async function listSubjectMetrics() {
  const subjects = await Subject.aggregate([
    { $sort: { isActive: -1, code: 1 } },
    {
      $lookup: {
        from: User.collection.name,
        let: { subjectId: '$_id' },
        pipeline: [
          {
            $match: {
              deletedAt: null,
              $expr: {
                $and: [
                  { $eq: ['$role', ROLES.TEACHER] },
                  { $in: ['$$subjectId', { $ifNull: ['$subjects', []] }] },
                ],
              },
            },
          },
          { $project: { fullName: 1, status: 1 } },
        ],
        as: 'teachers',
      },
    },
    {
      $lookup: {
        from: questionBankForScope().collection.name,
        let: { subjectId: '$_id' },
        pipeline: [
          { $match: { deletedAt: null, $expr: { $eq: ['$subjectId', '$$subjectId'] } } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: ['$isActive', 1, 0] } },
            },
          },
        ],
        as: 'questionStats',
      },
    },
  ]);

  return subjects.map((subject) => {
    const stats = subject.questionStats[0] ?? { total: 0, active: 0 };
    return {
      id: String(subject._id),
      code: subject.code,
      name: subject.name,
      thumbnailUrl: subject.thumbnailUrl,
      description: subject.description ?? null,
      isActive: subject.isActive,
      createdAt: subject.createdAt,
      teacherCount: subject.teachers.length,
      teachers: subject.teachers.map((teacher) => ({
        id: String(teacher._id),
        fullName: teacher.fullName,
        status: teacher.status,
      })),
      questionCount: stats.total,
      activeQuestionCount: stats.active,
    };
  });
}

// ---------------------------------------------------------------- blocks

async function teacherHealth(thirtyDaysAgo) {
  const [row] = await User.aggregate([
    { $match: { role: ROLES.TEACHER } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        active: { $sum: { $cond: [{ $eq: ['$status', USER_STATUS.ACTIVE] }, 1, 0] } },
        withoutSubjects: {
          $sum: { $cond: [{ $eq: [{ $size: { $ifNull: ['$subjects', []] } }, 0] }, 1, 0] },
        },
        inactive30Days: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$status', USER_STATUS.ACTIVE] },
                  { $lt: [{ $ifNull: ['$lastLoginAt', new Date(0)] }, thirtyDaysAgo] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);

  const authors = await Question.distinct('createdBy', { createdAt: { $gte: thirtyDaysAgo } });

  return {
    total: row?.total ?? 0,
    active: row?.active ?? 0,
    withoutSubjects: row?.withoutSubjects ?? 0,
    notLoggedIn30Days: row?.inactive30Days ?? 0,
    authoredLast30Days: authors.length,
  };
}

async function subjectCoverage() {
  const metrics = await listSubjectMetrics();
  const active = metrics.filter((subject) => subject.isActive);

  return {
    total: metrics.length,
    active: active.length,
    archived: metrics.length - active.length,
    withoutTeachers: active
      .filter((subject) => subject.teacherCount === 0)
      .map(({ id, code, name }) => ({ id, code, name })),
    withoutQuestions: active
      .filter((subject) => subject.activeQuestionCount === 0)
      .map(({ id, code, name }) => ({ id, code, name })),
  };
}

async function questionTotals(thirtyDaysAgo) {
  const [facets] = await Question.aggregate([
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: ['$isActive', 1, 0] } },
              last30Days: { $sum: { $cond: [{ $gte: ['$createdAt', thirtyDaysAgo] }, 1, 0] } },
            },
          },
        ],
        byType: [{ $group: { _id: '$type', count: { $sum: 1 } } }],
        byDifficulty: [{ $group: { _id: '$difficulty', count: { $sum: 1 } } }],
      },
    },
  ]);

  const totals = facets.totals[0] ?? { total: 0, active: 0, last30Days: 0 };
  return {
    total: totals.total,
    active: totals.active,
    inactive: totals.total - totals.active,
    last30Days: totals.last30Days,
    byType: Object.fromEntries(facets.byType.map((row) => [row._id, row.count])),
    byDifficulty: Object.fromEntries(facets.byDifficulty.map((row) => [row._id, row.count])),
  };
}

function questionTrend(since) {
  return Question.aggregate([
    { $match: { createdAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$createdAt', unit: 'week', startOfWeek: 'monday' } },
        count: { $sum: 1 },
      },
    },
  ]);
}

// ---------------------------------------------------------------- shaping

function summarizeUsers(rows) {
  const byRole = Object.fromEntries(
    Object.values(ROLES).map((role) => [role, { active: 0, disabled: 0 }]),
  );
  for (const row of rows) {
    const bucket = byRole[row._id.role];
    if (bucket) bucket[row._id.status] = (bucket[row._id.status] ?? 0) + row.count;
  }
  return byRole;
}

function toTeacherRow(row) {
  const stats = row.stats ?? {};
  return {
    id: String(row._id),
    fullName: row.fullName,
    photo: row.photo,
    email: row.email,
    status: row.status,
    lastLoginAt: row.lastLoginAt ?? null,
    createdAt: row.createdAt,
    subjects: row.subjectDocs.map((subject) => ({
      id: String(subject._id),
      code: subject.code,
      name: subject.name,
      isActive: subject.isActive,
    })),
    classes: (row.classDocs ?? []).map((item) => ({
      id: String(item._id),
      code: item.code,
      name: item.name,
      isActive: item.isActive,
    })),
    questions: {
      total: stats.total ?? 0,
      active: stats.active ?? 0,
      last30Days: stats.last30Days ?? 0,
      lastCreatedAt: stats.lastQuestionAt ?? null,
      byType: Object.fromEntries(QUESTION_TYPE_VALUES.map((type) => [type, stats[type] ?? 0])),
    },
  };
}

function sortStage(sort) {
  switch (sort) {
    case 'questions':
      return { questionTotal: -1, fullName: 1 };
    case 'lastLogin':
      return { lastLoginAt: -1, fullName: 1 };
    case 'recent':
      return { 'stats.lastQuestionAt': -1, fullName: 1 };
    case 'newest':
      return { createdAt: -1 };
    default:
      return { fullName: 1 };
  }
}

/** Week buckets with zeros filled in, so the chart has no gaps. */
function fillWeeks(rows, start) {
  const counts = new Map(
    rows.map((row) => [new Date(row._id).toISOString().slice(0, 10), row.count]),
  );
  const weeks = [];

  for (let index = 0; index < TREND_WEEKS; index += 1) {
    const weekStart = new Date(start.getTime() + index * 7 * DAY_MS);
    const key = weekStart.toISOString().slice(0, 10);
    weeks.push({ weekStart: key, count: counts.get(key) ?? 0 });
  }
  return weeks;
}

/** Monday 00:00 UTC, matching $dateTrunc with startOfWeek: 'monday'. */
function startOfWeek(date) {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay(); // 0 = Sunday
  utc.setUTCDate(utc.getUTCDate() - ((day + 6) % 7));
  return utc;
}

/**
 * Boards with how many subjects have questions on them, and how many active
 * questions each has. Subjects are shared by every board, so both counts come
 * from the board tags on the questions.
 */
export async function listBoardMetrics() {
  const [boards, rows] = await Promise.all([
    Board.find().sort({ isActive: -1, order: 1, code: 1 }).lean(),
    questionBankForScope().aggregate([
      { $match: { isActive: true } },
      { $unwind: '$boardIds' },
      { $group: { _id: { board: '$boardIds', subject: '$subjectId' }, count: { $sum: 1 } } },
      { $group: { _id: '$_id.board', subjects: { $sum: 1 }, questions: { $sum: '$count' } } },
    ]),
  ]);

  const stats = new Map(rows.map((row) => [String(row._id), row]));

  return boards.map((item) => {
    const id = String(item._id);
    return {
      id,
      code: item.code,
      name: item.name,
      description: item.description ?? null,
      order: item.order ?? 0,
      isActive: item.isActive,
      createdAt: item.createdAt,
      subjectCount: stats.get(id)?.subjects ?? 0,
      activeQuestionCount: stats.get(id)?.questions ?? 0,
    };
  });
}

/** Classes with how many teachers, active questions and exams each has. */
export async function listClassMetrics() {
  const platform = inPlatformScope();
  const ExamModel = platform ? MockExam : Exam;
  const [classes, teacherRows, questionRows, examRows] = await Promise.all([
    SchoolClass.find().sort({ isActive: -1, order: 1, code: 1 }).lean(),
    User.aggregate([
      { $match: { role: ROLES.TEACHER } },
      { $unwind: '$classes' },
      { $group: { _id: '$classes', count: { $sum: 1 } } },
    ]),
    questionBankForScope().aggregate([
      { $match: { isActive: true } },
      { $unwind: '$classIds' },
      { $group: { _id: '$classIds', count: { $sum: 1 } } },
    ]),
    ExamModel.aggregate([
      ...(platform ? [{ $match: { ownerId: { $exists: false } } }] : []),
      { $unwind: '$classIds' },
      { $group: { _id: '$classIds', count: { $sum: 1 } } },
    ]),
  ]);

  const toMap = (rows) => new Map(rows.map((row) => [String(row._id), row.count]));
  const teachers = toMap(teacherRows);
  const questions = toMap(questionRows);
  const exams = toMap(examRows);

  return classes.map((item) => {
    const id = String(item._id);
    return {
      id,
      code: item.code,
      name: item.name,
      description: item.description ?? null,
      order: item.order ?? 0,
      isActive: item.isActive,
      createdAt: item.createdAt,
      teacherCount: teachers.get(id) ?? 0,
      activeQuestionCount: questions.get(id) ?? 0,
      examCount: exams.get(id) ?? 0,
    };
  });
}
