import { ATTEMPT_STATUS, INTEGRITY_WARNING_LIMIT, ROLES } from '#config/constants.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Batch } from '#modules/batches/batch.model.js';
import { studentGroupConditions, legacyClassesByBatch } from '#modules/classes/student-placement.js';
import { getAssignmentTargets } from '#modules/exams/exam-assignment.service.js';
import { Exam } from '#modules/exams/exam.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { resolveGroups } from '#modules/exams/paper-audience.js';
import { Performance, performanceRows } from '#modules/learning/performance.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { attemptScope, requireStaff, subjectScope } from './scope.js';
import {
  curriculum,
  discrimination,
  finishReason,
  groupBy,
  mean,
  median,
  minutesUsed,
  observedDifficulty,
  percent,
  quantile,
  questionFlags,
  rankAll,
  round,
  scoreBands,
  stdDev,
  studentTopicPerformance,
  tally,
} from './stats.js';

export const KINDS = { exam: 'exam', mock: 'mock' };

export async function loadPaper(kind, id) {
  const paper =
    kind === KINDS.exam
      ? await Exam.findById(id)
          .select(
            'title totalMarks durationMinutes scheduleStart scheduleEnd status passPercent resultsPublishedAt excludedStudentIds questions publishedAt',
          )
          .lean()
      : await MockExam.findById(id)
          .select(
            'title totalMarks durationMinutes status passPercent excludedStudentIds organisationAudience ownerId questions publishedAt',
          )
          .lean();
  if (!paper) throw ApiError.notFound('Paper not found');
  return paper;
}

/** Students who were expected to take the paper (null when it cannot be known). */
async function eligibleFilter(kind, paper) {
  const excluded = paper.excludedStudentIds ?? [];
  const base = { status: USER_STATUS.ACTIVE, _id: { $nin: excluded } };
  if (kind === KINDS.exam) {
    const { studentIds, batches } = await getAssignmentTargets(paper._id);
    if (!studentIds.length && !batches.length) return null;
    const classes = await legacyClassesByBatch(batches);
    const conditions = [{ _id: { $in: studentIds } }, ...(await studentGroupConditions(batches, classes))];
    return { ...base, role: ROLES.STUDENT, $or: conditions };
  }
  if (paper.ownerId) return { ...base, _id: paper.ownerId };
  const { batches = [], classIds = [] } = paper.organisationAudience ?? {};
  if (!batches.length && !classIds.length) return { ...base, role: ROLES.STUDENT };
  const { filter } = await resolveGroups({ batches, classIds: classIds.map(String) }, { validate: false });
  return { ...base, ...filter };
}

function stripHtml(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export async function paperAnalytics(viewer, kind, id, { batchId, attempt = 'first' } = {}) {
  requireStaff(viewer);
  if (viewer.teacher && batchId && !viewer.batchIds.includes(batchId))
    throw ApiError.forbidden('Choose one of your batches');
  const paper = await loadPaper(kind, id);
  const mock = kind === KINDS.mock;
  const attemptMode = mock ? attempt : 'first';
  const passPercent = paper.passPercent ?? viewer.defaultPassPercent;

  const attemptFilter = {
    [mock ? 'mockExamId' : 'examId']: paper._id,
    ...attemptScope(viewer),
    ...(batchId && { batchIds: batchId }),
  };
  const attempts = await ExamAttempt.find(attemptFilter)
    .select(
      'studentId examId mockExamId status startAt submittedAt serverEndAt batchIds snapshotVersion integrityWarningCount integrityLogs.type',
    )
    .lean();
  const results = attempts.length
    ? await Result.find({ attemptId: { $in: attempts.map((a) => a._id) } })
        .select('attemptId score maxScore correctCount wrongCount unansweredCount isPublished')
        .lean()
    : [];
  const resultByAttempt = new Map(results.map((r) => [String(r.attemptId), r]));

  // Batch filter options: the batches seen on attempts, limited to the teacher's own.
  const seenBatchIds = [...new Set(attempts.flatMap((a) => (a.batchIds ?? []).map(String)))];
  const batchOptions = await Batch.find({
    _id: { $in: viewer.teacher ? seenBatchIds.filter((b) => viewer.batchIds.includes(b)) : seenBatchIds },
  })
    .select('name')
    .sort({ name: 1 })
    .lean();
  const batchName = new Map(batchOptions.map((b) => [String(b._id), b.name]));

  // Graded attempts per student, oldest first.
  const graded = attempts
    .filter((a) => resultByAttempt.has(String(a._id)))
    .map((a) => {
      const r = resultByAttempt.get(String(a._id));
      return {
        attempt: a,
        result: r,
        studentId: String(a.studentId),
        percent: r.maxScore > 0 ? (100 * r.score) / r.maxScore : 0,
      };
    })
    .sort((x, y) => +x.attempt.startAt - +y.attempt.startAt || String(x.attempt._id).localeCompare(String(y.attempt._id)));
  const byStudent = groupBy(graded, (g) => g.studentId);
  const selected = [...byStudent.values()].flatMap((list) => {
    // Keep the earliest attempt when the best percentages tie.
    const best = list.reduce((a, b) => b.percent > a.percent ? b : a);
    list.forEach((entry, index) => {
      entry.attemptNumber = index + 1;
      entry.best = best.percent;
    });
    if (attemptMode === 'all') return list;
    if (attemptMode === 'best') return [best];
    return [attemptMode === 'latest' ? list.at(-1) : list[0]];
  });

  const studentIds = [...new Set(attempts.map((a) => String(a.studentId)))];
  const users = await User.find({ _id: { $in: studentIds } })
    .select('fullName batch registrationNumber')
    .setOptions({ includeDeleted: true })
    .lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  // Ranked student list.
  const ranked = rankAll(selected).sort((a, b) => a.rank - b.rank || a.attempt.startAt - b.attempt.startAt);
  const students = ranked.map((entry) => {
    const list = byStudent.get(entry.studentId);
    const user = userById.get(entry.studentId);
    return {
      studentId: entry.studentId,
      attemptId: String(entry.attempt._id),
      attemptNumber: entry.attemptNumber,
      name: user?.fullName ?? 'Student',
      registrationNumber: user?.registrationNumber ?? null,
      batch:
        (entry.attempt.batchIds ?? []).map((b) => batchName.get(String(b))).find(Boolean) ??
        user?.batch ??
        null,
      rank: entry.rank,
      of: entry.of,
      percentile: entry.percentile,
      score: entry.result.score,
      maxScore: entry.result.maxScore,
      percent: round(entry.percent),
      passed: entry.percent >= passPercent,
      correct: entry.result.correctCount,
      wrong: entry.result.wrongCount,
      skipped: entry.result.unansweredCount,
      minutes: minutesUsed(entry.attempt),
      finish: finishReason(entry.attempt, INTEGRITY_WARNING_LIMIT),
      warnings: entry.attempt.integrityWarningCount ?? 0,
      attempts: list.length,
      best: round(entry.best),
      published: Boolean(entry.result.isPublished),
    };
  });

  const percents = selected.map((g) => g.percent);
  const passed = students.filter((s) => s.passed).length;
  const summary = {
    students: byStudent.size,
    attempts: selected.length,
    average: round(mean(percents)),
    median: round(median(percents)),
    highest: round(percents.length ? Math.max(...percents) : null),
    lowest: round(percents.length ? Math.min(...percents) : null),
    spread: round(stdDev(percents)),
    passed,
    failed: selected.length - passed,
    passRate: round(percent(passed, selected.length)),
    percentiles: {
      p25: round(quantile(percents, 25)),
      p50: round(quantile(percents, 50)),
      p75: round(quantile(percents, 75)),
      p90: round(quantile(percents, 90)),
    },
  };

  // Participation funnel and absentees.
  let eligible = null;
  let absentees = [];
  const audience = await eligibleFilter(kind, paper);
  if (audience) {
    const scoped = {
      ...audience,
      ...(viewer.teacher && { batch: { $in: viewer.batchNames } }),
      ...(batchId && { batch: batchName.get(batchId) ?? (await Batch.findById(batchId).lean())?.name }),
    };
    const roster = await User.find(scoped).select('fullName batch').sort({ fullName: 1 }).lean();
    const started = new Set(studentIds);
    const rosterIds = new Set(roster.map((u) => String(u._id)));
    eligible = rosterIds.size + studentIds.filter((s) => !rosterIds.has(s)).length;
    absentees = roster
      .filter((u) => !started.has(String(u._id)))
      .map((u) => ({ studentId: String(u._id), name: u.fullName, batch: u.batch ?? null }));
  }
  const submittedStudents = new Set(
    attempts
      .filter((a) => [ATTEMPT_STATUS.SUBMITTED, ATTEMPT_STATUS.GRADED].includes(a.status))
      .map((a) => String(a.studentId)),
  );
  const funnel = {
    eligible,
    enrolled: mock && !paper.ownerId ? await MockExamEnrolment.countDocuments({ mockExamId: paper._id }) : null,
    started: studentIds.length,
    inProgress: new Set(
      attempts.filter((a) => a.status === ATTEMPT_STATUS.IN_PROGRESS).map((a) => String(a.studentId)),
    ).size,
    submitted: submittedStudents.size,
    graded: byStudent.size,
    published: new Set(graded.filter((g) => g.result.isPublished).map((g) => g.studentId)).size,
    absent: absentees.length,
  };

  // Question-level analysis from the analytics projection (selected attempts).
  const selectedIds = selected.map((g) => g.attempt._id);
  const rows = selectedIds.length
    ? await Performance.find({ paperId: paper._id, attemptId: { $in: selectedIds } })
        .select(
          '+optionsSelected attemptId questionId sourceQuestionId studentId outcome otherScore timeSpentSeconds awardedMarks maximumMarks subjectId subjectName topicId topicName subtopicId subtopicName difficulty',
        )
        .lean()
    : [];
  const versions = [...new Set(attempts.map((a) => a.snapshotVersion).filter(Boolean))];
  const snapshots = versions.length
    ? await (mock ? MockExamSnapshot : ExamSnapshot)
        .find({ [mock ? 'mockExamId' : 'examId']: paper._id, version: { $in: versions } })
        .select('version totalMarks paper.subjectId paper.topicId paper.subtopicId paper.subtopicName paper.sourceQuestionId paper.questionId paper.order paper.stem paper.type paper.options.key paper.subjectName paper.topicName paper.difficulty paper.marks')
        .sort({ version: 1 })
        .lean()
    : [];

  // Some graded attempts predate the projection. Recover only those attempts.
  const projected = new Set(rows.map((row) => String(row.attemptId)));
  const missing = selected.map((g) => g.attempt).filter((a) => !projected.has(String(a._id)));
  if (missing.length) {
    const byVersion = new Map(snapshots.map((snapshot) => [snapshot.version, snapshot]));
    const answers = await AttemptAnswer.find({ attemptId: { $in: missing.map((a) => a._id) } })
      .select('attemptId questionId outcome isCorrect answer awardedMarks timeSpentSeconds')
      .lean();
    const byAttempt = groupBy(answers, (answer) => answer.attemptId);
    for (const attempt of missing) {
      const snapshot = byVersion.get(attempt.snapshotVersion);
      if (!snapshot) continue;
      const grades = byAttempt.get(String(attempt._id)) ?? [];
      rows.push(...(performanceRows(attempt, snapshot, grades) ?? []));
    }
  }
  const allowedSubjects = subjectScope(viewer);
  const scopedRows = rows.filter(
    (r) => r.outcome !== 'excluded' && (!allowedSubjects || allowedSubjects.includes(String(r.subjectId))),
  );
  const byAttemptRows = groupBy(scopedRows, (row) => row.attemptId);
  for (const student of students) {
    const subjects = groupBy(byAttemptRows.get(student.attemptId) ?? [], (row) => row.subjectId);
    student.bySubject = Object.fromEntries(
      [...subjects].map(([id, items]) => {
        const { correct, wrong, questions } = tally(items);
        return [id, { right: correct, wrong, total: questions }];
      }),
    );
  }
  const breakdown = curriculum(
    scopedRows.map((r) => ({ ...r, subjectId: r.subjectId && String(r.subjectId), topicId: r.topicId && String(r.topicId), subtopicId: r.subtopicId && String(r.subtopicId) })),
    viewer.thresholds,
  );

  const questionInfo = new Map();
  for (const snapshot of snapshots)
    for (const q of snapshot.paper ?? []) questionInfo.set(String(q.questionId), q);

  const participants = byStudent.size;
  const questions = [...groupBy(scopedRows, (r) => r.questionId)]
    .map(([questionId, list]) => {
      const info = questionInfo.get(questionId) ?? {};
      const correct = list.filter((r) => r.outcome === 'correct').length;
      const wrong = list.filter((r) => r.outcome === 'incorrect').length;
      const skipped = list.length - correct - wrong;
      const wrongChoices = new Map();
      for (const r of list)
        if (r.outcome === 'incorrect')
          for (const option of r.optionsSelected ?? [])
            wrongChoices.set(option, (wrongChoices.get(option) ?? 0) + 1);
      const [topWrong] = [...wrongChoices].sort((a, b) => b[1] - a[1]);
      const timed = list.map((r) => r.timeSpentSeconds).filter((s) => Number.isFinite(s) && s > 0);
      const correctPercent = round(percent(correct, list.length));
      const q = {
        questionId,
        number: (info.order ?? 0) + 1,
        preview: stripHtml(info.stem),
        type: info.type ?? null,
        subjectName: list[0].subjectName ?? info.subjectName ?? null,
        topicName: list[0].topicName ?? info.topicName ?? null,
        difficulty: list[0].difficulty ?? info.difficulty ?? null,
        marks: info.marks ?? list[0].maximumMarks ?? null,
        responses: list.length,
        correct,
        wrong,
        skipped,
        correctPercent,
        wrongPercent: round(percent(wrong, list.length)),
        skippedPercent: round(percent(skipped, list.length)),
        averageSeconds: round(mean(timed)),
        observedDifficulty: observedDifficulty(correctPercent),
        discrimination: discrimination(
          list.map((r) => ({ correct: r.outcome === 'correct', rest: r.otherScore })),
        ),
        commonWrongAnswer: topWrong
          ? { option: topWrong[0], students: topWrong[1], percent: round(percent(topWrong[1], list.length)) }
          : null,
      };
      q.flags = questionFlags(q, participants);
      return q;
    })
    .sort((a, b) => a.number - b.number);

  // Time and integrity.
  const minutes = students.map((s) => s.minutes).filter(Number.isFinite);
  const time = {
    durationMinutes: paper.durationMinutes,
    averageMinutes: round(mean(minutes)),
    medianMinutes: round(median(minutes)),
    ranOutOfTime: students.filter((s) => s.finish === 'time_up').length,
    submittedEarly: students.filter((s) => s.finish === 'submitted').length,
    stoppedForIntegrity: students.filter((s) => s.finish === 'integrity').length,
    averageSecondsPerQuestion: round(
      mean(scopedRows.map((r) => r.timeSpentSeconds).filter((s) => Number.isFinite(s) && s > 0)),
    ),
  };
  const conduct = mock ? selected.map((g) => g.attempt) : attempts;
  const logs = conduct.flatMap((a) => a.integrityLogs ?? []);
  const integrity = {
    studentsWithWarnings: new Set(
      conduct.filter((a) => a.integrityWarningCount > 0).map((a) => String(a.studentId)),
    ).size,
    fullscreenExits: logs.filter((l) => l.type === 'fullscreen_exit').length,
    tabSwitches: logs.filter((l) => l.type === 'tab_switch').length,
  };

  // Per batch comparison inside this paper.
  const batches = [...groupBy(selected.flatMap((g) => (g.attempt.batchIds ?? []).map((b) => ({ b: String(b), g }))), (x) => x.b)]
    .filter(([b]) => batchName.has(b))
    .map(([b, list]) => {
      const values = list.map((x) => x.g.percent);
      return {
        batchId: b,
        name: batchName.get(b),
        students: new Set(list.map(({ g }) => g.studentId)).size,
        attempts: list.length,
        average: round(mean(values)),
        passRate: round(percent(values.filter((v) => v >= passPercent).length, values.length)),
      };
    })
    .sort((a, b) => (b.average ?? 0) - (a.average ?? 0));

  // Mock retakes.
  const retakers = [...byStudent.values()].filter((list) => list.length > 1);
  const retakes = mock
    ? {
        students: retakers.length,
        totalAttempts: graded.length,
        averageImprovement: round(
          mean(retakers.map((list) => Math.max(...list.map((g) => g.percent)) - list[0].percent)),
        ),
      }
    : null;

  const result = {
    attemptMode,
    paper: {
      id: String(paper._id),
      kind,
      title: paper.title,
      status: paper.status,
      totalMarks: paper.totalMarks,
      durationMinutes: paper.durationMinutes,
      questionCount: paper.questions?.length ?? 0,
      scheduleStart: paper.scheduleStart ?? null,
      scheduleEnd: paper.scheduleEnd ?? null,
      publishedAt: paper.publishedAt ?? null,
      resultsPublishedAt: paper.resultsPublishedAt ?? null,
      passPercent,
      passPercentSource: paper.passPercent == null ? 'organisation' : 'paper',
      private: Boolean(paper.ownerId),
    },
    canEditPassMark: Boolean(viewer.admin),
    batchOptions: batchOptions.map((b) => ({ id: String(b._id), name: b.name })),
    summary,
    funnel,
    distribution: scoreBands(percents),
    students,
    absentees: absentees.slice(0, 500),
    subjects: breakdown.subjects,
    topics: breakdown.topics,
    difficulty: breakdown.difficulty,
    questions,
    time,
    integrity,
    batches,
    retakes,
    topicPerformance: studentTopicPerformance(
      scopedRows.map((r) => ({ ...r, studentId: String(r.studentId), paperId: String(paper._id) })),
      new Map(students.map((s) => [s.studentId, s.name])),
      viewer.thresholds,
    ),
    hasQuestionData: scopedRows.length > 0,
  };
  result.insights = paperInsights(result);
  return result;
}

export function paperInsights({ attemptMode, paper, summary, funnel, topics, questions, time, integrity, retakes }) {
  const out = [];
  const unit = attemptMode === 'all' ? 'attempts' : 'students';
  const count = summary.attempts ?? summary.students;
  if (!summary.students) {
    out.push({ tone: 'info', text: 'No graded attempts yet. Analytics appear once students submit and grading finishes.' });
    return out;
  }
  out.push({
    tone: summary.passRate >= 70 ? 'good' : summary.passRate >= 40 ? 'watch' : 'bad',
    text: `${summary.passed} of ${count} ${unit} passed (pass mark ${paper.passPercent}%).`,
  });
  if (funnel.eligible && funnel.absent)
    out.push({
      tone: funnel.absent / funnel.eligible > 0.2 ? 'bad' : 'watch',
      text: `${funnel.absent} of ${funnel.eligible} expected students have not attempted this paper.`,
    });
  const hardest = topics.find((t) => t.band === 'needs_help');
  if (hardest)
    out.push({
      tone: 'bad',
      text: `Weakest topic: ${hardest.name} (${hardest.correctPercent}% of answers correct).`,
    });
  const strongest = [...topics].reverse().find((t) => t.band === 'strong' || t.band === 'good');
  if (strongest)
    out.push({ tone: 'good', text: `Strongest topic: ${strongest.name} (${strongest.correctPercent}% correct).` });
  const keyCheck = questions.filter((q) => q.flags.includes('check_key'));
  if (keyCheck.length)
    out.push({
      tone: 'bad',
      text: `Check the answer key for question${keyCheck.length > 1 ? 's' : ''} ${keyCheck.map((q) => q.number).join(', ')}: stronger students got ${keyCheck.length > 1 ? 'them' : 'it'} wrong more often.`,
    });
  const veryHard = questions.filter((q) => q.flags.includes('very_hard'));
  if (veryHard.length)
    out.push({
      tone: 'watch',
      text: `${veryHard.length} question${veryHard.length > 1 ? 's were' : ' was'} answered correctly by fewer than 20% of ${unit}.`,
    });
  if (time.ranOutOfTime && time.ranOutOfTime / count >= 0.3)
    out.push({
      tone: 'watch',
      text: `Time ran out on ${time.ranOutOfTime} attempts. The paper may be too long for ${paper.durationMinutes} minutes.`,
    });
  if (integrity.studentsWithWarnings)
    out.push({
      tone: 'watch',
      text: `${integrity.studentsWithWarnings} student${integrity.studentsWithWarnings > 1 ? 's' : ''} left fullscreen or switched tabs during the paper.`,
    });
  if (retakes?.students && retakes.averageImprovement != null)
    out.push({
      tone: retakes.averageImprovement > 0 ? 'good' : 'info',
      text: `${retakes.students} students retook this mock and improved by ${retakes.averageImprovement} points on average.`,
    });
  return out.slice(0, 6);
}

export async function setPassMark(viewer, kind, id, passPercent) {
  if (!viewer.admin) throw ApiError.forbidden('Only administrators can change the pass mark');
  const Model = kind === KINDS.exam ? Exam : MockExam;
  const updated = await Model.findOneAndUpdate(
    { _id: id },
    { $set: { passPercent } },
    { new: true, runValidators: true },
  )
    .select('passPercent')
    .lean();
  if (!updated) throw ApiError.notFound('Paper not found');
  return { passPercent: updated.passPercent ?? null };
}
