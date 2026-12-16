import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';
import { assertSubjectQuestionTargets } from '#modules/exams/subject-question-targets.js';
import { Types } from 'mongoose';

import { ATTEMPT_SOURCE, EXAM_STATUS, MARKING_SCHEMES, REDIS_KEYS } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { getRedis } from '#loaders/redis.js';
import { assertBoardsUsable } from '#modules/boards/board.service.js';
import { assertPaperMatchesBoard, selectedBoardIds } from '#modules/exams/exam-rules.js';
import { assertClassScope } from '#modules/classes/class.service.js';
import { normalizePaperMarking, totalMarksOf } from '#modules/exams/marking.js';
import { sectionQuestionLimits } from '#modules/exams/section-question-limits.js';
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
  teacherDraftAudience,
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

  const { startAt, ...paperDates } = dateMatch(query, DATE_FIELDS.mocks);
  const filter = { ...(await authorMockFilter(user)), ...paperDates };
  if (startAt) {
    const ids = await ExamAttempt.distinct('mockExamId', {
      sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
      startAt,
    });
    filter._id = { $in: ids };
  }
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
    const { questions, sections, ...summary } = toMockExamAuthorView(mockExam, user);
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
  const create = async () => insertMockExamDraft(await prepareMockExamDraft(payload, user), user);
  const mockExam = user.role === 'teacher' ? await transaction(create) : await create();
  log.info({ mockExamId: mockExam.id, userId: user.id }, 'Mock exam created');
  return getMockExam(mockExam.id, { user });
}

export async function prepareMockExamDraft(payload, user) {
  assertSubjectQuestionTargets(payload.subjectIds, payload.subjectQuestionTargets);
  if (user.role === 'teacher') payload.subjectIds.forEach((id) => assertSubjectScope(user, id));
  await assertSubjectsUsable(payload.subjectIds);
  await assertClassScope(user, payload.classIds);
  const boardIds = await assertBoardsUsable(selectedBoardIds(payload));
  const {
    batches,
    initialPaper = {
      markingScheme: MARKING_SCHEMES.PAPER,
      marksPerQuestion: 1,
      negativeMarksPerQuestion: 0,
      sections: [{ title: 'Section A' }],
    },
    ...details
  } = payload;
  const sections = normalizePaperMarking(
    {
      ...initialPaper,
      sections: initialPaper.sections.map((section) => ({ ...section, questions: [] })),
    },
    { subjectQuestionTargets: payload.subjectQuestionTargets },
  );
  const overall = initialPaper.markingScheme === MARKING_SCHEMES.PAPER;

  return {
    ...details,
    ...((user.role === 'teacher' || batches) && {
      organisationAudience: await teacherDraftAudience(user, batches),
    }),
    boardIds,
    boardId: null,
    markingScheme: initialPaper.markingScheme,
    ...(overall && {
      marksPerQuestion: initialPaper.marksPerQuestion,
      negativeMarksPerQuestion: initialPaper.negativeMarksPerQuestion ?? 0,
    }),
    sections: sections.map(({ questions: _questions, ...section }) => section),
  };
}

export function insertMockExamDraft(prepared, user, questionIdsBySection = []) {
  const sections = prepared.sections.map((section) => ({ ...section, _id: new Types.ObjectId() }));
  const questions = sections.flatMap(({ _id }, index) =>
    (questionIdsBySection[index] ?? []).map((questionId, order) => ({
      questionId,
      order,
      sectionId: _id,
    })),
  );
  return MockExam.create({
    ...prepared,
    sections,
    questions,
    totalMarks: totalMarksOf(prepared.markingScheme, sections, questions, prepared),
    createdBy: user.id,
    updatedBy: user.id,
  });
}

export async function updateMockExam(id, payload, user) {
  const update = () => updateDraft(id, payload, user);
  if (payload.batches) await transaction(update);
  else await update();
  return getMockExam(id, { user });
}

async function updateDraft(id, payload, user) {
  const mockExam = await loadMockExam(id, user);
  assertEditable(mockExam);
  assertSubjectQuestionTargets(
    payload.subjectIds ?? mockExam.subjectIds,
    payload.subjectQuestionTargets ?? mockExam.subjectQuestionTargets,
  );
  if (payload.subjectQuestionTargets)
    sectionQuestionLimits(mockExam.sections, payload.subjectQuestionTargets);

  if (payload.subjectIds) {
    if (user.role === 'teacher') payload.subjectIds.forEach((id) => assertSubjectScope(user, id));
    await assertSubjectsUsable(payload.subjectIds);
    assertPaperMatchesSubjects(await paperQuestions(mockExam), payload.subjectIds);
  }
  if (payload.classIds) {
    await assertClassScope(user, payload.classIds);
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

  const { settings, batches, ...rest } = payload;
  if (batches) mockExam.organisationAudience = await teacherDraftAudience(user, batches);
  Object.assign(mockExam, rest);
  if (settings) mockExam.settings = { ...mockExam.settings.toObject(), ...settings };

  mockExam.updatedBy = user.id;
  await mockExam.save();
}

export async function setPaper(id, payload, user) {
  await transaction(async () => {
    const mockExam = await loadMockExam(id, user);
    assertEditable(mockExam);

    const sections = normalizePaperMarking(payload, {
      existingSections: mockExam.sections,
      subjectQuestionTargets: mockExam.subjectQuestionTargets,
    });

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
      questionLimit: section.questionLimit,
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
    if(payload.curriculumTargets) mockExam.curriculumTargets=payload.curriculumTargets;
    mockExam.totalMarks = totalMarksOf(
      mockExam.markingScheme,
      mockExam.sections,
      mockExam.questions,
      mockExam,
    );
    mockExam.updatedBy = user.id;
    await mockExam.save();
  });
  return getMockExam(id, { user });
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
