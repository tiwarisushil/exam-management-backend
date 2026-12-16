import { rebuild } from '#modules/learning/performance.js';
import { transaction } from '#utils/transaction.js';
import { ATTEMPT_SOURCE, ATTEMPT_STATUS } from '#config/constants.js';
import {
  readLiveAnswers,
  readMockSnapshotAnswerKey,
  readSnapshotAnswerKey,
  shortenGradedAnswerRetention,
} from '#modules/attempts/attempt-redis.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { scoreAnswer } from '#modules/attempts/grading.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Result } from '#modules/reports/result.model.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('jobs:grade');

/**
 * Auto-grades an attempt against the private answer key.
 * v1: true_false, mcq_single, mcq_multi, fill_blank (docs/01).
 *
 * @param {import('bullmq').Job<{ attemptId: string }>} job
 */
export async function gradingProcessor(job) {
  const { attemptId } = job.data;
  const attempt = await ExamAttempt.findById(attemptId);
  if (!attempt) {
    log.warn({ attemptId }, 'Attempt missing for grading');
    return { graded: false, reason: 'missing' };
  }

  if (attempt.status === ATTEMPT_STATUS.GRADED) {
    if (!attempt.analyticsAt || attempt.analyticsAt < attempt.gradedAt) await rebuild(attempt);
    await shortenGradedAnswerRetention(attempt.id);
    return { graded: true, reason: 'already_graded' };
  }

  if (attempt.status !== ATTEMPT_STATUS.SUBMITTED) {
    log.warn({ attemptId, status: attempt.status }, 'Attempt not ready to grade');
    return { graded: false, reason: 'not_submitted' };
  }

  const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM;
  const sourceId = isMock ? attempt.mockExamId : attempt.examId;

  const snapshot = isMock
    ? await MockExamSnapshot.findOne({
        mockExamId: attempt.mockExamId,
        version: attempt.snapshotVersion,
      })
        .select('+answerKey')
        .lean()
    : await ExamSnapshot.findOne({
        examId: attempt.examId,
        version: attempt.snapshotVersion,
      })
        .select('+answerKey')
        .lean();

  if (!snapshot) {
    throw new Error(
      `Snapshot missing for ${isMock ? 'mockExam' : 'exam'} ${sourceId} v${attempt.snapshotVersion}`,
    );
  }

  let answerKey = isMock
    ? await readMockSnapshotAnswerKey(String(attempt.mockExamId), attempt.snapshotVersion)
    : await readSnapshotAnswerKey(String(attempt.examId), attempt.snapshotVersion);
  if (!answerKey) answerKey = snapshot.answerKey;

  const keyByQuestion = new Map(
    answerKey.map((entry) => [String(entry.questionId), entry.correctAnswer]),
  );
  const paperByQuestion = new Map(snapshot.paper.map((entry) => [String(entry.questionId), entry]));

  const mongoAnswers = await AttemptAnswer.find({ attemptId: attempt._id }).lean();
  const live = await readLiveAnswers(attempt.id);
  const answered = new Map();
  for (const row of mongoAnswers) {
    answered.set(String(row.questionId), { value: row.answer, savedAt: row.savedAt });
  }
  for (const [questionId, payload] of Object.entries(live)) {
    const savedAt = payload.savedAt && new Date(payload.savedAt);
    if (savedAt && (!answered.has(questionId) || savedAt > answered.get(questionId).savedAt)) {
      answered.set(questionId, { value: payload.value, savedAt });
    }
  }

  let score = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  const answerOps = [];

  for (const [questionId, paperEntry] of paperByQuestion) {
    const answer = answered.get(questionId);
    const value = answer?.value ?? null;
    const {
      isCorrect,
      awardedMarks,
      answered: didAnswer,
    } = scoreAnswer({
      type: paperEntry.type,
      correctAnswer: keyByQuestion.get(questionId),
      value,
      marks: paperEntry.marks,
      negativeMarks: paperEntry.negativeMarks ?? 0,
    });

    if (!didAnswer) unansweredCount += 1;
    else if (isCorrect) correctCount += 1;
    else wrongCount += 1;

    score += awardedMarks;
    answerOps.push({
      updateOne: {
        filter: { attemptId: attempt._id, questionId },
        update: {
          $set: {
            examId: sourceId,
            answer: value,
            savedAt: answer?.savedAt ?? new Date(),
            timeSpentSeconds: attempt.activeSeconds?.get(questionId) ?? null,
            answered: didAnswer,
            outcome: didAnswer ? (isCorrect ? 'correct' : 'incorrect') : 'unanswered',
            awardedMarks,
            ...(didAnswer ? { isCorrect } : {}),
          },
          ...(didAnswer ? {} : { $unset: { isCorrect: '' } }),
        },
        upsert: true,
      },
    });
  }

  score = Math.max(0, Number(score.toFixed(4)));
  const maxScore = snapshot.totalMarks;
  const gradedAt = new Date();

  if (answerOps.length > 0) {
    await AttemptAnswer.bulkWrite(answerOps, { ordered: false });
  }

  const resultSet = {
    sourceType: isMock ? ATTEMPT_SOURCE.MOCK_EXAM : ATTEMPT_SOURCE.EXAM,
    studentId: attempt.studentId,
    score,
    maxScore,
    correctCount,
    wrongCount,
    unansweredCount,
    gradedAt,
  };
  if (isMock) {
    resultSet.mockExamId = attempt.mockExamId;
    resultSet.isPublished = true;
    resultSet.publishedAt = gradedAt;
  } else {
    resultSet.examId = attempt.examId;
  }

  await transaction(async () => {
    const changed = await ExamAttempt.updateOne(
      { _id: attempt._id, status: ATTEMPT_STATUS.SUBMITTED },
      { $set: { status: ATTEMPT_STATUS.GRADED, gradedAt, score, maxScore } },
    );
    if (!changed.modifiedCount) return;
    await Result.findOneAndUpdate(
      { attemptId: attempt._id },
      {
        $set: resultSet,
        ...(isMock ? { $unset: { examId: '' } } : { $unset: { mockExamId: '' } }),
        $setOnInsert: isMock ? {} : { isPublished: false },
      },
      { upsert: true, new: true },
    );
  });
  await rebuild(await ExamAttempt.findById(attempt._id).lean());
  await shortenGradedAnswerRetention(attempt.id);

  log.info(
    { attemptId, score, maxScore, correctCount, wrongCount, unansweredCount, isMock },
    'Attempt graded',
  );
  return { graded: true, score, maxScore };
}
