import { Types } from 'mongoose';
import { z } from 'zod';

import { EXAM_STATUS } from '#config/constants.js';
import {
  loadQuestionSubjectSnapshots,
  PAPER_QUESTION_FIELDS,
} from '#modules/exams/paper-questions.service.js';
import { assertSubjectQuestionTargets } from '#modules/exams/subject-question-targets.js';
import { validatePracticeTopics } from '#modules/individuals/individual-curriculum.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { buildMockSnapshot } from '#modules/mock-exams/mock-exam-publish.service.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { ATTEMPT_STATUS } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { PlatformQuestion } from '#modules/questions/question.model.js';
import { ApiError } from '#utils/api-error.js';
import { transaction } from '#utils/transaction.js';
import { objectIdSchema } from '#utils/validators.js';

export const practiceSchema = z.object({
  requestId: z.string().uuid(),
  topicIds: z.array(objectIdSchema).min(1).max(100),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  count: z.number().int().min(1).max(100),
  subjectQuestionTargets: z
    .array(
      z.object({
        subjectId: objectIdSchema,
        count: z.number().int().min(1).max(100),
      }),
    )
    .min(1)
    .max(100)
    .optional(),
  durationMinutes: z.number().int().min(1).max(600),
});

export async function previewPractice(id, ownerId) {
  const mock = await MockExam.findOne({ _id: id, ownerId, status: EXAM_STATUS.PUBLISHED })
    .select('title durationMinutes snapshotVersion')
    .lean();
  if (!mock) throw ApiError.notFound('Practice paper not found');
  const completedAttempt = await ExamAttempt.exists({
    mockExamId: mock._id,
    studentId: ownerId,
    status: { $in: [ATTEMPT_STATUS.SUBMITTED, ATTEMPT_STATUS.GRADED] },
  });
  if (!completedAttempt) {
    throw ApiError.conflict('Submit your first attempt before viewing this paper', {
      code: 'PRACTICE_NOT_ATTEMPTED',
    });
  }
  const snapshot = await MockExamSnapshot.findOne({ mockExamId: id, version: mock.snapshotVersion })
    .select(
      'paper.questionId paper.type paper.stem paper.media paper.optionsInImage paper.options paper.marks paper.order',
    )
    .lean();
  if (!snapshot) throw ApiError.notFound('Practice paper not found');
  return {
    title: mock.title,
    durationMinutes: mock.durationMinutes,
    questions: snapshot.paper.sort((a, b) => a.order - b.order),
  };
}

export async function generatePractice(
  { requestId, topicIds, difficulty, count, durationMinutes, subjectQuestionTargets },
  ownerId,
) {
  const topics = [...new Set(topicIds)].sort();
  const key = { ownerId, generationRequestId: requestId };
  const targets = subjectQuestionTargets
    ?.slice()
    .sort((a, b) => a.subjectId.localeCompare(b.subjectId));
  const signature = JSON.stringify([
    topics,
    difficulty,
    count,
    durationMinutes,
    ...(targets ? [targets.map(({ subjectId, count }) => [subjectId, count])] : []),
  ]);

  async function existingMock() {
    const mock = await MockExam.findOne(key).select('+generationSignature');
    if (!mock) return null;
    if (mock.generationSignature !== signature) {
      throw ApiError.conflict('This request ID was already used with different practice options');
    }
    return { id: mock.id };
  }

  try {
    return await transaction(async () => {
      const existing = await existingMock();
      if (existing) return existing;
      const selectedTopics = await validatePracticeTopics(topics);
      if (targets) {
        assertSubjectQuestionTargets(
          selectedTopics.map(({ subjectId }) => subjectId),
          targets,
        );
        if (targets.reduce((total, target) => total + target.count, 0) !== count) {
          throw ApiError.badRequest(
            'The subject counts must add up to the total number of questions',
            {
              code: 'INVALID_SUBJECT_QUESTION_TARGETS',
            },
          );
        }
      }

      const match = {
        isActive: true,
        difficulty,
        topicIds: { $in: topics.map((id) => new Types.ObjectId(id)) },
      };
      const ids = await samplePracticeQuestions(match, count, targets, selectedTopics);
      const questions = await PlatformQuestion.find({ _id: { $in: ids } })
        .select(PAPER_QUESTION_FIELDS + ' +correctAnswer +explanation')
        .lean();
      const sectionId = new Types.ObjectId();
      const now = new Date();
      const mock = await MockExam.create({
        ...key,
        generationSignature: signature,
        title: 'Practice mock · ' + difficulty,
        subjectIds: [...new Set(questions.map((question) => String(question.subjectId)))],
        subjectQuestionTargets: targets,
        durationMinutes,
        status: EXAM_STATUS.PUBLISHED,
        snapshotVersion: 1,
        publishedAt: now,
        totalMarks: count,
        sections: [{ _id: sectionId, title: 'Practice', marksPerQuestion: 1 }],
        questions: ids.map((questionId, order) => ({ questionId, sectionId, order })),
        createdBy: ownerId,
      });
      await MockExamSnapshot.create({
        ...buildMockSnapshot(mock, questions, await loadQuestionSubjectSnapshots(questions)),
        mockExamId: mock._id,
        version: 1,
        markingScheme: mock.markingScheme,
        durationMinutes,
        settings: mock.settings.toObject(),
        publishedBy: ownerId,
      });
      await MockExamEnrolment.create({ mockExamId: mock._id, studentId: ownerId });
      return { id: mock.id };
    });
  } catch (error) {
    if (error.code === 11000) {
      const existing = await existingMock();
      if (existing) return existing;
    }
    throw error;
  }
}

async function samplePracticeQuestions(match, count, targets, topics) {
  const groups = targets ?? [{ count }];
  const facets = {};
  groups.forEach(({ subjectId, count }, index) => {
    const scope = subjectId
      ? [
          {
            $match: {
              subjectId: new Types.ObjectId(subjectId),
              topicIds: {
                $in: topics
                  .filter((topic) => String(topic.subjectId) === subjectId)
                  .map(({ _id }) => _id),
              },
            },
          },
        ]
      : [];
    facets['available' + index] = [...scope, { $count: 'count' }];
    facets['sample' + index] = [...scope, { $sample: { size: count } }, { $project: { _id: 1 } }];
  });
  const [selection] = await PlatformQuestion.aggregate([{ $match: match }, { $facet: facets }]);
  const shortages = groups.flatMap(({ subjectId, count }, index) => {
    const availableCount = selection['available' + index][0]?.count ?? 0;
    return availableCount < count ? [{ subjectId, availableCount, requestedCount: count }] : [];
  });
  if (shortages.length) {
    const availableCount = shortages[0].availableCount;
    throw ApiError.badRequest(
      targets
        ? 'Some subjects have too few matching questions'
        : 'Only ' + availableCount + ' questions match these options',
      {
        code: 'INSUFFICIENT_QUESTIONS',
        details: targets ? { subjects: shortages } : { availableCount },
      },
    );
  }
  return groups.flatMap((_, index) => selection['sample' + index].map(({ _id }) => _id));
}
