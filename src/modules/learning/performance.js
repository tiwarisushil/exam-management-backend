import { attempts } from './metrics.js';
import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';
import { Batch } from '#modules/batches/batch.model.js';
import { legacyClassesByBatch } from '#modules/classes/student-placement.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { transaction } from '#utils/transaction.js';

const id = Schema.Types.ObjectId;
const schema = new Schema({
  studentId: id,
  classIds: [id],
  batchIds: [id],
  paperKind: String,
  paperId: id,
  attemptId: id,
  snapshotVersion: Number,
  questionId: id,
  sourceQuestionId: id,
  subjectId: id,
  topicId: id,
  subtopicId: id,
  subjectName: String,
  topicName: String,
  subtopicName: String,
  curriculumSource: String,
  difficulty: String,
  outcome: String,
  maximumMarks: Number,
  awardedMarks: Number,
  timeSpentSeconds: Number,
  otherScore: Number,
  submittedAt: Date,
  startAt: Date,
  gradedAt: Date,
  optionsSelected: { type: [String], select: false, default: undefined },
});
schema.index({ organisationId: 1, attemptId: 1, questionId: 1 }, { unique: true });
for (const key of ['studentId', 'classIds', 'batchIds'])
  schema.index({ organisationId: 1, [key]: 1, subjectId: 1, submittedAt: -1 });
schema.index({ organisationId: 1, topicId: 1, subtopicId: 1 });
schema.index({ organisationId: 1, paperId: 1, attemptId: 1 });
schema.index({ organisationId: 1, sourceQuestionId: 1, submittedAt: -1 });
export const Performance = tenantModel('QuestionPerformance', schema, 'question_performance');

// Read the whole attempt once for dashboards. This projection deliberately excludes
// selected options, answer keys and content. Detailed quality reports use Performance.
const rollup = new Schema({
  attemptId: id,
  studentId: id,
  batchIds: [id],
  classIds: [id],
  paperId: id,
  paperKind: String,
  submittedAt: Date,
  startAt: Date,
  snapshotVersion: Number,
  items: String,
});
rollup.index({ organisationId: 1, attemptId: 1 }, { unique: true });
for (const key of ['studentId', 'classIds', 'batchIds', 'paperId'])
  rollup.index({ organisationId: 1, [key]: 1, paperKind: 1, submittedAt: 1 });
rollup.index({ organisationId: 1, paperKind: 1, submittedAt: 1 });
export const LearningAttempt = tenantModel('LearningAttempt', rollup, 'learning_attempts');
export function pack(rows) {
  const {
    attemptId,
    studentId,
    batchIds,
    classIds,
    paperId,
    paperKind,
    submittedAt,
    startAt,
    snapshotVersion,
  } = rows[0];
  const items = JSON.stringify(
    rows.map(
      ({
        subjectId,
        subjectName,
        topicId,
        topicName,
        subtopicId,
        subtopicName,
        sourceQuestionId,
        difficulty,
        maximumMarks,
        awardedMarks,
        outcome,
        timeSpentSeconds,
      }) => ({
        subjectId,
        subjectName,
        topicId,
        topicName,
        subtopicId,
        subtopicName,
        sourceQuestionId,
        difficulty,
        maximumMarks,
        awardedMarks,
        outcome,
        timeSpentSeconds,
      }),
    ),
  );
  return {
    attemptId,
    studentId,
    batchIds,
    classIds,
    paperId,
    paperKind,
    submittedAt,
    startAt,
    snapshotVersion,
    items,
  };
}

export async function dashboardRows(match, mode) {
  const { subjectId, topicId, subtopicId, sourceQuestionId, difficulty, $and, ...filter } = match;
  const subjects = $and ? new Set($and[1].subjectId.$in.map(String)) : null;
  if ($and) filter.$and = [$and[0]];
  const docs = await LearningAttempt.find(filter).sort({ submittedAt: 1 }).lean();
  const selected = attempts(docs, mode).sort((a, b) => a.submittedAt - b.submittedAt);
  const rows = [];
  for (const doc of selected) {
    const studentId = String(doc.studentId),
      paperId = String(doc.paperId),
      attemptId = String(doc.attemptId);
    const batchIds = doc.batchIds.map(String),
      classIds = doc.classIds.map(String);
    for (const row of JSON.parse(doc.items)) {
      if (
        row.outcome === 'excluded' ||
        (subjects && !subjects.has(row.subjectId)) ||
        (subjectId && subjectId !== row.subjectId) ||
        (topicId && topicId !== row.topicId) ||
        (subtopicId && subtopicId !== row.subtopicId) ||
        (sourceQuestionId && sourceQuestionId !== row.sourceQuestionId) ||
        (difficulty && difficulty !== row.difficulty)
      )
        continue;
      row.studentId = studentId;
      row.paperId = paperId;
      row.attemptId = attemptId;
      row.classIds = classIds;
      row.batchIds = batchIds;
      row.snapshotVersion = doc.snapshotVersion;
      row.submittedAt = doc.submittedAt;
      rows.push(row);
    }
  }
  return rows;
}

export async function placement(student) {
  const classIds = student.classes?.length
    ? [...student.classes]
    : [student.academicProfile?.classId].filter(Boolean);
  const batchIds = student.batch ? await Batch.distinct('_id', { name: student.batch }) : [];
  if (!classIds.length && student.batch && !batchIds.length) {
    const legacy = (await legacyClassesByBatch([student.batch])).get(student.batch);
    if (legacy) classIds.push(legacy._id);
  }
  return { classIds, batchIds };
}

export function performanceRows(attempt, snapshot, answers) {
  const mock = Boolean(attempt.mockExamId);
  const paperId = attempt.mockExamId ?? attempt.examId;
  const byId = new Map(answers.map((a) => [String(a.questionId), a]));
  if (snapshot.paper.some((q) => !Number.isFinite(byId.get(String(q.questionId))?.awardedMarks)))
    return null;
  const raw = snapshot.paper.reduce(
    (s, q) => s + (byId.get(String(q.questionId))?.awardedMarks ?? 0),
    0,
  );
  return snapshot.paper.map((q) => {
    const a = byId.get(String(q.questionId));
    const outcome =
      a.outcome ??
      (a.isCorrect ? 'correct' : a.answer == null || a.answer === '' ? 'unanswered' : 'incorrect');
    return {
      studentId: attempt.studentId,
      classIds: attempt.classIds ?? [],
      batchIds: attempt.batchIds ?? [],
      paperKind: mock ? 'mock_exam' : 'exam',
      paperId,
      attemptId: attempt._id,
      snapshotVersion: attempt.snapshotVersion,
      questionId: q.questionId,
      sourceQuestionId: q.sourceQuestionId ?? q.questionId,
      subjectId: q.subjectId,
      subjectName: q.subjectName,
      topicId: q.topicId,
      topicName: q.topicName,
      subtopicId: q.subtopicId,
      subtopicName: q.subtopicName,
      curriculumSource: q.curriculumSource,
      difficulty: q.difficulty,
      maximumMarks: q.marks,
      awardedMarks: a.awardedMarks,
      outcome,
      otherScore:
        snapshot.totalMarks > q.marks
          ? (raw - a.awardedMarks) / (snapshot.totalMarks - q.marks)
          : null,
      timeSpentSeconds: a.timeSpentSeconds ?? null,
      submittedAt: attempt.submittedAt,
      startAt: attempt.startAt,
      gradedAt: attempt.gradedAt,
      optionsSelected:
        q.type.startsWith('mcq') && a.answer != null ? [a.answer].flat().map(String) : [],
    };
  });
}

/** Read missing summaries from the original paper and durable grades without writing collections. */
export async function readLearningAttempts(attempts) {
  if (!attempts.length) return [];
  const readSnapshots = async (Model, field) => {
    const keys = new Map();
    for (const attempt of attempts) {
      if (attempt[field]) {
        keys.set(`${attempt[field]}:${attempt.snapshotVersion}`, {
          [field]: attempt[field],
          version: attempt.snapshotVersion,
        });
      }
    }
    if (!keys.size) return new Map();
    const snapshots = await Model.find({ $or: [...keys.values()] }).lean();
    return new Map(
      snapshots.map((snapshot) => [`${snapshot[field]}:${snapshot.version}`, snapshot]),
    );
  };
  const [exams, mocks, answers] = await Promise.all([
    readSnapshots(ExamSnapshot, 'examId'),
    readSnapshots(MockExamSnapshot, 'mockExamId'),
    AttemptAnswer.find({ attemptId: { $in: attempts.map((attempt) => attempt._id) } }).lean(),
  ]);
  const answersByAttempt = new Map();
  for (const answer of answers) {
    const key = String(answer.attemptId);
    if (!answersByAttempt.has(key)) answersByAttempt.set(key, []);
    answersByAttempt.get(key).push(answer);
  }
  return attempts.flatMap((attempt) => {
    const key = `${attempt.mockExamId ?? attempt.examId}:${attempt.snapshotVersion}`;
    const snapshot = (attempt.mockExamId ? mocks : exams).get(key);
    if (!snapshot) return [];
    const rows = performanceRows(
      attempt,
      snapshot,
      answersByAttempt.get(String(attempt._id)) ?? [],
    );
    return rows?.length ? [pack(rows)] : [];
  });
}

export async function rebuild(attempt, dry = false) {
  const mock = Boolean(attempt.mockExamId);
  const field = mock ? 'mockExamId' : 'examId';
  const snapshot = await (mock ? MockExamSnapshot : ExamSnapshot)
    .findOne({ [field]: attempt[field], version: attempt.snapshotVersion })
    .lean();
  if (!snapshot) throw new Error('Missing historical snapshot');
  const answers = await AttemptAnswer.find({ attemptId: attempt._id }).lean();
  const rows = performanceRows(attempt, snapshot, answers);
  if (!rows) throw new Error('Missing graded answer');
  if (
    Math.abs(
      Math.max(
        0,
        rows.reduce((s, r) => s + r.awardedMarks, 0),
      ) - attempt.score,
    ) > 0.0001
  )
    throw new Error('Score mismatch');
  if (!dry)
    await transaction(async () => {
      const updated = await ExamAttempt.updateOne(
        { _id: attempt._id, status: 'graded', gradedAt: attempt.gradedAt },
        { $set: { analyticsAt: new Date() } },
      );
      if (!updated.matchedCount) return;
      if (rows.length)
        await Performance.bulkWrite(
          rows.map((row) => ({
            updateOne: {
              filter: { attemptId: attempt._id, questionId: row.questionId },
              update: { $set: row },
              upsert: true,
            },
          })),
        );
      if (rows.length)
        await LearningAttempt.updateOne(
          { attemptId: attempt._id },
          { $set: pack(rows) },
          { upsert: true },
        );
      else await LearningAttempt.deleteOne({ attemptId: attempt._id });
      await Performance.deleteMany({
        attemptId: attempt._id,
        questionId: { $nin: rows.map((r) => r.questionId) },
      });
    });
  return { count: rows.length, unknown: rows.filter((r) => !r.topicId).length };
}
