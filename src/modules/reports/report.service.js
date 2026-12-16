import { anyFieldContains } from '#utils/search.js';
import {
  ATTEMPT_SOURCE,
  ATTEMPT_STATUS,
  INTEGRITY_WARNING_LIMIT,
  ROLES,
} from '#config/constants.js';
import { PERMISSIONS, roleHasPermission } from '#config/permissions.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { studentGroupConditions } from '#modules/classes/student-placement.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { loadExam } from '#modules/exams/exam-rules.js';
import { Exam } from '#modules/exams/exam.model.js';
import { resultPublishQueue } from '#jobs/queues.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Result } from '#modules/reports/result.model.js';
import {
  combineSubjectPerformance,
  combineTopicPerformance,
  subjectPerformanceForPaper,
  topicPerformanceForPaper,
} from '#modules/reports/subject-performance.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';

/**
 * Reporting for moderators/admins (and students reading their own published result).
 */

export async function listExamResults(examId, query, _user) {
  const exam = await loadExam(examId);
  const { page, limit } = query;
  const { skip } = toMongoPagination({ page, limit });
  if (query.includeAttempts) {
    const stages = await examResultAttemptStages(exam._id, query);
    const [[page], analytics] = await Promise.all([
      ExamAttempt.aggregate([
        ...stages,
        {
          $facet: {
            items: [{ $skip: skip }, { $limit: limit }],
            total: [{ $count: 'count' }],
          },
        },
      ]),
      buildAnalytics(exam._id),
    ]);
    return {
      items: page.items.map(serializeAttemptResult),
      total: page.total[0]?.count ?? 0,
      analytics: resultAnalytics(exam, analytics),
    };
  }
  const filter = await resultFilter(exam._id, query);
  const [items, total, analytics] = await Promise.all([
    Result.find(filter)
      .sort({ score: -1, gradedAt: 1 })
      .skip(skip)
      .limit(limit)
      .populate('studentId', 'fullName email batch status')
      .lean(),
    Result.countDocuments(filter),
    buildAnalytics(exam._id),
  ]);

  return {
    items: items.map(serializeResultRow),
    total,
    analytics: resultAnalytics(exam, analytics),
  };
}

function resultAnalytics(exam, analytics) {
  return {
    ...analytics,
    examId: exam.id,
    title: exam.title,
    totalMarks: exam.totalMarks,
    resultsPublishedAt: exam.resultsPublishedAt ?? null,
  };
}

async function examResultAttemptStages(examId, query) {
  const { isPublished, ...filter } = await resultFilter(examId, query);
  return [
    { $match: filter },
    {
      $lookup: {
        from: Result.collection.name,
        localField: '_id',
        foreignField: 'attemptId',
        pipeline: [{ $match: { examId } }],
        as: 'result',
      },
    },
    { $set: { result: { $first: '$result' } } },
    ...(isPublished === undefined ? [] : [{ $match: { 'result.isPublished': isPublished } }]),
    { $sort: { 'result.score': -1, 'result.gradedAt': 1, startAt: -1, _id: 1 } },
    {
      $lookup: {
        from: User.collection.name,
        localField: 'studentId',
        foreignField: '_id',
        pipeline: [{ $project: { fullName: 1, email: 1, batch: 1, status: 1 } }],
        as: 'student',
      },
    },
    { $set: { student: { $first: '$student' } } },
    { $project: { status: 1, startAt: 1, submittedAt: 1, gradedAt: 1, result: 1, student: 1 } },
  ];
}

function serializeAttemptResult(row) {
  const graded = row.result;
  return {
    ...(graded ? serializeResultRow({ ...graded, studentId: row.student }) : {}),
    id: String(row._id),
    attemptId: String(row._id),
    student: row.student ?? null,
    status: row.status,
    startAt: row.startAt,
    submittedAt: row.submittedAt ?? null,
    score: graded?.score ?? null,
    maxScore: graded?.maxScore ?? null,
    isPublished: graded?.isPublished ?? null,
  };
}

async function resultFilter(examId, { batch, publishedOnly, search }) {
  const filter = { examId };
  if (publishedOnly === true) filter.isPublished = true;
  if (publishedOnly === false) filter.isPublished = false;

  if (batch || search) {
    const groups = batch ? [{ $or: await studentGroupConditions([batch]) }] : [];
    if (search) groups.push({ $or: anyFieldContains(['fullName', 'email'], search) });
    const students = await User.find({ role: 'student', $and: groups }).select('_id').lean();
    const studentIds = students.map((row) => row._id);
    filter.studentId = { $in: studentIds };
  }

  return filter;
}

export async function publishExamResults(examId, user) {
  const exam = await loadExam(examId);

  const graded = await Result.countDocuments({ examId: exam._id });
  if (graded === 0) {
    throw ApiError.badRequest('No graded results to publish yet', { code: 'NO_RESULTS' });
  }

  const pendingAttempts = await ExamAttempt.countDocuments({
    examId: exam._id,
    status: { $in: [ATTEMPT_STATUS.IN_PROGRESS, ATTEMPT_STATUS.SUBMITTED] },
  });

  await resultPublishQueue().add(
    'publish',
    { examId: exam.id, publishedBy: user.id },
    { jobId: `publish-results-${exam.id}-${Date.now()}`, removeOnComplete: true },
  );

  // Optimistic stamp so the UI can show "publishing"; worker sets the final time.
  if (!exam.resultsPublishedAt) {
    exam.resultsPublishedAt = new Date();
    await exam.save();
  }

  return {
    examId: exam.id,
    queued: true,
    gradedResults: graded,
    pendingAttempts,
    message:
      pendingAttempts > 0
        ? 'Publish queued. Some attempts are still in progress or grading.'
        : 'Publish queued.',
  };
}

export async function getAttemptResult(attemptId, user) {
  const attempt = await ExamAttempt.findById(attemptId);
  if (!attempt) throw ApiError.notFound('Attempt not found');

  const isOwner = String(attempt.studentId) === String(user.id);
  const canReadAll = roleHasPermission(user.role, PERMISSIONS.RESULT_READ_ALL);
  if (!isOwner && !canReadAll) {
    throw ApiError.forbidden('You cannot view this result');
  }

  const result = await Result.findOne({ attemptId: attempt._id }).populate(
    'studentId',
    'fullName email batch',
  );
  if (!result) {
    throw ApiError.notFound('Result not ready yet', { code: 'RESULT_PENDING' });
  }

  if (!canReadAll && !result.isPublished) {
    throw ApiError.forbidden('Results have not been published yet', { code: 'RESULT_UNPUBLISHED' });
  }

  const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM || Boolean(attempt.mockExamId);

  const [snapshot, answers, paper] = await Promise.all([
    isMock
      ? MockExamSnapshot.findOne({
          mockExamId: attempt.mockExamId,
          version: attempt.snapshotVersion,
        })
          .select('+answerKey')
          .lean()
      : ExamSnapshot.findOne({
          examId: attempt.examId,
          version: attempt.snapshotVersion,
        })
          .select('+answerKey')
          .lean(),
    AttemptAnswer.find({ attemptId: attempt._id }).lean(),
    isMock
      ? MockExam.findById(attempt.mockExamId).select('title').lean()
      : Exam.findById(attempt.examId).select('title').lean(),
  ]);

  const answerByQuestion = new Map(answers.map((row) => [String(row.questionId), row]));
  const keyByQuestion = new Map(
    (snapshot?.answerKey ?? []).map((entry) => [String(entry.questionId), entry]),
  );

  const items = [...(snapshot?.paper ?? [])]
    .sort((left, right) => left.order - right.order)
    .map((question) => {
      const questionId = String(question.questionId);
      const answerRow = answerByQuestion.get(questionId);
      const key = keyByQuestion.get(questionId);
      const isCorrect = answerRow?.isCorrect;
      const status = isCorrect === true ? 'correct' : isCorrect === false ? 'wrong' : 'unanswered';

      return {
        questionId,
        order: question.order,
        type: question.type,
        subjectId: question.subjectId ? String(question.subjectId) : null,
        subjectName: question.subjectName ?? null,
        subjectCode: question.subjectCode ?? null,
        stem: question.stem ?? '',
        media: question.media ?? [],
        options: question.options ?? [],
        ...(question.optionsInImage ? { optionsInImage: true } : {}),
        marks: question.marks,
        negativeMarks: question.negativeMarks ?? 0,
        yourAnswer: answerRow?.answer ?? null,
        correctAnswer: key?.correctAnswer ?? null,
        ...(key?.explanation ? { explanation: key.explanation } : {}),
        isCorrect: isCorrect ?? null,
        awardedMarks: answerRow?.awardedMarks ?? 0,
        status,
      };
    });
  const subjectPerformance = subjectPerformanceForPaper(snapshot?.paper, answers);
  const topicPerformance = topicPerformanceForPaper(snapshot?.paper, answers);

  return {
    ...serializeResultRow(result.toObject ? result.toObject() : result),
    title: paper?.title ?? null,
    attemptStatus: attempt.status,
    submittedAt: attempt.submittedAt,
    startAt: attempt.startAt,
    ...(canReadAll
      ? {
          integrityWarningCount: attempt.integrityWarningCount ?? 0,
          integrityLogs: (attempt.integrityLogs ?? []).map((entry) => ({
            type: entry.type,
            warningNumber: entry.warningNumber,
            at: entry.at,
            detail: entry.detail ?? null,
          })),
        }
      : {}),
    subjectPerformance,
    topicPerformance,
    items,
  };
}

export async function exportExamResultsCsv(examId, query) {
  const exam = await loadExam(examId);
  if (query.includeAttempts) {
    const stages = await examResultAttemptStages(exam._id, query);
    const cursor = ExamAttempt.aggregate(stages).cursor({ batchSize: 250 });
    return { filename: 'exam-' + examId + '-results.csv', lines: resultCsvLines(cursor, true) };
  }
  const filter = await resultFilter(exam._id, query);
  const rows = Result.find(filter)
    .sort({ score: -1, gradedAt: 1, _id: 1 })
    .populate('studentId', 'fullName email batch')
    .lean();
  return {
    filename: 'exam-' + examId + '-results.csv',
    lines: resultCsvLines(rows.cursor({ batchSize: 250 })),
  };
}

async function* resultCsvLines(cursor, includeAttempts = false) {
  const header = [
    'studentName',
    'email',
    'batch',
    'score',
    'maxScore',
    'percent',
    'correct',
    'wrong',
    'unanswered',
    'published',
    'gradedAt',
    ...(includeAttempts ? ['attemptStatus', 'startedAt', 'submittedAt'] : []),
  ];

  yield header.join(',') + '\n';
  try {
    for await (const result of cursor) {
      const row = includeAttempts ? serializeAttemptResult(result) : serializeResultRow(result);
      const percent =
        row.maxScore > 0
          ? ((row.score / row.maxScore) * 100).toFixed(2)
          : includeAttempts
            ? ''
            : '0.00';
      yield (
        [
          csv(row.student?.fullName),
          csv(row.student?.email),
          csv(row.student?.batch),
          row.score,
          row.maxScore,
          percent,
          row.correctCount,
          row.wrongCount,
          row.unansweredCount,
          row.isPublished,
          row.gradedAt ? new Date(row.gradedAt).toISOString() : '',
          ...(includeAttempts
            ? [row.status, row.startAt?.toISOString(), row.submittedAt?.toISOString()]
            : []),
        ].join(',') + '\n'
      );
    }
  } finally {
    await cursor.close();
  }
}

async function buildAnalytics(examId) {
  const [attemptCounts, resultStats] = await Promise.all([
    ExamAttempt.aggregate([
      { $match: { examId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Result.aggregate([
      { $match: { examId } },
      {
        $group: {
          _id: null,
          graded: { $sum: 1 },
          published: { $sum: { $cond: ['$isPublished', 1, 0] } },
          avgScore: { $avg: '$score' },
          maxScore: { $max: '$score' },
          minScore: { $min: '$score' },
          avgPercent: {
            $avg: {
              $cond: [
                { $gt: ['$maxScore', 0] },
                { $multiply: [{ $divide: ['$score', '$maxScore'] }, 100] },
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const byStatus = Object.fromEntries(attemptCounts.map((row) => [row._id, row.count]));
  const stats = resultStats[0] ?? {
    graded: 0,
    published: 0,
    avgScore: 0,
    maxScore: 0,
    minScore: 0,
    avgPercent: 0,
  };

  return {
    attempts: {
      inProgress: byStatus[ATTEMPT_STATUS.IN_PROGRESS] ?? 0,
      submitted: byStatus[ATTEMPT_STATUS.SUBMITTED] ?? 0,
      graded: byStatus[ATTEMPT_STATUS.GRADED] ?? 0,
      total:
        (byStatus[ATTEMPT_STATUS.IN_PROGRESS] ?? 0) +
        (byStatus[ATTEMPT_STATUS.SUBMITTED] ?? 0) +
        (byStatus[ATTEMPT_STATUS.GRADED] ?? 0),
    },
    results: {
      graded: stats.graded,
      published: stats.published,
      averageScore: Number((stats.avgScore ?? 0).toFixed(2)),
      averagePercent: Number((stats.avgPercent ?? 0).toFixed(2)),
      highestScore: stats.maxScore ?? 0,
      lowestScore: stats.minScore ?? 0,
    },
  };
}

/** Per-question facility / correctness rates for a graded exam. */
export async function getExamItemAnalysis(examId, { mock = false, attemptFilter } = {}) {
  const exam = mock ? await MockExam.findById(examId) : await loadExam(examId);
  if (!exam) throw ApiError.notFound('Mock exam not found');
  const sourceFilter = { [mock ? 'mockExamId' : 'examId']: exam._id };
  const snapshot = await (mock ? MockExamSnapshot : ExamSnapshot)
    .findOne(sourceFilter)
    .sort('-version')
    .lean();

  if (!snapshot) {
    return { examId: exam.id, title: exam.title, items: [], gradedAttempts: 0 };
  }

  const matchingAttempts = { ...sourceFilter, ...attemptFilter, status: ATTEMPT_STATUS.GRADED };
  if (attemptFilter) matchingAttempts.snapshotVersion = snapshot.version;
  const gradedAttempts = await ExamAttempt.countDocuments(matchingAttempts);

  const stats = await AttemptAnswer.aggregate([
    { $match: { examId: exam._id, awardedMarks: { $exists: true } } },
    ...(attemptFilter
      ? [
          {
            $lookup: {
              from: ExamAttempt.collection.name,
              localField: 'attemptId',
              foreignField: '_id',
              pipeline: [{ $match: matchingAttempts }, { $project: { _id: 1 } }],
              as: 'eligibleAttempt',
            },
          },
          { $match: { 'eligibleAttempt.0': { $exists: true } } },
        ]
      : []),
    {
      $group: {
        _id: '$questionId',
        answered: { $sum: { $cond: [{ $ne: ['$answer', null] }, 1, 0] } },
        correct: { $sum: { $cond: ['$isCorrect', 1, 0] } },
        wrong: {
          $sum: {
            $cond: [{ $and: [{ $ne: ['$answer', null] }, { $eq: ['$isCorrect', false] }] }, 1, 0],
          },
        },
        avgMarks: { $avg: '$awardedMarks' },
      },
    },
  ]);

  const byQuestion = new Map(stats.map((row) => [String(row._id), row]));
  const items = (snapshot.paper ?? []).map((entry) => {
    const row = byQuestion.get(String(entry.questionId));
    const answered = row?.answered ?? 0;
    const correct = row?.correct ?? 0;
    const facility = gradedAttempts > 0 ? Number(((correct / gradedAttempts) * 100).toFixed(1)) : 0;
    return {
      questionId: String(entry.questionId),
      order: entry.order,
      type: entry.type,
      marks: entry.marks,
      stemPreview: String(entry.stem ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120),
      answered,
      correct,
      wrong: row?.wrong ?? 0,
      unanswered: Math.max(0, gradedAttempts - answered),
      facilityPercent: facility,
      averageMarks: Number((row?.avgMarks ?? 0).toFixed(2)),
    };
  });

  return {
    examId: exam.id,
    title: exam.title,
    gradedAttempts,
    items,
  };
}

/**
 * Personal learner history: every attempt they started, with scores only when
 * the result is published (mocks publish immediately).
 */
export async function listStudentResults(user) {
  if (![ROLES.STUDENT, ROLES.INDIVIDUAL].includes(user.role)) {
    throw ApiError.notFound('Student not found');
  }

  const items = await listPublishedAttemptRows(user.id);
  const scored = items.filter((row) => row.percent != null);
  const cumulative = await loadCumulativePerformance(user.id, { publishedOnly: true });
  const avgPercent =
    scored.length > 0
      ? Number((scored.reduce((sum, row) => sum + row.percent, 0) / scored.length).toFixed(1))
      : 0;

  return {
    items,
    summary: {
      total: items.length,
      averagePercent: avgPercent,
      bestPercent: scored.length ? Math.max(...scored.map((row) => row.percent)) : 0,
      exams: items.filter((row) => row.sourceType === ATTEMPT_SOURCE.EXAM).length,
      mocks: items.filter((row) => row.sourceType === ATTEMPT_SOURCE.MOCK_EXAM).length,
      subjectPerformance: cumulative.subjects,
      topicPerformance: cumulative.topics,
    },
  };
}

export async function listPublishedAttemptRows(studentId, options) {
  const history = await listAttemptHistoryItems(studentId, options);
  return history.map((row) => {
    const showScore = row.isPublished && row.score != null;
    return {
      id: row.attemptId,
      attemptId: row.attemptId,
      sourceType: row.sourceType,
      examId: row.examId,
      mockExamId: row.mockExamId,
      title: row.title,
      scheduleStart: row.scheduleStart,
      status: row.status,
      startAt: row.startAt,
      submittedAt: row.submittedAt,
      score: showScore ? row.score : null,
      maxScore: showScore ? row.maxScore : null,
      percent: showScore ? row.percent : null,
      correctCount: showScore ? row.correctCount : null,
      wrongCount: showScore ? row.wrongCount : null,
      unansweredCount: showScore ? row.unansweredCount : null,
      subjectPerformance: showScore ? row.subjectPerformance : [],
      topicPerformance: showScore ? row.topicPerformance : [],
      isPublished: row.isPublished,
      gradedAt: row.gradedAt,
      publishedAt: row.isPublished ? row.publishedAt : null,
      integrityWarningCount: row.integrityWarningCount ?? 0,
      submitReason: integritySubmitReason(row),
    };
  });

}

/**
 * Staff view: every attempt this student has made (exams + mocks), with scores
 * when graded. Includes in-progress / submitted rows.
 */
export async function listStudentAttemptHistory(studentId, { filter, page = 1, limit = 200 } = {}) {
  const student = await User.findById(studentId).select('fullName email batch role status');
  if (!student || student.role !== ROLES.STUDENT) {
    throw ApiError.notFound('Student not found');
  }

  const historyItems = await listAttemptHistoryItems(student._id, { filter, page, limit });
  const cumulative = await loadCumulativePerformance(student._id);
  const items = historyItems.map((row) => ({
    ...row,
    subjectPerformance: row.status === ATTEMPT_STATUS.GRADED ? row.subjectPerformance : [],
    topicPerformance: row.status === ATTEMPT_STATUS.GRADED ? row.topicPerformance : [],
  }));
  const graded = items.filter((row) => row.status === ATTEMPT_STATUS.GRADED && row.percent != null);
  const avgPercent =
    graded.length > 0
      ? Number((graded.reduce((sum, row) => sum + row.percent, 0) / graded.length).toFixed(1))
      : 0;

  return {
    student: serializeStudentBrief(student),
    items,
    summary: {
      total: items.length,
      inProgress: items.filter((row) => row.status === ATTEMPT_STATUS.IN_PROGRESS).length,
      submitted: items.filter((row) => row.status === ATTEMPT_STATUS.SUBMITTED).length,
      graded: graded.length,
      averagePercent: avgPercent,
      bestPercent: graded.length ? Math.max(...graded.map((row) => row.percent)) : 0,
      exams: items.filter((row) => row.sourceType === ATTEMPT_SOURCE.EXAM).length,
      mocks: items.filter((row) => row.sourceType === ATTEMPT_SOURCE.MOCK_EXAM).length,
      subjectPerformance: cumulative.subjects,
      topicPerformance: cumulative.topics,
    },
  };
}

async function listAttemptHistoryItems(studentId, { filter, page = 1, limit = 200 } = {}) {
  const attempts = await ExamAttempt.find({ ...filter, studentId })
    .sort({ startAt: -1, _id: 1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();

  if (attempts.length === 0) return [];

  const attemptIds = attempts.map((row) => row._id);
  const examIds = attempts.filter((row) => row.examId).map((row) => row.examId);
  const mockIds = attempts.filter((row) => row.mockExamId).map((row) => row.mockExamId);

  const examSnapshotPairs = attempts
    .filter((row) => row.examId && row.snapshotVersion)
    .map((row) => ({ examId: row.examId, version: row.snapshotVersion }));
  const mockSnapshotPairs = attempts
    .filter((row) => row.mockExamId && row.snapshotVersion)
    .map((row) => ({ mockExamId: row.mockExamId, version: row.snapshotVersion }));

  const [results, exams, mocks, examSnapshots, mockSnapshots, answers] = await Promise.all([
    Result.find({ attemptId: { $in: attemptIds } }).lean(),
    examIds.length
      ? Exam.find({ _id: { $in: examIds } })
          .select('title scheduleStart scheduleEnd')
          .lean()
      : [],
    mockIds.length
      ? MockExam.find({ _id: { $in: mockIds } })
          .select('title')
          .lean()
      : [],
    examSnapshotPairs.length
      ? ExamSnapshot.find({ $or: examSnapshotPairs }).select('examId version paper').lean()
      : [],
    mockSnapshotPairs.length
      ? MockExamSnapshot.find({ $or: mockSnapshotPairs }).select('mockExamId version paper').lean()
      : [],
    AttemptAnswer.find({ attemptId: { $in: attemptIds } })
      .select('attemptId questionId awardedMarks')
      .lean(),
  ]);

  const resultByAttempt = new Map(results.map((row) => [String(row.attemptId), row]));
  const examById = new Map(exams.map((row) => [String(row._id), row]));
  const mockById = new Map(mocks.map((row) => [String(row._id), row]));
  const snapshotByVersion = new Map([
    ...examSnapshots.map((snapshot) => [`exam:${snapshot.examId}:${snapshot.version}`, snapshot]),
    ...mockSnapshots.map((snapshot) => [
      `mock:${snapshot.mockExamId}:${snapshot.version}`,
      snapshot,
    ]),
  ]);
  const answersByAttempt = new Map();
  for (const answer of answers) {
    const key = String(answer.attemptId);
    const rows = answersByAttempt.get(key) ?? [];
    rows.push(answer);
    answersByAttempt.set(key, rows);
  }

  return attempts.map((attempt) => {
    const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM || Boolean(attempt.mockExamId);
    const paper = isMock
      ? mockById.get(String(attempt.mockExamId))
      : examById.get(String(attempt.examId));
    const result = resultByAttempt.get(String(attempt._id));
    const snapshot = snapshotByVersion.get(
      `${isMock ? 'mock' : 'exam'}:${isMock ? attempt.mockExamId : attempt.examId}:${attempt.snapshotVersion}`,
    );
    const score = result?.score ?? attempt.score ?? null;
    const maxScore = result?.maxScore ?? attempt.maxScore ?? null;
    const percent =
      score != null && maxScore > 0 ? Number(((score / maxScore) * 100).toFixed(1)) : null;

    return {
      attemptId: String(attempt._id),
      sourceType: isMock ? ATTEMPT_SOURCE.MOCK_EXAM : ATTEMPT_SOURCE.EXAM,
      examId: attempt.examId ? String(attempt.examId) : null,
      mockExamId: attempt.mockExamId ? String(attempt.mockExamId) : null,
      title: paper?.title ?? (isMock ? 'Mock exam' : 'Exam'),
      scheduleStart: paper?.scheduleStart ?? null,
      scheduleEnd: paper?.scheduleEnd ?? null,
      status: attempt.status,
      startAt: attempt.startAt,
      serverEndAt: attempt.serverEndAt,
      submittedAt: attempt.submittedAt ?? null,
      gradedAt: attempt.gradedAt ?? result?.gradedAt ?? null,
      publishedAt: result?.publishedAt ?? null,
      score,
      maxScore,
      percent,
      correctCount: result?.correctCount ?? null,
      wrongCount: result?.wrongCount ?? null,
      unansweredCount: result?.unansweredCount ?? null,
      subjectPerformance:
        attempt.status === ATTEMPT_STATUS.GRADED
          ? subjectPerformanceForPaper(snapshot?.paper, answersByAttempt.get(String(attempt._id)))
          : [],
      topicPerformance:
        attempt.status === ATTEMPT_STATUS.GRADED
          ? topicPerformanceForPaper(snapshot?.paper, answersByAttempt.get(String(attempt._id)))
          : [],
      isPublished: result ? Boolean(result.isPublished) : false,
      integrityWarningCount: attempt.integrityWarningCount ?? 0,
      integrityLogs: (attempt.integrityLogs ?? []).map((entry) => ({
        type: entry.type,
        warningNumber: entry.warningNumber,
        at: entry.at,
        detail: entry.detail ?? null,
      })),
      submitReason: integritySubmitReason(attempt),
    };
  });
}

export async function loadCumulativeSubjectPerformance(studentId, options) {
  return (await loadCumulativePerformance(studentId, options)).subjects;
}

/** Lifetime subject and topic/subtopic totals across a student's graded attempts. */
export async function loadCumulativePerformance(studentId, { publishedOnly = false, filter } = {}) {
  const empty = { subjects: [], topics: [] };
  const attempts = await ExamAttempt.find({ ...filter, studentId, status: ATTEMPT_STATUS.GRADED })
    .select('_id examId mockExamId snapshotVersion sourceType')
    .lean();
  if (!attempts.length) return empty;

  let eligibleAttempts = attempts;
  if (publishedOnly) {
    const published = await Result.find({
      attemptId: { $in: attempts.map((attempt) => attempt._id) },
      isPublished: true,
    })
      .select('attemptId')
      .lean();
    const publishedIds = new Set(published.map((result) => String(result.attemptId)));
    eligibleAttempts = attempts.filter((attempt) => publishedIds.has(String(attempt._id)));
  }
  if (!eligibleAttempts.length) return empty;

  const examPairs = eligibleAttempts
    .filter((attempt) => attempt.examId && attempt.snapshotVersion)
    .map((attempt) => ({ examId: attempt.examId, version: attempt.snapshotVersion }));
  const mockPairs = eligibleAttempts
    .filter((attempt) => attempt.mockExamId && attempt.snapshotVersion)
    .map((attempt) => ({ mockExamId: attempt.mockExamId, version: attempt.snapshotVersion }));
  const attemptIds = eligibleAttempts.map((attempt) => attempt._id);
  const [examSnapshots, mockSnapshots, answers] = await Promise.all([
    examPairs.length
      ? ExamSnapshot.find({ $or: examPairs }).select('examId version paper').lean()
      : [],
    mockPairs.length
      ? MockExamSnapshot.find({ $or: mockPairs }).select('mockExamId version paper').lean()
      : [],
    AttemptAnswer.find({ attemptId: { $in: attemptIds } })
      .select('attemptId questionId awardedMarks')
      .lean(),
  ]);
  const snapshots = new Map([
    ...examSnapshots.map((snapshot) => [`exam:${snapshot.examId}:${snapshot.version}`, snapshot]),
    ...mockSnapshots.map((snapshot) => [
      `mock:${snapshot.mockExamId}:${snapshot.version}`,
      snapshot,
    ]),
  ]);
  const answersByAttempt = new Map();
  for (const answer of answers) {
    const key = String(answer.attemptId);
    const rows = answersByAttempt.get(key) ?? [];
    rows.push(answer);
    answersByAttempt.set(key, rows);
  }

  const perAttempt = eligibleAttempts.map((attempt) => {
    const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM || Boolean(attempt.mockExamId);
    const snapshot = snapshots.get(
      `${isMock ? 'mock' : 'exam'}:${isMock ? attempt.mockExamId : attempt.examId}:${attempt.snapshotVersion}`,
    );
    const rows = answersByAttempt.get(String(attempt._id));
    return {
      subjectPerformance: subjectPerformanceForPaper(snapshot?.paper, rows),
      topicPerformance: topicPerformanceForPaper(snapshot?.paper, rows),
    };
  });
  return {
    subjects: combineSubjectPerformance(perAttempt),
    topics: combineTopicPerformance(perAttempt),
  };
}

/**
 * Staff view: who participated in an exam — every attempt with score when graded.
 */
export async function listExamParticipation(examId) {
  const exam = await loadExam(examId);

  const attempts = await ExamAttempt.find({ examId: exam._id })
    .sort({ startAt: -1 })
    .populate('studentId', 'fullName email batch status')
    .lean();

  const results = await Result.find({ examId: exam._id }).lean();
  const resultByAttempt = new Map(results.map((row) => [String(row.attemptId), row]));

  const items = attempts.map((attempt) => {
    const result = resultByAttempt.get(String(attempt._id));
    const score = result?.score ?? attempt.score ?? null;
    const maxScore = result?.maxScore ?? attempt.maxScore ?? exam.totalMarks ?? null;
    const percent =
      score != null && maxScore > 0 ? Number(((score / maxScore) * 100).toFixed(1)) : null;

    return {
      attemptId: String(attempt._id),
      status: attempt.status,
      startAt: attempt.startAt,
      serverEndAt: attempt.serverEndAt,
      submittedAt: attempt.submittedAt ?? null,
      gradedAt: attempt.gradedAt ?? result?.gradedAt ?? null,
      score,
      maxScore,
      percent,
      correctCount: result?.correctCount ?? null,
      wrongCount: result?.wrongCount ?? null,
      unansweredCount: result?.unansweredCount ?? null,
      isPublished: result ? Boolean(result.isPublished) : false,
      student: attempt.studentId
        ? {
            id: String(attempt.studentId._id ?? attempt.studentId.id),
            fullName: attempt.studentId.fullName,
            email: attempt.studentId.email,
            batch: attempt.studentId.batch ?? null,
            status: attempt.studentId.status,
          }
        : null,
    };
  });

  const graded = items.filter((row) => row.percent != null);
  const avgPercent =
    graded.length > 0
      ? Number((graded.reduce((sum, row) => sum + row.percent, 0) / graded.length).toFixed(1))
      : 0;

  return {
    examId: exam.id,
    title: exam.title,
    totalMarks: exam.totalMarks,
    items,
    summary: {
      participants: items.length,
      inProgress: items.filter((row) => row.status === ATTEMPT_STATUS.IN_PROGRESS).length,
      submitted: items.filter((row) => row.status === ATTEMPT_STATUS.SUBMITTED).length,
      graded: items.filter((row) => row.status === ATTEMPT_STATUS.GRADED).length,
      averagePercent: avgPercent,
      highestPercent: graded.length ? Math.max(...graded.map((row) => row.percent)) : 0,
      lowestPercent: graded.length ? Math.min(...graded.map((row) => row.percent)) : 0,
    },
  };
}

function serializeStudentBrief(student) {
  return {
    id: String(student._id ?? student.id),
    fullName: student.fullName,
    email: student.email,
    batch: student.batch ?? null,
    status: student.status,
  };
}

/** Human-readable reason for integrity strikes / forced submit. */
export function integritySubmitReason(row) {
  const count = row.integrityWarningCount ?? 0;
  if (count >= INTEGRITY_WARNING_LIMIT) {
    return `Auto-submitted after ${INTEGRITY_WARNING_LIMIT} integrity warnings (left fullscreen / switched tab)`;
  }
  if (count > 0) {
    return `${count} integrity warning${count === 1 ? '' : 's'} (fullscreen / tab)`;
  }
  return null;
}

function serializeResultRow(row) {
  const student = row.studentId;
  return {
    id: String(row._id),
    attemptId: String(row.attemptId),
    sourceType: row.sourceType ?? ATTEMPT_SOURCE.EXAM,
    examId: row.examId ? String(row.examId) : null,
    mockExamId: row.mockExamId ? String(row.mockExamId) : null,
    score: row.score,
    maxScore: row.maxScore,
    correctCount: row.correctCount,
    wrongCount: row.wrongCount,
    unansweredCount: row.unansweredCount,
    isPublished: row.isPublished,
    publishedAt: row.publishedAt ?? null,
    gradedAt: row.gradedAt,
    student: student
      ? {
          id: String(student._id ?? student.id),
          fullName: student.fullName,
          email: student.email,
          batch: student.batch ?? null,
          status: student.status,
        }
      : null,
  };
}

function csv(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}
