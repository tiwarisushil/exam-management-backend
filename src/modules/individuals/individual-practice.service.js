import { Types } from 'mongoose';
import { z } from 'zod';

import { ATTEMPT_STATUS, EXAM_STATUS, MARKING_SCHEMES, ROLES } from '#config/constants.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import {
  loadQuestionSubjectSnapshots,
  PAPER_QUESTION_FIELDS,
} from '#modules/exams/paper-questions.service.js';
import { assertSubjectQuestionTargets } from '#modules/exams/subject-question-targets.js';
import { validatePracticeTopics } from '#modules/individuals/individual-curriculum.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { buildMockSnapshot } from '#modules/mock-exams/mock-exam-publish.service.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { studyMaterialSchema } from './study-material.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { withPlatformScope } from '#modules/organisations/platform-scope.js';
import { PlatformQuestion } from '#modules/questions/question.model.js';
import {
  enqueueQuestionGeneration,
  getGenerationAvailability,
  getQuestionGeneration,
} from '#modules/questions/question-generation.service.js';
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
    .describe(
      'Provide one count for each subject represented by the selected topics. Counts must add up to the requested total of at most 100 questions.',
    ),
  durationMinutes: z.number().int().min(1).max(600),
});

export const aiPracticeSchema = z
  .object({
    material: studyMaterialSchema.optional(),
    count: z.number().int().min(1).max(50).optional(),
    requestId: z.string().uuid(),
    title: z.string().trim().min(3).max(200).optional(),
    topicIds: z.array(objectIdSchema).min(1).max(100).optional(),
    subjectQuestionTargets: z
      .array(
        z.object({
          subjectId: objectIdSchema,
          count: z.number().int().min(1).max(50),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
    classId: objectIdSchema,
    boardId: objectIdSchema,
    difficulty: z.enum(['easy', 'medium', 'hard']),
    durationMinutes: z.number().int().min(1).max(600),
  })
  .refine(
    (value) =>
      value.material
        ? Boolean(value.count || value.subjectQuestionTargets)
        : Boolean(value.topicIds && value.subjectQuestionTargets),
    'Provide a question count for study material or select topics and subject counts',
  );

export async function generateAiPractice(input, user) {
  return withPlatformScope(async () => {
    const selectedTopics = input.material
      ? []
      : await validatePracticeTopics([...new Set(input.topicIds)].sort());
    const subjectIds = [
      ...new Set(selectedTopics.map(({ subjectId }) => String(subjectId))),
    ].sort();
    const targets = (input.subjectQuestionTargets ?? [])
      .slice()
      .sort((a, b) => a.subjectId.localeCompare(b.subjectId));
    if (!input.material) assertSubjectQuestionTargets(subjectIds, targets);

    const questionCount =
      (input.material && input.count) || targets.reduce((total, target) => total + target.count, 0);
    if (questionCount > 50) {
      throw ApiError.badRequest('AI mock papers can contain up to 50 questions', {
        code: 'AI_MOCK_QUESTION_LIMIT',
      });
    }

    const [schoolClass, board] = await Promise.all([
      SchoolClass.findOne({ _id: input.classId, isActive: true }).select('_id').lean(),
      Board.findOne({ _id: input.boardId, isActive: true }).select('_id').lean(),
    ]);
    if (!schoolClass || !board) {
      throw ApiError.badRequest('Choose an active platform class and board');
    }

    const subjectTopics = subjectIds.map((subjectId) => ({
      subjectId,
      topicIds: selectedTopics
        .filter((topic) => String(topic.subjectId) === subjectId)
        .map(({ _id }) => String(_id)),
    }));
    const difficultyLabel = input.difficulty[0].toUpperCase() + input.difficulty.slice(1);

    return enqueueQuestionGeneration(
      {
        individualPractice: true,
        ...(input.material && { material: input.material, autoCount: questionCount }),
        requestId: input.requestId,
        classId: input.classId,
        boardId: input.boardId,
        difficulty: input.difficulty,
        subjectTopics,
        mockExam: {
          title: input.title ?? `AI Practice Mock · ${difficultyLabel}`,
          subjectIds,
          subjectQuestionTargets: input.material ? [] : targets,
          boardIds: [input.boardId],
          classIds: [input.classId],
          durationMinutes: input.durationMinutes,
          initialPaper: {
            markingScheme: MARKING_SCHEMES.PAPER,
            marksPerQuestion: 1,
            negativeMarksPerQuestion: 0,
            sections: [{ title: 'AI Practice' }],
          },
        },
      },
      { ...user, role: ROLES.INDIVIDUAL },
    );
  });
}

export function individualAiPracticeStatus() {
  return getGenerationAvailability();
}

export function getIndividualAiPracticeJob(requestId, user) {
  return withPlatformScope(() => getQuestionGeneration(requestId, user));
}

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

/** Individual practice papers are composed from the shared platform question bank. */
export async function generatePractice(input, ownerId) {
  return withPlatformScope(() => generateGlobalPractice(input, ownerId));
}

async function generateGlobalPractice(
  { requestId, topicIds, difficulty, count, durationMinutes, subjectQuestionTargets },
  ownerId,
) {
  const topics = [...new Set(topicIds)].sort();
  const key = { ownerId, generationRequestId: requestId };
  const targets = subjectQuestionTargets
    .slice()
    .sort((a, b) => a.subjectId.localeCompare(b.subjectId));
  const signature = JSON.stringify([
    topics,
    difficulty,
    count,
    durationMinutes,
    targets.map(({ subjectId, count }) => [subjectId, count]),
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

      const match = {
        isActive: true,
        difficulty,
        topicIds: { $in: topics.map((id) => new Types.ObjectId(id)) },
      };
      const ids = await samplePracticeQuestions(match, targets, selectedTopics);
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

async function samplePracticeQuestions(match, targets, topics) {
  const facets = {};
  targets.forEach(({ subjectId, count }, index) => {
    const scope = [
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
    ];
    facets['available' + index] = [...scope, { $count: 'count' }];
    facets['sample' + index] = [...scope, { $sample: { size: count } }, { $project: { _id: 1 } }];
  });
  const [selection] = await PlatformQuestion.aggregate([{ $match: match }, { $facet: facets }]);
  const shortages = targets.flatMap(({ subjectId, count }, index) => {
    const availableCount = selection['available' + index][0]?.count ?? 0;
    return availableCount < count ? [{ subjectId, availableCount, requestedCount: count }] : [];
  });
  if (shortages.length) {
    throw ApiError.badRequest('Some subjects have too few matching questions', {
      code: 'INSUFFICIENT_QUESTIONS',
      details: { subjects: shortages },
    });
  }
  return targets.flatMap((_, index) => selection['sample' + index].map(({ _id }) => _id));
}
