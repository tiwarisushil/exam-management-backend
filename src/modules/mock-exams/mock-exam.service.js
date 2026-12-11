import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';
import { assertSubjectQuestionTargets } from '#modules/exams/subject-question-targets.js';
import { Types } from 'mongoose';

import { EXAM_STATUS, MARKING_SCHEMES, REDIS_KEYS } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';
import { assertBoardsUsable } from '#modules/boards/board.service.js';
import { assertPaperMatchesBoard, selectedBoardIds } from '#modules/exams/exam-rules.js';
import { assertClassesUsable } from '#modules/classes/class.service.js';
import { normalizePaperMarking, totalMarksOf } from '#modules/exams/marking.js';
import { getMockExam } from '#modules/mock-exams/mock-exam-detail.service.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import {
  authorMockFilter,
  assertEditable,
  assertPaperMatchesClasses,
  assertPaperMatchesSubjects,
  assertSubjectsUsable,
  loadMockExam,
  paperQuestions,
  preparePaperQuestions,
  toMockExamAuthorView,
} from '#modules/mock-exams/mock-exam-rules.js';
import { assertSubjectScope } from '#middlewares/authorize.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { purgePaperQuestionSnapshots } from '#modules/exams/paper-questions.service.js';
import { transaction } from '#utils/transaction.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';
import { toMongoPagination } from '#utils/pagination.js';
import { escapeRegex } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

const log = createLogger('mock-exams');

// ---------------------------------------------------------------- reads

export async function listMockExams(query, user) {
  const { page, limit, sort, status, subjectId, classId, boardId, listedOnLanding, search } = query;

  const filter = { ...authorMockFilter(user), ...dateMatch(query, DATE_FIELDS.mocks) };
  if (status) filter.status = status;
  if (subjectId) filter.$and = [{ subjectIds: subjectId }];
  if (classId) filter.classIds = classId;
  if (boardId) filter.$or = [{ boardIds: boardId }, { boardIds: { $exists: false }, boardId }];
  if (listedOnLanding !== undefined) filter.listedOnLanding = listedOnLanding;
  if (search) filter.title = { $regex: escapeRegex(search), $options: 'i' };

  const { skip } = toMongoPagination({ page, limit });

  const [mockExams, total] = await Promise.all([
    MockExam.find(filter)
      .sort(sort ?? '-createdAt')
      .skip(skip)
      .limit(limit)
      .populate('subjectIds', 'code name')
      .populate('boardId', 'code name isActive')
      .populate('boardIds', 'code name isActive')
      .populate('classIds', 'code name')
      .populate('createdBy', 'fullName'),
    MockExam.countDocuments(filter),
  ]);

  const items = mockExams.map((mockExam) => {
    const { questions, sections, ...summary } = toMockExamAuthorView(mockExam);
    return {
      ...summary,
      questionCount: questions.length,
      sectionCount: sections.length,
    };
  });

  return { items, total };
}

/** Published mocks the admin chose to feature on the public landing page. */
export async function listLandingMockExams() {
  const items = await MockExam.find({
    status: EXAM_STATUS.PUBLISHED,
    listedOnLanding: true,
  })
    .sort({ landingOrder: 1, publishedAt: -1, _id: 1 })
    .select(
      'title thumbnailUrl description subjectIds classIds durationMinutes totalMarks landingOrder publishedAt',
    )
    .populate('subjectIds', 'code name')
    .populate('classIds', 'code name')
    .limit(50);

  return items.map((item) => {
    const json = item.toJSON();
    return {
      id: json.id,
      title: json.title,
      thumbnailUrl: json.thumbnailUrl,
      description: json.description ?? '',
      subjectIds: json.subjectIds,
      classIds: json.classIds,
      durationMinutes: json.durationMinutes,
      totalMarks: json.totalMarks,
      landingOrder: json.landingOrder,
      publishedAt: json.publishedAt,
    };
  });
}

// ---------------------------------------------------------------- writes

export async function createMockExam(payload, user) {
  assertSubjectQuestionTargets(payload.subjectIds, payload.subjectQuestionTargets);
  if (user.role === 'teacher') payload.subjectIds.forEach((id) => assertSubjectScope(user, id));
  await assertSubjectsUsable(payload.subjectIds);
  await assertClassesUsable(payload.classIds);
  const boardIds = await assertBoardsUsable(selectedBoardIds(payload));
  const {
    initialPaper = {
      markingScheme: MARKING_SCHEMES.PAPER,
      marksPerQuestion: 1,
      negativeMarksPerQuestion: 0,
      sections: [{ title: 'Section A' }],
    },
    ...details
  } = payload;
  const sections = normalizePaperMarking({
    ...initialPaper,
    sections: initialPaper.sections.map((section) => ({ ...section, questions: [] })),
  });
  const overall = initialPaper.markingScheme === MARKING_SCHEMES.PAPER;

  const mockExam = await MockExam.create({
    ...details,
    boardIds,
    boardId: null,
    markingScheme: initialPaper.markingScheme,
    ...(overall && {
      marksPerQuestion: initialPaper.marksPerQuestion,
      negativeMarksPerQuestion: initialPaper.negativeMarksPerQuestion ?? 0,
    }),
    sections: sections.map(({ questions: _questions, ...section }) => section),
    createdBy: user.id,
    updatedBy: user.id,
  });
  log.info({ mockExamId: mockExam.id, userId: user.id }, 'Mock exam created');

  return getMockExam(mockExam.id);
}

export async function updateMockExam(id, payload, user) {
  const mockExam = await loadMockExam(id, user);
  assertEditable(mockExam);
  assertSubjectQuestionTargets(
    payload.subjectIds ?? mockExam.subjectIds,
    payload.subjectQuestionTargets ?? mockExam.subjectQuestionTargets,
  );

  if (payload.subjectIds) {
    if (user.role === 'teacher') payload.subjectIds.forEach((id) => assertSubjectScope(user, id));
    await assertSubjectsUsable(payload.subjectIds);
    assertPaperMatchesSubjects(await paperQuestions(mockExam), payload.subjectIds);
  }
  if (payload.classIds) {
    await assertClassesUsable(payload.classIds);
    assertPaperMatchesClasses(await paperQuestions(mockExam), payload.classIds);
  }

  if (payload.boardIds !== undefined || payload.boardId !== undefined) {
    const existing = new Set(selectedBoardIds(mockExam).map(String));
    const boardIds = [...new Set(selectedBoardIds(payload).map(String))];
    await assertBoardsUsable(boardIds.filter((id) => !existing.has(id)));
    if (boardIds.length !== existing.size || boardIds.some((id) => !existing.has(id))) {
      await assertPaperMatchesBoard(await paperQuestions(mockExam), boardIds);
    }
    payload = { ...payload, boardIds, boardId: null };
  }

  const { settings, ...rest } = payload;
  Object.assign(mockExam, rest);
  if (settings) mockExam.settings = { ...mockExam.settings.toObject(), ...settings };

  mockExam.updatedBy = user.id;
  await mockExam.save();

  return getMockExam(id);
}

export async function setPaper(id, payload, user) {
  await transaction(async () => {
    const mockExam = await loadMockExam(id, user);
    assertEditable(mockExam);

    const sections = normalizePaperMarking(payload);

    const entries = sections.flatMap((section) => section.questions);
    if (user.role === 'teacher' && entries.some((entry) => entry.source === 'global')) {
      throw ApiError.forbidden('Choose questions from your assigned subjects');
    }
    // Keep existing section ids so the client can refer back to them.
    const existing = new Set(mockExam.sections.map((section) => section.id));
    const storedSections = sections.map((section) => ({
      _id: section.id && existing.has(section.id) ? section.id : new Types.ObjectId(),
      title: section.title,
      instructions: section.instructions,
      marksPerQuestion: section.marksPerQuestion ?? 0,
      negativeMarksPerQuestion: section.negativeMarksPerQuestion ?? 0,
    }));

    const globalCopies = await preparePaperQuestions(mockExam, entries);
    mockExam.markingScheme = payload.markingScheme;
    const whole = payload.markingScheme === MARKING_SCHEMES.PAPER;
    mockExam.marksPerQuestion = whole ? payload.marksPerQuestion : undefined;
    mockExam.negativeMarksPerQuestion = whole ? (payload.negativeMarksPerQuestion ?? 0) : undefined;
    mockExam.sections = storedSections;
    mockExam.questions = sections.flatMap((section, sectionIndex) =>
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
    mockExam.totalMarks = totalMarksOf(
      mockExam.markingScheme,
      mockExam.sections,
      mockExam.questions,
      mockExam,
    );
    mockExam.updatedBy = user.id;
    await mockExam.save();
  });
  return getMockExam(id);
}

/**
 * Feature or hide a published mock on the public landing page. Admin-only.
 */
export async function setLandingVisibility(id, payload, user) {
  const mockExam = await loadMockExam(id, user);

  if (payload.listedOnLanding && mockExam.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.conflict('Only published mock exams can appear on the landing page', {
      code: 'MOCK_EXAM_NOT_PUBLISHED',
    });
  }

  mockExam.listedOnLanding = payload.listedOnLanding;
  if (payload.landingOrder !== undefined) mockExam.landingOrder = payload.landingOrder;
  if (!payload.listedOnLanding) mockExam.landingOrder = 0;
  mockExam.updatedBy = user.id;
  await mockExam.save();

  log.info(
    { mockExamId: id, listedOnLanding: mockExam.listedOnLanding, userId: user.id },
    'Mock exam landing visibility updated',
  );
  return getMockExam(id);
}

export async function deleteMockExam(id, user) {
  const mockExam = await loadMockExam(id, user);

  if (mockExam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Unpublish the mock exam before deleting it', {
      code: 'MOCK_EXAM_NOT_DRAFT',
    });
  }

  await moveToBin(MockExam, mockExam._id, user);
  log.info({ mockExamId: id, userId: user.id }, 'Mock exam moved to the recycle bin');
}

export async function purgeMockExam(mockExam) {
  const snapshots = await MockExamSnapshot.find({ mockExamId: mockExam._id }).select('version');
  const cacheKeys = snapshots.flatMap(({ version }) => [
    REDIS_KEYS.mockExamSnapshot(mockExam.id, version),
    REDIS_KEYS.mockExamAnswerKey(mockExam.id, version),
  ]);

  if (cacheKeys.length > 0) await getRedis().del(...cacheKeys);
  await MockExamSnapshot.deleteMany({ mockExamId: mockExam._id });
  await purgePaperQuestionSnapshots(mockExam);
  await mockExam.deleteOne();

  log.info({ mockExamId: mockExam.id }, 'Mock exam deleted for good');
}
