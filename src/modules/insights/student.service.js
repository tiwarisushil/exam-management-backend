import { ATTEMPT_STATUS, EXAM_STATUS, INTEGRITY_WARNING_LIMIT, ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { studentAssignmentGroups } from '#modules/classes/student-placement.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { LearningAttempt, readLearningAttempts } from '#modules/learning/performance.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { attemptScope, since, subjectScope } from './scope.js';
import {
  curriculum,
  finishReason,
  groupBy,
  mean,
  minutesUsed,
  percent,
  rankAgainst,
  round,
  stdDev,
  studentTopicPerformance,
  tally,
  unpack,
} from './stats.js';

const kindFilter = (kind) =>
  kind === 'exam'
    ? { examId: { $type: 'objectId' } }
    : kind === 'mock'
      ? { mockExamId: { $type: 'objectId' } }
      : {};

async function loadStudent(viewer, studentId) {
  const student = await User.findById(studentId)
    .select('fullName batch classes registrationNumber role academicProfile')
    .lean();
  if (!student || ![ROLES.STUDENT, ROLES.INDIVIDUAL].includes(student.role))
    throw ApiError.notFound('Student not found');
  if (viewer.self && String(student._id) !== viewer.id) throw ApiError.forbidden();
  if (viewer.teacher && !viewer.batchNames.includes(student.batch))
    throw ApiError.forbidden('This student is not in one of your batches');
  return student;
}

/** First graded attempt score per student for each paper, used for ranks and paper averages. */
export async function paperScores(examIds, mockIds, publishedOnly) {
  if (!examIds.length && !mockIds.length) return new Map();
  const published = publishedOnly ? { isPublished: true } : {};
  const results = await Result.find({
    $or: [
      ...(examIds.length ? [{ examId: { $in: examIds } }] : []),
      ...(mockIds.length ? [{ mockExamId: { $in: mockIds } }] : []),
    ],
    ...published,
  })
    .select('examId mockExamId studentId score maxScore gradedAt')
    .sort({ gradedAt: 1 })
    .lean();
  const byPaper = new Map();
  for (const r of results) {
    const paperId = String(r.examId ?? r.mockExamId);
    if (!byPaper.has(paperId)) byPaper.set(paperId, new Map());
    const students = byPaper.get(paperId);
    const studentId = String(r.studentId);
    if (!students.has(studentId))
      students.set(studentId, r.maxScore > 0 ? (100 * r.score) / r.maxScore : 0);
  }
  return byPaper;
}

export async function studentAnalytics(viewer, studentId, { kind = 'all', days = 0 } = {}) {
  const student = await loadStudent(viewer, studentId);
  const from = since(days);
  const attempts = await ExamAttempt.find({
    studentId: student._id,
    ...attemptScope(viewer),
    ...kindFilter(kind),
    ...(from && { startAt: { $gte: from } }),
  })
    .select(
      'studentId examId mockExamId status startAt submittedAt serverEndAt integrityWarningCount snapshotVersion',
    )
    .sort({ startAt: 1 })
    .lean();

  const results = attempts.length
    ? await Result.find({
        attemptId: { $in: attempts.map((a) => a._id) },
        ...(viewer.self && { isPublished: true }),
      })
        .select('attemptId score maxScore correctCount wrongCount unansweredCount isPublished')
        .lean()
    : [];
  const resultByAttempt = new Map(results.map((r) => [String(r.attemptId), r]));

  const examIds = [...new Set(attempts.filter((a) => a.examId).map((a) => String(a.examId)))];
  const mockIds = [
    ...new Set(attempts.filter((a) => a.mockExamId).map((a) => String(a.mockExamId))),
  ];
  const [exams, mocks, scores] = await Promise.all([
    examIds.length
      ? Exam.find({ _id: { $in: examIds } })
          .select('title passPercent durationMinutes')
          .setOptions({ includeDeleted: true })
          .lean()
      : [],
    mockIds.length
      ? MockExam.find({ _id: { $in: mockIds } })
          .select('title passPercent durationMinutes ownerId')
          .setOptions({ includeDeleted: true })
          .lean()
      : [],
    paperScores(examIds, mockIds, viewer.self),
  ]);
  const paperById = new Map([...exams, ...mocks].map((p) => [String(p._id), p]));

  const attemptNumber = new Map();
  const papers = attempts.map((attempt) => {
    const paperId = String(attempt.examId ?? attempt.mockExamId);
    const paper = paperById.get(paperId);
    const number = (attemptNumber.get(paperId) ?? 0) + 1;
    attemptNumber.set(paperId, number);
    const result = resultByAttempt.get(String(attempt._id));
    const passPercent = paper?.passPercent ?? viewer.defaultPassPercent;
    const row = {
      attemptId: String(attempt._id),
      paperId,
      kind: attempt.examId ? 'exam' : 'mock',
      title: paper?.title ?? (attempt.examId ? 'Exam' : 'Mock'),
      practice: Boolean(paper?.ownerId),
      date: attempt.submittedAt ?? attempt.startAt,
      attemptNumber: number,
      status: result
        ? 'graded'
        : attempt.status === ATTEMPT_STATUS.IN_PROGRESS
          ? 'in_progress'
          : 'pending',
      passPercent,
      warnings: attempt.integrityWarningCount ?? 0,
      minutes: minutesUsed(attempt),
      durationMinutes: paper?.durationMinutes ?? null,
      finish: attempt.submittedAt ? finishReason(attempt, INTEGRITY_WARNING_LIMIT) : null,
    };
    if (!result) return row;
    const pct = result.maxScore > 0 ? (100 * result.score) / result.maxScore : 0;
    const everyone = scores.get(paperId) ?? new Map();
    const others = [...everyone].filter(([id]) => id !== String(student._id)).map(([, v]) => v);
    Object.assign(row, {
      score: result.score,
      maxScore: result.maxScore,
      percent: round(pct),
      passed: pct >= passPercent,
      correct: result.correctCount,
      wrong: result.wrongCount,
      skipped: result.unansweredCount,
      paperAverage: round(mean([...everyone.values()])),
      participants: everyone.size,
      ...(number === 1 && others.length ? rankAgainst(pct, others) : {}),
    });
    return row;
  });

  const graded = papers.filter((p) => p.status === 'graded');
  const percents = graded.map((p) => p.percent);
  const [previous, latest] =
    graded.slice(-2).length === 2 ? graded.slice(-2) : [null, graded.at(-1)];
  const ranked = graded.filter((p) => p.rank);
  const summary = {
    attempts: graded.length,
    papers: new Set(graded.map((p) => p.paperId)).size,
    average: round(mean(percents)),
    best: round(percents.length ? Math.max(...percents) : null),
    latest: latest?.percent ?? null,
    change: previous && latest ? round(latest.percent - previous.percent) : null,
    passed: graded.filter((p) => p.passed).length,
    passRate: round(percent(graded.filter((p) => p.passed).length, graded.length)),
    aboveAverage: graded.filter((p) => p.paperAverage != null && p.percent > p.paperAverage).length,
    spread: round(stdDev(percents)),
    latestRank: ranked.length
      ? (({ rank, of, percentile, title }) => ({ rank, of, percentile, title }))(ranked.at(-1))
      : null,
    averagePercentile: round(mean(ranked.map((p) => p.percentile))),
    warnings: graded.reduce((sum, p) => sum + p.warnings, 0),
  };

  // Topic, difficulty and answering behaviour from the analytics projection.
  const docs = graded.length
    ? await LearningAttempt.find({ attemptId: { $in: graded.map((p) => p.attemptId) } }).lean()
    : [];
  const projectedIds = new Set(docs.map((doc) => String(doc.attemptId)));
  const missing = attempts.filter((attempt) => {
    const id = String(attempt._id);
    return resultByAttempt.has(id) && !projectedIds.has(id);
  });
  const fallback = await readLearningAttempts(missing);
  const rows = unpack([...docs, ...fallback], { subjectIds: subjectScope(viewer) });
  const breakdown = curriculum(rows, viewer.thresholds);
  const answering = tally(rows);
  const used = graded
    .filter((p) => p.minutes != null && p.durationMinutes)
    .map((p) => (100 * p.minutes) / p.durationMinutes);
  const time = {
    averageSecondsPerQuestion: answering.averageSeconds,
    averageTimeUsedPercent: round(mean(used)),
    ranOutOfTime: graded.filter((p) => p.finish === 'time_up').length,
  };

  const missed = await missedExams(student, attempts, from);

  const retakes = [
    ...groupBy(
      graded.filter((p) => p.kind === 'mock'),
      (p) => p.paperId,
    ),
  ]
    .filter(([, list]) => list.length > 1)
    .map(([paperId, list]) => ({
      paperId,
      title: list[0].title,
      attempts: list.length,
      first: list[0].percent,
      best: Math.max(...list.map((p) => p.percent)),
      latest: list.at(-1).percent,
    }));

  // Marks-based topic and subtopic proficiency, the same measure as subject performance.
  const marks = studentTopicPerformance(rows, new Map(), viewer.thresholds);
  const own = marks.students[0];
  const topicPerformance = own
    ? marks.topics
        .filter((t) => own.topics[t.topicId])
        .map((t) => ({
          topicId: t.topicId,
          name: t.name,
          subjectName: t.subjectName,
          ...own.topics[t.topicId],
          attempts: own.topics[t.topicId].papers,
          subtopics: t.subtopics
            .filter((s) => own.subtopics[s.subtopicId])
            .map((s) => ({
              ...s,
              ...own.subtopics[s.subtopicId],
              attempts: own.subtopics[s.subtopicId].papers,
            })),
        }))
    : [];

  const strengths = topicPerformance
    .filter((t) => ['strong', 'good'].includes(t.band))
    .sort((a, b) => b.proficiencyPercent - a.proficiencyPercent)
    .slice(0, 3);
  const weaknesses = topicPerformance
    .filter((t) => ['needs_help', 'fair'].includes(t.band))
    .sort((a, b) => a.proficiencyPercent - b.proficiencyPercent)
    .slice(0, 3);

  const classNames = student.classes?.length
    ? (
        await SchoolClass.find({ _id: { $in: student.classes } })
          .select('name')
          .lean()
      ).map((c) => c.name)
    : [];

  const result = {
    student: {
      id: String(student._id),
      name: student.fullName,
      batch: student.batch ?? null,
      classes: classNames,
      registrationNumber: student.registrationNumber ?? null,
    },
    self: Boolean(viewer.self),
    summary,
    papers: [...papers].reverse(),
    trend: graded.map((p) => ({
      attemptId: p.attemptId,
      date: p.date,
      title: p.title,
      kind: p.kind,
      percent: p.percent,
      paperAverage: p.paperAverage,
    })),
    subjects: breakdown.subjects,
    topics: breakdown.topics,
    topicPerformance,
    difficulty: breakdown.difficulty,
    strengths,
    weaknesses,
    answering,
    time,
    missed,
    retakes,
    hasQuestionData: rows.length > 0,
  };
  result.insights = studentInsights(result);
  return result;
}

async function missedExams(student, attempts, from) {
  if (student.role !== ROLES.STUDENT) return [];
  const groups = await studentAssignmentGroups(student);
  const assigned = await ExamAssignment.distinct('examId', {
    $or: [{ studentId: student._id }, ...(groups.length ? [{ batch: { $in: groups } }] : [])],
  });
  if (!assigned.length) return [];
  const attempted = new Set(attempts.filter((a) => a.examId).map((a) => String(a.examId)));
  const now = new Date();
  const exams = await Exam.find({
    _id: { $in: assigned },
    status: { $in: [EXAM_STATUS.PUBLISHED, EXAM_STATUS.ARCHIVED] },
    scheduleEnd: { $lt: now, ...(from && { $gte: from }) },
    excludedStudentIds: { $ne: student._id },
  })
    .select('title scheduleStart scheduleEnd')
    .sort({ scheduleEnd: -1 })
    .lean();
  // Attempts outside the period still count as attended.
  const anyAttempt = new Set(
    (
      await ExamAttempt.find({ studentId: student._id, examId: { $in: exams.map((e) => e._id) } })
        .select('examId')
        .lean()
    ).map((a) => String(a.examId)),
  );
  return exams
    .filter((e) => !attempted.has(String(e._id)) && !anyAttempt.has(String(e._id)))
    .map((e) => ({ examId: String(e._id), title: e.title, date: e.scheduleStart }));
}

export function studentInsights({
  self,
  summary,
  strengths,
  weaknesses,
  missed,
  time,
  retakes,
  trend,
}) {
  const you = self ? 'You' : 'This student';
  const out = [];
  if (!summary.attempts) {
    out.push({
      tone: 'info',
      text: self
        ? 'No published results in this period yet. Your analytics appear after your first graded paper.'
        : 'No graded papers in this period.',
    });
    if (missed.length)
      out.push({
        tone: 'bad',
        text: `${you} missed ${missed.length} assigned exam${missed.length > 1 ? 's' : ''}.`,
      });
    return out;
  }
  if (summary.change != null && Math.abs(summary.change) >= 5)
    out.push({
      tone: summary.change > 0 ? 'good' : 'bad',
      text: `Latest score ${summary.change > 0 ? 'rose' : 'fell'} by ${Math.abs(summary.change)} points compared with the previous paper.`,
    });
  if (summary.latestRank)
    out.push({
      tone:
        summary.latestRank.percentile >= 75
          ? 'good'
          : summary.latestRank.percentile >= 40
            ? 'info'
            : 'watch',
      text: `Ranked ${summary.latestRank.rank} of ${summary.latestRank.of} in ${summary.latestRank.title}, ahead of ${summary.latestRank.percentile}% of students.`,
    });
  if (strengths[0])
    out.push({
      tone: 'good',
      text: `Strongest topic: ${strengths[0].name} (${strengths[0].proficiencyPercent}% proficiency).`,
    });
  if (weaknesses[0])
    out.push({
      tone: 'bad',
      text: `Needs most practice: ${weaknesses[0].name} (${weaknesses[0].proficiencyPercent}% proficiency).`,
    });
  if (missed.length)
    out.push({
      tone: 'bad',
      text: `${you} missed ${missed.length} assigned exam${missed.length > 1 ? 's' : ''}.`,
    });
  if (time.ranOutOfTime >= 2)
    out.push({
      tone: 'watch',
      text: `Ran out of time in ${time.ranOutOfTime} papers. Practise timed papers.`,
    });
  const improved = retakes.filter((r) => r.best > r.first);
  if (improved.length)
    out.push({
      tone: 'good',
      text: `Improved on ${improved.length} retaken mock${improved.length > 1 ? 's' : ''}.`,
    });
  if (trend.length >= 3 && summary.spread != null && summary.spread >= 20)
    out.push({ tone: 'watch', text: 'Scores vary a lot from paper to paper.' });
  return out.slice(0, 6);
}
