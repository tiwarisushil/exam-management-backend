import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';
import { assertSubjectQuestionTargets } from '#modules/exams/subject-question-targets.js';
import { Types } from 'mongoose';

import { EXAM_STATUS, MARKING_SCHEMES, REDIS_KEYS } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { assertBoardsUsable } from '#modules/boards/board.service.js';
import { assertClassesUsable } from '#modules/classes/class.service.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { countAssignments } from '#modules/exams/exam-assignment.service.js';
import { getExam } from '#modules/exams/exam-detail.service.js';
import {
  assertDurationFits,
  assertEditable,
  assertPaperMatchesBoard,
  selectedBoardIds,
  assertPaperMatchesClasses,
  assertPaperMatchesSubjects,
  assertSubjectsUsable,
  loadExam,
  paperQuestions,
  preparePaperQuestions,
} from '#modules/exams/exam-rules.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { normalizePaperMarking, totalMarksOf } from '#modules/exams/marking.js';
import { sectionQuestionLimits } from '#modules/exams/section-question-limits.js';
import { purgePaperQuestionSnapshots } from '#modules/exams/paper-questions.service.js';
import { transaction } from '#utils/transaction.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';
import { toMongoPagination } from '#utils/pagination.js';
import { escapeRegex } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

const log = createLogger('exams');

// ---------------------------------------------------------------- reads

export async function listExams(query) {
  const { page, limit, sort, status, subjectId, classId, boardId, search } = query;

  const filter = dateMatch(query, DATE_FIELDS.exams);
  if (status) filter.status = status;
  if (subjectId) filter.subjectIds = subjectId;
  if (classId) filter.classIds = classId;
  if (boardId) filter.$or = [{ boardIds: boardId }, { boardIds: { $exists: false }, boardId }];
  if (search) filter.title = { $regex: escapeRegex(search), $options: 'i' };

  const { skip } = toMongoPagination({ page, limit });

  const [exams, total] = await Promise.all([
    Exam.find(filter)
      .sort(sort ?? '-createdAt')
      .skip(skip)
      .limit(limit)
      .populate('subjectIds', 'code name')
      .populate('boardId', 'code name isActive')
      .populate('boardIds', 'code name isActive')
      .populate('classIds', 'code name')
      .populate('createdBy', 'fullName'),
    Exam.countDocuments(filter),
  ]);

  const assignmentCounts = await countAssignments(exams.map((exam) => exam._id));

  const items = exams.map((exam) => {
    const { questions, sections, ...summary } = exam.toJSON();
    return {
      ...summary,
      questionCount: questions.length,
      sectionCount: sections.length,
      assignmentCount: assignmentCounts.get(exam.id) ?? 0,
    };
  });

  return { items, total };
}

// ---------------------------------------------------------------- writes

export async function createExam(payload, user) {
  assertSubjectQuestionTargets(payload.subjectIds, payload.subjectQuestionTargets);
  await assertSubjectsUsable(payload.subjectIds);
  await assertClassesUsable(payload.classIds);
  const boardIds = await assertBoardsUsable(selectedBoardIds(payload));
  assertDurationFits(payload);
  const sections = payload.sections?.length ? payload.sections : [{ title: 'Section A' }];
  const limits = sectionQuestionLimits(sections, payload.subjectQuestionTargets);

  const exam = await Exam.create({
    ...payload,
    boardIds,
    boardId: null,
    // Keep marking rules selected during creation; start with empty sections for the builder.
    markingScheme: payload.markingScheme ?? MARKING_SCHEMES.PAPER,
    marksPerQuestion:
      payload.markingScheme === MARKING_SCHEMES.PAPER ? (payload.marksPerQuestion ?? 1) : undefined,
    negativeMarksPerQuestion:
      payload.markingScheme === MARKING_SCHEMES.PAPER
        ? (payload.negativeMarksPerQuestion ?? 0)
        : undefined,
    sections: sections.map((section, index) => ({
      title: section.title,
      questionLimit: limits[index],
      marksPerQuestion: section.marksPerQuestion ?? 1,
      negativeMarksPerQuestion: section.negativeMarksPerQuestion ?? 0,
      questions: [],
    })),
    createdBy: user.id,
    updatedBy: user.id,
  });
  log.info({ examId: exam.id, userId: user.id }, 'Exam created');

  return getExam(exam.id);
}

export async function updateExam(id, payload, user) {
  const exam = await loadExam(id);
  assertEditable(exam);
  assertSubjectQuestionTargets(
    payload.subjectIds ?? exam.subjectIds,
    payload.subjectQuestionTargets ?? exam.subjectQuestionTargets,
  );
  if (payload.subjectQuestionTargets)
    sectionQuestionLimits(exam.sections, payload.subjectQuestionTargets);

  if (payload.subjectIds) {
    await assertSubjectsUsable(payload.subjectIds);
    assertPaperMatchesSubjects(await paperQuestions(exam), payload.subjectIds);
  }
  if (payload.classIds) {
    await assertClassesUsable(payload.classIds);
    assertPaperMatchesClasses(await paperQuestions(exam), payload.classIds);
  }

  if (payload.boardIds !== undefined || payload.boardId !== undefined) {
    const existing = new Set(selectedBoardIds(exam).map(String));
    const boardIds = [...new Set(selectedBoardIds(payload).map(String))];
    await assertBoardsUsable(boardIds.filter((id) => !existing.has(id)));
    if (boardIds.length !== existing.size || boardIds.some((id) => !existing.has(id))) {
      await assertPaperMatchesBoard(await paperQuestions(exam), boardIds);
    }
    payload = { ...payload, boardIds, boardId: null };
  }

  const { settings, ...rest } = payload;
  Object.assign(exam, rest);
  if (payload.accessMode !== undefined) exam.accessMode = payload.accessMode;
  if (settings) exam.settings = { ...exam.settings.toObject(), ...settings };

  assertDurationFits(exam);

  exam.updatedBy = user.id;
  await exam.save();

  return getExam(id);
}

/**
 * Replaces the whole paper: marking scheme, sections and the questions in
 * each. Questions must be active, unique across the paper and belong to one
 * of the exam's subjects. Totals are recomputed from the chosen scheme.
 */
export async function setPaper(id, payload, user) {
  await transaction(async () => {
    const exam = await loadExam(id);
    assertEditable(exam);

    const sections = normalizePaperMarking(payload, {
      existingSections: exam.sections,
      subjectQuestionTargets: exam.subjectQuestionTargets,
    });

    const entries = sections.flatMap((section) => section.questions);
    // Keep existing section ids so the client can refer back to them.
    const existing = new Set(exam.sections.map((section) => section.id));
    const storedSections = sections.map((section) => ({
      _id: section.id && existing.has(section.id) ? section.id : new Types.ObjectId(),
      title: section.title,
      instructions: section.instructions,
      questionLimit: section.questionLimit,
      marksPerQuestion: section.marksPerQuestion ?? 0,
      negativeMarksPerQuestion: section.negativeMarksPerQuestion ?? 0,
    }));

    const globalCopies = await preparePaperQuestions(exam, entries);
    exam.markingScheme = payload.markingScheme;
    const whole = payload.markingScheme === MARKING_SCHEMES.PAPER;
    exam.marksPerQuestion = whole ? payload.marksPerQuestion : undefined;
    exam.negativeMarksPerQuestion = whole ? (payload.negativeMarksPerQuestion ?? 0) : undefined;
    exam.sections = storedSections;
    exam.questions = sections.flatMap((section, sectionIndex) =>
      section.questions.map((entry, order) => ({
        questionId:
          entry.source === 'global' ? globalCopies.get(entry.questionId) : entry.questionId,
        ...(entry.source === 'global' ? { globalQuestionId: entry.questionId } : {}),
        sectionId: storedSections[sectionIndex]._id,
        order,
        ...(payload.markingScheme === MARKING_SCHEMES.QUESTION
          ? { marks: entry.marks, negativeMarks: entry.negativeMarks }
          : {}),
      })),
    );
    if(payload.curriculumTargets) exam.curriculumTargets=payload.curriculumTargets;
    exam.totalMarks = totalMarksOf(exam.markingScheme, exam.sections, exam.questions, exam);
    exam.updatedBy = user.id;
    await exam.save();
  });
  return getExam(id);
}

/**
 * Moves a draft exam to the recycle bin. Published exams must be unpublished first.
 * Its assignments and snapshots stay as they are, so restoring the exam is complete.
 */
export async function deleteExam(id, user) {
  const exam = await loadExam(id);

  if (exam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Unpublish the exam before deleting it', { code: 'EXAM_NOT_DRAFT' });
  }

  await moveToBin(Exam, exam._id, user);
  log.info({ examId: id, userId: user.id }, 'Exam moved to the recycle bin');
}

/**
 * Removes an exam for good, with its assignments and any snapshots left from earlier
 * publishes. Only the recycle bin calls this. An exam that any student has attempted is never
 * removed, so results stay intact.
 */
export async function purgeExam(exam) {
  if (await ExamAttempt.exists({ examId: exam._id })) {
    throw ApiError.conflict('Students have attempted this exam, so it cannot be deleted for good', {
      code: 'EXAM_HAS_ATTEMPTS',
    });
  }

  // Work from the snapshots that exist, so none is missed whatever the exam recorded.
  const snapshots = await ExamSnapshot.find({ examId: exam._id }).select('version');
  const cacheKeys = snapshots.flatMap(({ version }) => [
    REDIS_KEYS.examSnapshot(exam.id, version),
    REDIS_KEYS.examAnswerKey(exam.id, version),
  ]);

  if (cacheKeys.length > 0) await getRedis().del(...cacheKeys);
  await ExamSnapshot.deleteMany({ examId: exam._id });
  await ExamAssignment.deleteMany({ examId: exam._id });
  await purgePaperQuestionSnapshots(exam);
  await exam.deleteOne();

  log.info({ examId: exam.id }, 'Exam deleted for good');
}
