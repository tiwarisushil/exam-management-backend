import { assertCoverage } from '#modules/exams/blueprint.js';
import { transaction } from '#utils/transaction.js';
import { recordUsage } from '#modules/organisations/billing.js';
import { EXAM_STATUS, REDIS_KEYS } from '#config/constants.js';
import { getRedis } from '#loaders/redis.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { reserveCustomBatches } from '#modules/batches/batch-catalog.js';
import { replaceAssignmentRows } from '#modules/exams/exam-assignment.service.js';
import { prepareGroupAudience } from '#modules/exams/paper-audience.js';
import { Exam } from '#modules/exams/exam.model.js';
import { updatePaperThumbnail } from '#modules/exams/paper-thumbnail.service.js';
import { getExam, getPublishReadiness } from '#modules/exams/exam-detail.service.js';
import {
  assertPaperMatchesBoard,
  selectedBoardIds,
  paperQuestions,
  loadExam,
} from '#modules/exams/exam-rules.js';
import { assertPaperUnchanged } from '#modules/exams/paper-questions.service.js';
import { resolveMarks } from '#modules/exams/marking.js';
import { savePaperThumbnail } from '#modules/media/s3-storage.js';
import {
  loadQuestionSubjectSnapshots,
  questionSubjectSnapshot,
} from '#modules/exams/paper-questions.service.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';
import { newDirectLinkToken } from '#modules/exams/direct-link.js';

const log = createLogger('exams');

/** Snapshots stay in Redis for a week past the window, for late grading and review. */
const SNAPSHOT_RETENTION_SECONDS = 7 * 24 * 60 * 60;

/**
 * Freezes the paper into an immutable snapshot (docs/03, docs/04):
 *  1. validate the exam is complete and still in the future
 *  2. persist the snapshot in Mongo (durable source, holds the answer key)
 *  3. warm Redis with the student paper and, under a separate key, the answer key
 *  4. mark the exam published with the new version
 * Each question's marks are resolved from the paper's marking scheme here, so
 * the student paper and the grader never need to know which scheme was used.
 */
export async function publishExam(id, user, thumbnail, audience) {
  const exam = await loadExam(id);

  if (exam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Only draft exams can be published', { code: 'EXAM_NOT_DRAFT' });
  }

  if (audience?.mode === 'all') throw ApiError.badRequest('Choose an exam audience');
  const groupAudience = audience?.mode === 'groups';
  if (groupAudience) await prepareGroupAudience(audience, { scheduled: true });

  const questions = await paperQuestions(exam, { answers: true });
  const readiness = await getPublishReadiness(exam, questions, { groupAudience });
  if (!readiness.ready) {
    throw ApiError.badRequest('The exam is not ready to publish', {
      code: 'EXAM_NOT_READY',
      details: readiness.checks.filter((check) => !check.passed),
    });
  }

  await assertPaperMatchesBoard(questions, selectedBoardIds(exam));
  const subjectSnapshots = await loadQuestionSubjectSnapshots(questions);
  const byId = new Map(questions.map((question) => [String(question._id), question]));
  const sectionById = new Map(exam.sections.map((section) => [section.id, section]));

  const sections = exam.sections.map((section, order) => ({
    sectionId: section._id,
    order,
    title: section.title,
    ...(section.instructions ? { instructions: section.instructions } : {}),
    questionCount: exam.questions.filter((entry) => String(entry.sectionId) === section.id).length,
  }));

  // Paper order: section by section, then question order within the section.
  const sectionOrder = new Map(exam.sections.map((section, index) => [section.id, index]));
  const ordered = [...exam.questions].sort(
    (a, b) =>
      sectionOrder.get(String(a.sectionId)) - sectionOrder.get(String(b.sectionId)) ||
      a.order - b.order,
  );

  const paper = ordered.map((entry, order) => {
    const question = byId.get(String(entry.questionId));
    const { marks, negativeMarks } = resolveMarks(
      exam.markingScheme,
      sectionById.get(String(entry.sectionId)),
      entry,
      exam,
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
  assertCoverage(exam,paper);
  const answerKey = questions.map((question) => ({
    questionId: question._id,
    correctAnswer: question.correctAnswer,
    ...(question.explanation ? { explanation: question.explanation } : {}),
  }));

  // Count from the newest stored snapshot, not only from the exam: an earlier publish that
  // died after saving its snapshot would otherwise make every retry reuse a taken version.
  const latest = await ExamSnapshot.findOne({ examId: exam._id })
    .sort('-version')
    .select('version');
  const version = Math.max(exam.snapshotVersion, latest?.version ?? 0) + 1;
  const totalMarks = paper.reduce((sum, entry) => sum + entry.marks, 0);
  const directLink = exam.accessMode === 'direct_link' ? newDirectLinkToken() : null;

  await ExamSnapshot.create({
    examId: exam._id,
    version,
    markingScheme: exam.markingScheme,
    sections,
    paper,
    answerKey,
    totalMarks,
    durationMinutes: exam.durationMinutes,
    scheduleStart: exam.scheduleStart,
    scheduleEnd: exam.scheduleEnd,
    settings: exam.settings.toObject(),
    publishedBy: user.id,
  });

  let thumbnailUrl;
  try {
    if (Buffer.isBuffer(thumbnail)) thumbnailUrl = await savePaperThumbnail(thumbnail, exam.id);
    await warmSnapshotCache(exam, version, { sections, paper, answerKey, totalMarks });
  } catch (error) {
    // Do not leave a snapshot behind for an exam that never became published.
    await ExamSnapshot.deleteOne({ examId: exam._id, version });
    throw error;
  }

  await transaction(async () => {
    const current = await loadExam(id);
    if (current.status !== EXAM_STATUS.DRAFT) throw ApiError.conflict('Exam already published');
    assertPaperUnchanged(exam, current);
    if (groupAudience) {
      const groups = await prepareGroupAudience(audience, { scheduled: true });
      await reserveCustomBatches(groups.codes);
      await replaceAssignmentRows(id, [], groups.codes, user);
      current.excludedStudentIds = groups.excludedStudentIds;
    }
    if (!current.firstPublishedAt) {
      await recordUsage(0, 1);
      current.firstPublishedAt = new Date();
    }
    current.status = EXAM_STATUS.PUBLISHED;
    if (directLink) {
      current.directLinkTokenHash = directLink.hash;
      current.directLinkTokenCiphertext = directLink.ciphertext;
    }
    if (thumbnailUrl) current.thumbnailUrl = thumbnailUrl;
    current.snapshotVersion = version;
    current.totalMarks = totalMarks;
    current.publishedAt = new Date();
    current.updatedBy = user.id;
    await current.save();
  });

  log.info(
    { examId: id, version, questions: paper.length, sections: sections.length },
    'Exam published',
  );
  return getExam(id);
}

export async function replaceThumbnail(id, user, image) {
  return updatePaperThumbnail(Exam, await loadExam(id), user, image);
}

/** Back to draft for edits. Only before the window opens, so no attempt can exist yet. */
export async function unpublishExam(id, user) {
  const exam = await loadExam(id);

  if (exam.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.conflict('Only published exams can be unpublished', {
      code: 'EXAM_NOT_PUBLISHED',
    });
  }
  if (exam.scheduleStart <= new Date()) {
    throw ApiError.conflict('The exam window has opened; it can no longer be unpublished', {
      code: 'EXAM_STARTED',
    });
  }

  exam.status = EXAM_STATUS.DRAFT;
  exam.directLinkTokenHash = undefined;
  exam.directLinkTokenCiphertext = undefined;
  exam.updatedBy = user.id;
  await exam.save();

  log.info({ examId: id }, 'Exam unpublished');
  return getExam(id);
}

async function warmSnapshotCache(exam, version, { sections, paper, answerKey, totalMarks }) {
  const secondsUntilEnd = Math.ceil((exam.scheduleEnd.getTime() - Date.now()) / 1000);
  const ttl = Math.max(secondsUntilEnd, 0) + SNAPSHOT_RETENTION_SECONDS;
  const examId = exam.id;

  const studentPaper = {
    examId,
    version,
    title: exam.title,
    instructions: exam.description ?? '',
    durationMinutes: exam.durationMinutes,
    scheduleStart: exam.scheduleStart,
    scheduleEnd: exam.scheduleEnd,
    settings: exam.settings.toObject(),
    markingScheme: exam.markingScheme,
    totalMarks,
    sections,
    questions: paper,
  };

  await getRedis()
    .multi()
    .set(REDIS_KEYS.examSnapshot(examId, version), JSON.stringify(studentPaper), 'EX', ttl)
    .set(REDIS_KEYS.examAnswerKey(examId, version), JSON.stringify(answerKey), 'EX', ttl)
    .exec();
}
