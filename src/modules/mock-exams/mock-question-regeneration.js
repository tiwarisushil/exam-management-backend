import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import {
  assertPaperMatchesBoard,
  assertPaperMatchesClasses,
  assertPaperMatchesSubjects,
  selectedBoardIds,
} from '#modules/exams/exam-rules.js';
import { assertEditable, loadMockExam } from '#modules/mock-exams/mock-exam-rules.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { ApiError } from '#utils/api-error.js';
import { toPlainText } from '#utils/rich-text.js';

async function loadSlot({ mockExamId, sectionId, questionId }, user) {
  if (!inPlatformScope())
    throw ApiError.forbidden('Only Super Admins can regenerate mock questions');
  const mock = await loadMockExam(mockExamId, user);
  assertEditable(mock);
  const entry = mock.questions.find(
    (item) =>
      !item.globalQuestionId &&
      String(item.sectionId) === sectionId &&
      String(item.questionId) === questionId,
  );
  if (!entry)
    throw ApiError.conflict(
      'This question is no longer in that section. Refresh the paper and try again.',
    );
  const original = await questionBankForScope().findById(questionId).lean();
  if (!original) throw ApiError.notFound('The original question is no longer available');
  return { mock, entry, original };
}

function matchingIds(questionIds, mockIds) {
  const allowed = new Set(mockIds.map(String));
  return questionIds.filter((id) => !allowed.size || allowed.has(String(id)));
}

export async function prepareMockQuestionReplacement(target, user) {
  const { mock, original } = await loadSlot(target, user);
  const [schoolClass, board, topic] = await Promise.all([
    SchoolClass.findOne({
      _id: { $in: matchingIds(original.classIds ?? [], mock.classIds) },
      isActive: true,
    }).select('_id'),
    Board.findOne({
      _id: { $in: matchingIds(original.boardIds ?? [], selectedBoardIds(mock)) },
      isActive: true,
    }).select('_id'),
    Topic.findOne({
      _id: { $in: original.topicIds ?? [] },
      subjectId: original.subjectId,
      isActive: true,
    }).select('_id'),
  ]);
  if (!schoolClass || !board || !topic) {
    throw ApiError.badRequest(
      'The original question needs an active topic, class, and board that fit this mock.',
    );
  }
  assertPaperMatchesSubjects([original], mock.subjectIds);
  return {
    quotaOrganisationId: mock.generationOrganisationId,
    group: {
      classId: schoolClass.id,
      boardId: board.id,
      topicId: topic.id,
      subjectId: String(original.subjectId),
      type: original.type,
      quantity: 1,
      includeDiagram: Boolean(
        original.media?.length || original.options?.some((option) => option.image),
      ),
      difficulty: original.difficulty ?? 'medium',
      previousStem: toPlainText(original.stem),
    },
    originalUpdatedAt: String(original.updatedAt ?? ''),
  };
}

export async function replaceMockQuestion(
  target,
  user,
  replacementId,
  replacement,
  originalUpdatedAt,
) {
  const { mock, entry, original } = await loadSlot(target, user);
  if (String(original.updatedAt ?? '') !== originalUpdatedAt) {
    throw ApiError.conflict(
      'The original question changed during generation. Refresh the paper and try again.',
    );
  }
  assertPaperMatchesSubjects([replacement], mock.subjectIds);
  assertPaperMatchesClasses([replacement], mock.classIds);
  await assertPaperMatchesBoard([replacement], selectedBoardIds(mock));
  entry.questionId = replacementId;
  mock.updatedBy = user.id;
  await mock.save();
  return mock.id;
}
