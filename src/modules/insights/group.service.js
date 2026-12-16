import { ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Batch } from '#modules/batches/batch.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { LearningAttempt } from '#modules/learning/performance.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { attemptScope, requireStaff, since, subjectScope } from './scope.js';
import { paperScores } from './student.service.js';
import {
  band,
  curriculum,
  groupBy,
  mean,
  MIN_EVIDENCE,
  percent,
  round,
  studentTopicPerformance,
  tally,
  unpack,
} from './stats.js';

async function loadGroup(viewer, type, id) {
  if (type === 'batch') {
    const batch = await Batch.findById(id).select('name').lean();
    if (!batch) throw ApiError.notFound('Batch not found');
    if (viewer.teacher && !viewer.batchIds.includes(String(batch._id)))
      throw ApiError.forbidden('This batch is not assigned to you');
    return {
      id: String(batch._id),
      type,
      name: batch.name,
      members: { role: ROLES.STUDENT, batch: batch.name },
      attempts: { batchIds: batch._id },
    };
  }
  const schoolClass = await SchoolClass.findById(id).select('name code').lean();
  if (!schoolClass) throw ApiError.notFound('Class not found');
  return {
    id: String(schoolClass._id),
    type,
    name: schoolClass.name,
    members: {
      role: ROLES.STUDENT,
      $or: [{ classes: schoolClass._id }, { 'academicProfile.classId': schoolClass._id }],
      ...(viewer.teacher && { batch: { $in: viewer.batchNames } }),
    },
    attempts: { classIds: schoolClass._id },
  };
}

const kindFilter = (kind) =>
  kind === 'exam'
    ? { examId: { $type: 'objectId' } }
    : kind === 'mock'
      ? { mockExamId: { $type: 'objectId' } }
      : {};

export async function groupAnalytics(viewer, type, id, { kind = 'all', days = 90 } = {}) {
  requireStaff(viewer);
  const group = await loadGroup(viewer, type, id);
  const from = since(days);

  const [members, attempts] = await Promise.all([
    User.find(group.members).select('fullName batch registrationNumber').sort({ fullName: 1 }).lean(),
    ExamAttempt.find({
      ...group.attempts,
      ...attemptScope(viewer),
      ...kindFilter(kind),
      ...(from && { startAt: { $gte: from } }),
    })
      .select('studentId examId mockExamId startAt submittedAt')
      .sort({ startAt: 1 })
      .lean(),
  ]);
  const results = attempts.length
    ? await Result.find({ attemptId: { $in: attempts.map((a) => a._id) } })
        .select('attemptId score maxScore')
        .lean()
    : [];
  const resultByAttempt = new Map(results.map((r) => [String(r.attemptId), r]));

  // First graded attempt per student per paper.
  const firsts = new Map();
  for (const a of attempts) {
    const r = resultByAttempt.get(String(a._id));
    if (!r) continue;
    const key = String(a.studentId) + ':' + String(a.examId ?? a.mockExamId);
    if (firsts.has(key)) continue;
    firsts.set(key, {
      attemptId: String(a._id),
      studentId: String(a.studentId),
      paperId: String(a.examId ?? a.mockExamId),
      kind: a.examId ? 'exam' : 'mock',
      date: a.submittedAt ?? a.startAt,
      percent: r.maxScore > 0 ? (100 * r.score) / r.maxScore : 0,
    });
  }
  const entries = [...firsts.values()];

  const examIds = [...new Set(entries.filter((e) => e.kind === 'exam').map((e) => e.paperId))];
  const mockIds = [...new Set(entries.filter((e) => e.kind === 'mock').map((e) => e.paperId))];
  const [exams, mocks, everyone] = await Promise.all([
    examIds.length
      ? Exam.find({ _id: { $in: examIds } }).select('title passPercent scheduleStart').setOptions({ includeDeleted: true }).lean()
      : [],
    mockIds.length
      ? MockExam.find({ _id: { $in: mockIds } }).select('title passPercent').setOptions({ includeDeleted: true }).lean()
      : [],
    paperScores(examIds, mockIds, false),
  ]);
  const paperById = new Map([...exams, ...mocks].map((p) => [String(p._id), p]));
  const passFor = (paperId) => paperById.get(paperId)?.passPercent ?? viewer.defaultPassPercent;

  const memberCount = members.length;
  const trend = [...groupBy(entries, (e) => e.paperId)]
    .map(([paperId, list]) => {
      const paper = paperById.get(paperId);
      const values = list.map((e) => e.percent);
      return {
        paperId,
        kind: list[0].kind,
        title: paper?.title ?? 'Paper',
        date: paper?.scheduleStart ?? list[0].date,
        participants: list.length,
        participation: memberCount ? round(Math.min(100, percent(list.length, memberCount))) : null,
        average: round(mean(values)),
        passRate: round(percent(values.filter((v) => v >= passFor(paperId)).length, values.length)),
        organisationAverage: round(mean([...(everyone.get(paperId)?.values() ?? [])])),
      };
    })
    .sort((a, b) => +new Date(a.date) - +new Date(b.date));

  // Curriculum rows for the selected attempts.
  const docs = entries.length
    ? await LearningAttempt.find({ attemptId: { $in: entries.map((e) => e.attemptId) } }).lean()
    : [];
  const rows = unpack(docs, { subjectIds: subjectScope(viewer) });
  const breakdown = curriculum(rows, viewer.thresholds);
  const rowsByStudent = groupBy(rows, (r) => r.studentId);

  const help = viewer.thresholds.developing;
  const topics = [...groupBy(rows, (r) => r.topicId)]
    .map(([topicId, list]) => {
      const stats = tally(list);
      const perStudent = [...groupBy(list, (r) => r.studentId).values()]
        .map((items) => tally(items))
        .filter((s) => s.questions >= MIN_EVIDENCE);
      const needingHelp = perStudent.filter((s) => s.correctPercent < help).length;
      const share = percent(needingHelp, perStudent.length);
      return {
        topicId,
        subjectName: list[0].subjectName ?? 'Subject',
        name: list[0].topicName ?? 'Topic',
        questions: stats.questions,
        correctPercent: stats.correctPercent,
        band: band(stats.correctPercent, stats.questions, viewer.thresholds),
        studentsAssessed: perStudent.length,
        needingHelp,
        needingHelpPercent: round(share),
        priority: share == null ? 'limited' : share >= 40 ? 'high' : share >= 20 ? 'medium' : 'low',
      };
    })
    .sort((a, b) => (b.needingHelpPercent ?? -1) - (a.needingHelpPercent ?? -1));

  // Students table.
  const examPapers = trend.filter((t) => t.kind === 'exam').map((t) => t.paperId);
  const entriesByStudent = groupBy(entries, (e) => e.studentId);
  const memberIds = new Set(members.map((m) => String(m._id)));
  const extraIds = [...entriesByStudent.keys()].filter((s) => !memberIds.has(s));
  const formerMembers = extraIds.length
    ? await User.find({ _id: { $in: extraIds } }).select('fullName batch registrationNumber').setOptions({ includeDeleted: true }).lean()
    : [];
  const students = [...members, ...formerMembers].map((m) => {
    const sid = String(m._id);
    const list = (entriesByStudent.get(sid) ?? []).sort((a, b) => +a.date - +b.date);
    const values = list.map((e) => e.percent);
    const average = mean(values);
    const change = list.length >= 2 ? list.at(-1).percent - list.at(-2).percent : null;
    const taken = new Set(list.map((e) => e.paperId));
    const missed = memberIds.has(sid) ? examPapers.filter((p) => !taken.has(p)).length : 0;
    const studentTopics = [...groupBy(rowsByStudent.get(sid) ?? [], (r) => r.topicId).values()]
      .map((items) => ({ name: items[0].topicName ?? 'Topic', ...tally(items) }))
      .filter((t) => t.questions >= MIN_EVIDENCE)
      .sort((a, b) => a.correctPercent - b.correctPercent);
    const status = !list.length
      ? 'no_data'
      : average < viewer.defaultPassPercent || missed >= 3
        ? 'needs_help'
        : (change != null && change <= -10) || missed >= 1 || average < viewer.thresholds.proficient
          ? 'watch'
          : 'on_track';
    return {
      studentId: sid,
      name: m.fullName,
      batch: m.batch ?? null,
      current: memberIds.has(sid),
      papers: list.length,
      average: round(average),
      latest: round(list.at(-1)?.percent ?? null),
      change: round(change),
      missed,
      weakestTopic: studentTopics[0] ? { name: studentTopics[0].name, correctPercent: studentTopics[0].correctPercent } : null,
      status,
    };
  });

  // Student x topic grid for the most assessed topics.
  const heatTopics = [...topics].sort((a, b) => b.questions - a.questions).slice(0, 10);
  const heatmap = {
    topics: heatTopics.map((t) => ({ topicId: t.topicId, name: t.name, subjectName: t.subjectName })),
    rows: students
      .filter((s) => rowsByStudent.has(s.studentId))
      .map((s) => {
        const byTopic = groupBy(rowsByStudent.get(s.studentId), (r) => r.topicId);
        return {
          studentId: s.studentId,
          name: s.name,
          cells: Object.fromEntries(
            heatTopics.map((t) => {
              const stats = tally(byTopic.get(t.topicId) ?? []);
              return [
                t.topicId,
                stats.questions
                  ? { correctPercent: stats.correctPercent, questions: stats.questions, band: band(stats.correctPercent, stats.questions, viewer.thresholds) }
                  : null,
              ];
            }),
          ),
        };
      }),
  };

  const allValues = entries.map((e) => e.percent);
  const active = students.filter((s) => s.papers > 0);
  const summary = {
    members: memberCount,
    activeStudents: active.length,
    papers: trend.length,
    average: round(mean(allValues)),
    organisationAverage: round(mean(trend.map((t) => t.organisationAverage))),
    participation: round(mean(trend.map((t) => t.participation))),
    passRate: round(
      percent(entries.filter((e) => e.percent >= passFor(e.paperId)).length, entries.length),
    ),
    needingHelp: students.filter((s) => s.status === 'needs_help').length,
    watch: students.filter((s) => s.status === 'watch').length,
    helpThreshold: help,
  };

  const result = {
    group: { id: group.id, type, name: group.name },
    summary,
    trend,
    topics,
    subjects: breakdown.subjects,
    difficulty: breakdown.difficulty,
    students: students.sort((a, b) => (b.average ?? -1) - (a.average ?? -1)),
    topPerformers: active.filter((s) => s.papers >= 1).sort((a, b) => b.average - a.average).slice(0, 5),
    mostImproved: active.filter((s) => s.change > 0).sort((a, b) => b.change - a.change).slice(0, 5),
    heatmap,
    topicPerformance: studentTopicPerformance(
      rows,
      new Map(students.map((s) => [s.studentId, s.name])),
      viewer.thresholds,
    ),
    hasQuestionData: rows.length > 0,
  };
  result.insights = groupInsights(result);
  return result;
}

export function groupInsights({ group, summary, trend, topics, students }) {
  const out = [];
  if (!summary.papers) {
    out.push({ tone: 'info', text: `No graded papers for ${group.name} in this period.` });
    return out;
  }
  if (summary.organisationAverage != null && summary.average != null) {
    const gap = round(summary.average - summary.organisationAverage);
    if (Math.abs(gap) >= 3)
      out.push({
        tone: gap > 0 ? 'good' : 'watch',
        text: `${group.name} averages ${summary.average}%, ${Math.abs(gap)} points ${gap > 0 ? 'above' : 'below'} all students on the same papers.`,
      });
  }
  if (trend.length >= 2) {
    const change = round(trend.at(-1).average - trend.at(-2).average);
    if (Math.abs(change) >= 5)
      out.push({
        tone: change > 0 ? 'good' : 'bad',
        text: `Average ${change > 0 ? 'rose' : 'fell'} by ${Math.abs(change)} points on the latest paper (${trend.at(-1).title}).`,
      });
  }
  const urgent = topics.filter((t) => t.priority === 'high');
  if (urgent.length)
    out.push({
      tone: 'bad',
      text: `Revise with the whole group: ${urgent.slice(0, 3).map((t) => t.name).join(', ')}. ${urgent[0].needingHelpPercent}% of students are below ${summary.helpThreshold}% on ${urgent[0].name}.`,
    });
  if (summary.participation != null && summary.participation < 80)
    out.push({ tone: 'watch', text: `On average only ${summary.participation}% of students take each paper.` });
  if (summary.needingHelp)
    out.push({ tone: 'bad', text: `${summary.needingHelp} student${summary.needingHelp > 1 ? 's need' : ' needs'} attention (low scores or missed exams).` });
  const inactive = students.filter((s) => s.status === 'no_data' && s.current).length;
  if (inactive)
    out.push({ tone: 'watch', text: `${inactive} student${inactive > 1 ? 's have' : ' has'} not taken any paper in this period.` });
  return out.slice(0, 6);
}
