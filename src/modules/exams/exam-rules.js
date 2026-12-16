import { EXAM_STATUS } from '#config/constants.js';
import { Board } from '#modules/boards/board.model.js';
import { withPlatformScope } from '#modules/organisations/platform-scope.js';
import { Exam } from '#modules/exams/exam.model.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { ApiError } from '#utils/api-error.js';

import { saveGlobalCopies } from './paper-questions.service.js';
export { paperQuestions } from './paper-questions.service.js';

/**
 * Loading an exam and the rules about what may be in or change it. Shared by the
 * other exam services so each rule is written once.
 */

export async function loadExam(id) {
  const exam = await Exam.findById(id);
  if (!exam) throw ApiError.notFound('Exam not found');
  return exam;
}

export function assertEditable(exam) {
  if (exam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Unpublish the exam before editing it', { code: 'EXAM_LOCKED' });
  }
}

export function assertDurationFits({ scheduleStart, scheduleEnd, durationMinutes }) {
  const windowMinutes = (new Date(scheduleEnd) - new Date(scheduleStart)) / 60_000;

  if (durationMinutes > windowMinutes) {
    throw ApiError.badRequest('The duration is longer than the exam window', {
      code: 'DURATION_EXCEEDS_WINDOW',
      details: [
        {
          field: 'durationMinutes',
          message: `Must be at most ${Math.floor(windowMinutes)} minutes`,
        },
      ],
    });
  }
}

export async function assertSubjectsUsable(subjectIds) {
  const unique = [...new Set(subjectIds.map(String))];
  const count = await Subject.countDocuments({ _id: { $in: unique }, isActive: true });

  if (count !== unique.length) {
    throw ApiError.badRequest('One or more subjects do not exist or are archived', {
      code: 'UNKNOWN_SUBJECT',
      details: [{ field: 'subjectIds', message: 'Choose active subjects only' }],
    });
  }
}

export function assertPaperMatchesSubjects(questions, subjectIds) {
  const allowed = new Set(subjectIds.map((subjectId) => String(subjectId._id ?? subjectId)));
  const outside = questions
    .filter(
      (question) =>
        question.source !== 'global' &&
        !allowed.has(String(question.subjectId?._id ?? question.subjectId)),
    )
    .map((question) => question.id);

  if (outside.length > 0) {
    throw ApiError.badRequest('Some questions belong to subjects outside this exam', {
      code: 'QUESTION_SUBJECT_MISMATCH',
      details: { questionIds: outside },
    });
  }
}

/**
 * A question fits an exam only if it shares at least one class with it.
 * Exams without target classes accept any question.
 */
export function assertPaperMatchesClasses(questions, classIds) {
  const allowed = new Set((classIds ?? []).map((classId) => String(classId._id ?? classId)));
  if (allowed.size === 0) return;

  const outside = questions
    .filter(
      (question) =>
        question.source !== 'global' &&
        !(question.classIds ?? []).some((classId) => allowed.has(String(classId._id ?? classId))),
    )
    .map((question) => question.id);

  if (outside.length > 0) {
    throw ApiError.badRequest("Some questions are not tagged with any of this exam's classes", {
      code: 'QUESTION_CLASS_MISMATCH',
      details: { questionIds: outside },
    });
  }
}

export function selectedBoardIds(paper) {
  return paper.boardIds ?? (paper.boardId ? [paper.boardId] : []);
}

export async function matchingGlobalBoardIds(boardIds) {
  if (!boardIds.length) return [];
  const boards = await Board.find({ _id: { $in: boardIds } })
    .select('code')
    .lean();
  const globalBoards = await withPlatformScope(() =>
    Board.find({ code: { $in: boards.map((board) => board.code) }, isActive: true })
      .select('_id')
      .lean()
      .exec(),
  );
  return globalBoards.map((board) => board._id);
}

export async function assertPaperMatchesBoard(questions, boardIds) {
  if (!boardIds.length || !questions.length) return;

  const localIds = new Set(boardIds.map(String));
  let globalIds = new Set();
  if (questions.some((question) => question.source === 'global')) {
    globalIds = new Set((await matchingGlobalBoardIds(boardIds)).map(String));
  }
  const outside = questions.filter((question) => {
    const allowed = question.source === 'global' ? globalIds : localIds;
    return !(question.boardIds ?? []).some((id) => allowed.has(String(id)));
  });
  if (outside.length) {
    throw ApiError.badRequest("Some questions do not match this exam's board", {
      code: 'QUESTION_BOARD_MISMATCH',
      details: { questionIds: outside.map((question) => String(question._id ?? question.id)) },
    });
  }
}

export async function preparePaperQuestions(exam, entries) {
  const seen = new Set();
  const duplicates = [];
  for (const entry of entries) {
    const key = (entry.source ?? 'private') + ':' + entry.questionId;
    if (seen.has(key)) duplicates.push(entry.questionId);
    seen.add(key);
  }
  const ids = entries.filter((entry) => entry.source !== 'global').map((entry) => entry.questionId);
  if (duplicates.length > 0) {
    throw ApiError.badRequest('A question can appear only once in a paper', {
      code: 'DUPLICATE_QUESTION',
      details: { questionIds: [...new Set(duplicates)] },
    });
  }

  const found = await questionBankForScope()
    .find({ _id: { $in: ids } })
    .select('subjectId classIds boardIds isActive');
  const foundIds = new Set(found.map((question) => question.id));
  const missing = ids.filter((questionId) => !foundIds.has(questionId));
  const inactive = found.filter((question) => !question.isActive).map((question) => question.id);

  if (missing.length > 0 || inactive.length > 0) {
    throw ApiError.badRequest('Some questions do not exist or are deactivated', {
      code: 'INVALID_QUESTIONS',
      details: { missing, inactive },
    });
  }

  assertPaperMatchesSubjects(found, exam.subjectIds);
  assertPaperMatchesClasses(found, exam.classIds);
  await assertPaperMatchesBoard(found, selectedBoardIds(exam));
  return saveGlobalCopies(exam, entries, (questions) =>
    assertPaperMatchesBoard(questions, selectedBoardIds(exam)),
  );
}
