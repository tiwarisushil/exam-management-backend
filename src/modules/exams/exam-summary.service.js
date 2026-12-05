import { EXAM_STATUS } from '#config/constants.js';
import { countAssignments } from '#modules/exams/exam-assignment.service.js';
import { Exam } from '#modules/exams/exam.model.js';

const UPCOMING_LIMIT = 5;

/**
 * What a moderator needs at a glance: how many exams are at each stage, and the next few
 * published exams with how many students each one reaches.
 */
export async function getExamSummary(now = new Date()) {
  const [statusRows, upcoming] = await Promise.all([
    Exam.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Exam.find({ status: EXAM_STATUS.PUBLISHED, scheduleEnd: { $gt: now } })
      .sort({ scheduleStart: 1 })
      .limit(UPCOMING_LIMIT)
      .select('title scheduleStart scheduleEnd durationMinutes questions'),
  ]);

  const counts = Object.fromEntries(Object.values(EXAM_STATUS).map((status) => [status, 0]));
  for (const row of statusRows) counts[row._id] = row.count;

  const assigned = await countAssignments(upcoming.map((exam) => exam._id));

  return {
    counts,
    upcoming: upcoming.map((exam) => ({
      id: exam.id,
      title: exam.title,
      scheduleStart: exam.scheduleStart,
      scheduleEnd: exam.scheduleEnd,
      durationMinutes: exam.durationMinutes,
      questionCount: exam.questions.length,
      assignmentCount: assigned.get(exam.id) ?? 0,
    })),
  };
}
