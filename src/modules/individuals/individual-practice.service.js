import { Types } from 'mongoose';
import { z } from 'zod';

import { EXAM_STATUS } from '#config/constants.js';
import { PAPER_QUESTION_FIELDS } from '#modules/exams/paper-questions.service.js';
import { validatePracticeTopics } from '#modules/individuals/individual-curriculum.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { buildMockSnapshot } from '#modules/mock-exams/mock-exam-publish.service.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { PlatformQuestion } from '#modules/questions/question.model.js';
import { ApiError } from '#utils/api-error.js';
import { transaction } from '#utils/transaction.js';
import { objectIdSchema } from '#utils/validators.js';

export const practiceSchema = z.object({
  requestId: z.string().uuid(),
  topicIds: z.array(objectIdSchema).min(1).max(100),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  count: z.number().int().min(1).max(100),
  durationMinutes: z.number().int().min(1).max(600),
});

export async function generatePractice(
  { requestId, topicIds, difficulty, count, durationMinutes },
  ownerId,
) {
  const topics = [...new Set(topicIds)].sort();
  const key = { ownerId, generationRequestId: requestId };
  const signature = JSON.stringify([topics, difficulty, count, durationMinutes]);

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
      await validatePracticeTopics(topics);

      const match = {
        isActive: true,
        difficulty,
        topicIds: { $in: topics.map((id) => new Types.ObjectId(id)) },
      };
      const [selection] = await PlatformQuestion.aggregate([
        { $match: match },
        {
          $facet: {
            available: [{ $count: 'count' }],
            sample: [{ $sample: { size: count } }, { $project: { _id: 1 } }],
          },
        },
      ]);
      const availableCount = selection.available[0]?.count ?? 0;
      if (availableCount < count) {
        throw ApiError.badRequest('Only ' + availableCount + ' questions match these options', {
          code: 'INSUFFICIENT_QUESTIONS',
          details: { availableCount },
        });
      }

      const ids = selection.sample.map(({ _id }) => _id);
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
        ...buildMockSnapshot(mock, questions),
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
