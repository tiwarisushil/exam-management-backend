import { ATTEMPT_SOURCE, EXAM_STATUS, REDIS_KEYS } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { assertPaperMatchesBoard, selectedBoardIds } from '#modules/exams/exam-rules.js';
import { assertPaperUnchanged } from '#modules/exams/paper-questions.service.js';
import { resolveMarks } from '#modules/exams/marking.js';
import { getMockExam, getPublishReadiness } from '#modules/mock-exams/mock-exam-detail.service.js';
import {
  paperQuestions,
  loadMockExam,
  toMockSettings,
} from '#modules/mock-exams/mock-exam-rules.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import {
  loadQuestionSubjectSnapshots,
  questionSubjectSnapshot,
} from '#modules/exams/paper-questions.service.js';
import { transaction } from '#utils/transaction.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('mock-exams');

/** Practice papers stay warm for a long time — students may start any day. */
const SNAPSHOT_RETENTION_SECONDS = 90 * 24 * 60 * 60;

export async function publishMockExam(id, user) {
  const mockExam = await loadMockExam(id);

  if (mockExam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Only draft mock exams can be published', {
      code: 'MOCK_EXAM_NOT_DRAFT',
    });
  }

  const questions = await paperQuestions(mockExam, { answers: true });
  const readiness = await getPublishReadiness(mockExam, questions);
  if (!readiness.ready) {
    throw ApiError.badRequest('The mock exam is not ready to publish', {
      code: 'MOCK_EXAM_NOT_READY',
      details: readiness.checks.filter((check) => !check.passed),
    });
  }

  await assertPaperMatchesBoard(questions, selectedBoardIds(mockExam));
  const subjectSnapshots = await loadQuestionSubjectSnapshots(questions);
  const { sections, paper, answerKey, totalMarks } = buildMockSnapshot(
    mockExam,
    questions,
    subjectSnapshots,
  );

  const latest = await MockExamSnapshot.findOne({ mockExamId: mockExam._id })
    .sort('-version')
    .select('version');
  const version = Math.max(mockExam.snapshotVersion, latest?.version ?? 0) + 1;

  await MockExamSnapshot.create({
    mockExamId: mockExam._id,
    version,
    markingScheme: mockExam.markingScheme,
    sections,
    paper,
    answerKey,
    totalMarks,
    durationMinutes: mockExam.durationMinutes,
    settings: toMockSettings(mockExam.settings.toObject()),
    publishedBy: user.id,
  });

  try {
    await warmSnapshotCache(mockExam, version, { sections, paper, answerKey, totalMarks });
  } catch (error) {
    await MockExamSnapshot.deleteOne({ mockExamId: mockExam._id, version });
    throw error;
  }

  await transaction(async () => {
    const current = await loadMockExam(id);
    if (current.status !== EXAM_STATUS.DRAFT)
      throw ApiError.conflict('Mock exam already published');
    assertPaperUnchanged(mockExam, current);
    current.status = EXAM_STATUS.PUBLISHED;
    current.snapshotVersion = version;
    current.totalMarks = totalMarks;
    current.publishedAt = new Date();
    current.updatedBy = user.id;
    await current.save();
  });

  log.info(
    { mockExamId: id, version, questions: paper.length, sections: sections.length },
    'Mock exam published',
  );
  return getMockExam(id);
}

export async function unpublishMockExam(id, user) {
  const mockExam = await loadMockExam(id);

  if (mockExam.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.conflict('Only published mock exams can be unpublished', {
      code: 'MOCK_EXAM_NOT_PUBLISHED',
    });
  }
  if (
    await ExamAttempt.exists({
      mockExamId: mockExam._id,
      sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
    })
  ) {
    throw ApiError.conflict(
      'Students have already started this mock exam; it cannot be unpublished',
      {
        code: 'MOCK_EXAM_HAS_ATTEMPTS',
      },
    );
  }

  mockExam.status = EXAM_STATUS.DRAFT;
  mockExam.listedOnLanding = false;
  mockExam.landingOrder = 0;
  mockExam.updatedBy = user.id;
  await mockExam.save();

  log.info({ mockExamId: id }, 'Mock exam unpublished');
  return getMockExam(id);
}

async function warmSnapshotCache(mockExam, version, { sections, paper, answerKey, totalMarks }) {
  const ttl = SNAPSHOT_RETENTION_SECONDS;
  const mockExamId = mockExam.id;

  const studentPaper = {
    mockExamId,
    version,
    title: mockExam.title,
    instructions: mockExam.description ?? '',
    durationMinutes: mockExam.durationMinutes,
    settings: toMockSettings(mockExam.settings.toObject()),
    markingScheme: mockExam.markingScheme,
    totalMarks,
    sections,
    questions: paper,
  };

  await getRedis()
    .multi()
    .set(REDIS_KEYS.mockExamSnapshot(mockExamId, version), JSON.stringify(studentPaper), 'EX', ttl)
    .set(REDIS_KEYS.mockExamAnswerKey(mockExamId, version), JSON.stringify(answerKey), 'EX', ttl)
    .exec();
}

export function buildMockSnapshot(mockExam, questions, subjectSnapshots = new Map()) {
  const byId = new Map(questions.map((question) => [String(question._id), question]));
  const sectionById = new Map(mockExam.sections.map((section) => [section.id, section]));

  const sections = mockExam.sections.map((section, order) => ({
    sectionId: section._id,
    order,
    title: section.title,
    ...(section.instructions ? { instructions: section.instructions } : {}),
    questionCount: mockExam.questions.filter((entry) => String(entry.sectionId) === section.id)
      .length,
  }));

  const sectionOrder = new Map(mockExam.sections.map((section, index) => [section.id, index]));
  const ordered = [...mockExam.questions].sort(
    (a, b) =>
      sectionOrder.get(String(a.sectionId)) - sectionOrder.get(String(b.sectionId)) ||
      a.order - b.order,
  );

  const paper = ordered.map((entry, order) => {
    const question = byId.get(String(entry.questionId));
    const { marks, negativeMarks } = resolveMarks(
      mockExam.markingScheme,
      sectionById.get(String(entry.sectionId)),
      entry,
      mockExam,
    );
    return {
      questionId: question._id,
      ...questionSubjectSnapshot(question, subjectSnapshots),
      sectionId: entry.sectionId,
      order,
      type: question.type,
      stem: question.stem ?? '',
      media: question.media ?? [],
      optionsInImage: question.optionsInImage,
      ...(question.options?.length ? { options: question.options } : {}),
      marks,
      negativeMarks,
    };
  });
  const answerKey = questions.map((question) => ({
    questionId: question._id,
    correctAnswer: question.correctAnswer,
    ...(question.explanation ? { explanation: question.explanation } : {}),
  }));

  const totalMarks = paper.reduce((sum, entry) => sum + entry.marks, 0);
  return { sections, paper, answerKey, totalMarks };
}
