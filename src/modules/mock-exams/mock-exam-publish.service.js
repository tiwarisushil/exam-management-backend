import { MockTestBundle, BundlePurchase } from '#modules/individuals/bundle.models.js';
import { assertCoverage } from '#modules/exams/blueprint.js';
import { ATTEMPT_SOURCE, EXAM_STATUS, REDIS_KEYS } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { assertClassScope } from '#modules/classes/class.service.js';
import { assertPaperMatchesBoard, selectedBoardIds } from '#modules/exams/exam-rules.js';
import { assertPaperUnchanged } from '#modules/exams/paper-questions.service.js';
import { updatePaperThumbnail } from '#modules/exams/paper-thumbnail.service.js';
import { prepareGroupAudience } from '#modules/exams/paper-audience.js';
import { reserveCustomBatches } from '#modules/batches/batch-catalog.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { recordUsage } from '#modules/organisations/billing.js';
import { resolveMarks } from '#modules/exams/marking.js';
import { savePaperThumbnail } from '#modules/media/s3-storage.js';
import { getMockExam, getPublishReadiness } from '#modules/mock-exams/mock-exam-detail.service.js';
import {
  assertPaperMatchesClasses,
  assertPaperMatchesSubjects,
  assertSubjectsUsable,
  paperQuestions,
  loadMockExam,
  toMockSettings,
} from '#modules/mock-exams/mock-exam-rules.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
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

// Teachers can confirm the saved batches, never replace them with a broader audience.
function assertTeacherAudience(mock, audience) {
  const saved = mock.organisationAudience.batches;
  if (!saved.length || mock.organisationAudience.classIds.length || audience?.mode === 'all') {
    throw ApiError.forbidden('Choose your assigned batches in Details before publishing');
  }
  if (audience?.mode !== 'groups') return;
  const requested = new Set(audience.batches);
  if (
    audience.classIds.length ||
    audience.excludedStudentIds.length ||
    requested.size !== saved.length ||
    saved.some((name) => !requested.has(name))
  ) {
    throw ApiError.forbidden('Publish only to the batches saved in Details');
  }
}

export async function publishMockExam(id, user, thumbnail, audience) {
  const mockExam = await loadMockExam(id, user);

  if (mockExam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Only draft mock exams can be published', {
      code: 'MOCK_EXAM_NOT_DRAFT',
    });
  }

  if (audience && audience.mode !== 'current' && inPlatformScope()) {
    throw ApiError.badRequest('Organisation audiences are available for organisation mocks');
  }
  const teacher = user.role === 'teacher';
  if (teacher) {
    assertTeacherAudience(mockExam, audience);
    await assertSubjectsUsable(mockExam.subjectIds);
    await assertClassScope(user, mockExam.classIds);
  } else if (audience?.mode === 'groups') await prepareGroupAudience(audience);

  const questions = await paperQuestions(mockExam, { answers: true });
  if (teacher) {
    assertPaperMatchesSubjects(questions, mockExam.subjectIds);
    assertPaperMatchesClasses(questions, mockExam.classIds);
  }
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

  let thumbnailUrl;
  if (Buffer.isBuffer(thumbnail)) thumbnailUrl = await savePaperThumbnail(thumbnail, mockExam.id);

  await transaction(async () => {
    const current = await loadMockExam(id, user);
    if (current.status !== EXAM_STATUS.DRAFT)
      throw ApiError.conflict('Mock exam already published');
    assertPaperUnchanged(mockExam, current);
    if (teacher) {
      assertTeacherAudience(current, audience);
      await reserveCustomBatches(current.organisationAudience.batches);
    } else if (audience?.mode === 'groups') {
      const { batches, classIds, excludedStudentIds } = await prepareGroupAudience(audience);
      await reserveCustomBatches(batches);
      current.organisationAudience = { batches, classIds };
      current.excludedStudentIds = excludedStudentIds;
    } else if (audience?.mode === 'all') {
      current.organisationAudience = { batches: [], classIds: [] };
      current.excludedStudentIds = [];
    }
    // Unpublishing retains the version, so only the first publication uses a slot.
    if (!inPlatformScope() && !current.snapshotVersion) await recordUsage(0, 0, 1);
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
    current.status = EXAM_STATUS.PUBLISHED;
    if (thumbnailUrl) current.thumbnailUrl = thumbnailUrl;
    current.snapshotVersion = version;
    current.totalMarks = totalMarks;
    current.publishedAt = new Date();
    current.updatedBy = user.id;
    await current.save();
  });

  await warmSnapshotCache(mockExam, version, { sections, paper, answerKey, totalMarks }).catch(
    (err) => log.warn({ err, mockExamId: id, version }, 'Could not cache published mock exam'),
  );
  log.info(
    { mockExamId: id, version, questions: paper.length, sections: sections.length },
    'Mock exam published',
  );
  return getMockExam(id, { user });
}

export async function replaceThumbnail(id, user, image) {
  return updatePaperThumbnail(MockExam, await loadMockExam(id, user), user, image);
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

  if (
    inPlatformScope() &&
    ((await MockTestBundle.exists({ status: 'published', 'tests.mockId': mockExam._id })) ||
      (await BundlePurchase.exists({ testIds: mockExam._id })))
  )
    throw ApiError.conflict(
      'This mock is part of a published bundle or a reserved or purchased order and must remain available.',
      { code: 'MOCK_BUNDLE_IN_USE' },
    );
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
  assertCoverage(mockExam, paper);
  const answerKey = questions.map((question) => ({
    questionId: question._id,
    correctAnswer: question.correctAnswer,
    ...(question.explanation ? { explanation: question.explanation } : {}),
  }));

  const totalMarks = paper.reduce((sum, entry) => sum + entry.marks, 0);
  return { sections, paper, answerKey, totalMarks };
}
