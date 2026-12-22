import { attemptBundle, bundleAccess } from '#modules/individuals/bundle-access.js';
import { placement } from '#modules/learning/performance.js';
import { randomBytes } from 'node:crypto';

import {
  ATTEMPT_SOURCE,
  ATTEMPT_STATUS,
  EXAM_STATUS,
  INTEGRITY_WARNING_LIMIT,
  INTEGRITY_WARNING_TYPES,
  REDIS_KEYS,
  ROLES,
} from '#config/constants.js';
import {
  answerTtlSeconds,
  readLiveAnswers,
  readMockSnapshotAnswerKey,
  readMockSnapshotPaper,
  readSnapshotPaper,
  sealLiveAnswers,
  withRedisLock,
  writeLiveAnswers,
} from '#modules/attempts/attempt-redis.js';
import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { orderQuestionsBySection, shuffleCopy } from '#modules/attempts/shuffle.js';
import { studentAssignmentGroups } from '#modules/classes/student-placement.js';
import { isExcludedFromPaper } from '#modules/exams/paper-audience.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { answerFlushQueue, gradingQueue } from '#jobs/queues.js';
import {
  assertMockAccess,
  mockAccess,
  resolveMockClasses,
} from '#modules/mock-exams/mock-exam-access.js';
import * as mockEnrolmentService from '#modules/mock-exams/mock-exam-enrolment.service.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { toMockSettings } from '#modules/mock-exams/mock-exam-rules.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { roleHasPermission, PERMISSIONS } from '#config/permissions.js';
import { createLogger } from '#utils/logger.js';
import { organisationId } from '#modules/organisations/context.js';

const log = createLogger('attempts');
const questionIdsByPaper = new Map();
const PAPER_CACHE_LIMIT = 256;

/**
 * Exam runtime (docs/04, docs/05). Redis is live source of truth for answers;
 * Mongo catches up via BullMQ flush; grading is async after submit.
 * Supports scheduled exams and mock exams via sourceType.
 */

/** Assigned exams + enrolled mocks this student may take. */
export async function listMine(user, requestedBundle) {
  const student = await loadActiveStudent(user.id);
  const bundleId = student.role === ROLES.INDIVIDUAL ? requestedBundle : undefined;
  const groups = await studentAssignmentGroups(student);

  const assignmentFilter = {
    $or: [{ studentId: student._id }, ...(groups.length ? [{ batch: { $in: groups } }] : [])],
  };
  const [assignments, enrolments, attemptedExamIds] = await Promise.all([
    ExamAssignment.find(assignmentFilter).select('examId').lean(),
    MockExamEnrolment.find({ studentId: student._id }).select('mockExamId').lean(),
    ExamAttempt.distinct('examId', { studentId: student._id, examId: { $ne: null } }),
  ]);

  const examIds = [
    ...new Set([...assignments.map((row) => row.examId), ...attemptedExamIds].map(String)),
  ];
  const mockExamIds = [...new Set(enrolments.map((row) => String(row.mockExamId)))];
  if (!examIds.length && !mockExamIds.length) return { items: [] };

  const [exams, mocks, attempts] = await Promise.all([
    examIds.length
      ? Exam.find({
          _id: { $in: examIds },
          status: EXAM_STATUS.PUBLISHED,
          accessMode: 'platform',
          excludedStudentIds: { $ne: student._id },
        })
          .select(
            'settings.cameraEnabled title thumbnailUrl scheduleStart scheduleEnd durationMinutes totalMarks description resultsPublishedAt',
          )
          .sort({ scheduleStart: 1 })
          .lean()
      : [],
    mockExamIds.length
      ? MockExam.find({ _id: { $in: mockExamIds }, status: EXAM_STATUS.PUBLISHED })
          .select(
            'settings.cameraEnabled title thumbnailUrl durationMinutes totalMarks description listedOnLanding organisationAudience eligibility bundleOnly planIds price ownerId excludedStudentIds',
          )
          .sort({ publishedAt: -1, _id: 1 })
          .lean()
      : [],
    ExamAttempt.find({
      studentId: student._id,
      $or: [
        ...(examIds.length ? [{ examId: { $in: examIds } }] : []),
        ...(mockExamIds.length ? [{ mockExamId: { $in: mockExamIds } }] : []),
      ],
    })
      .select(
        'examId mockExamId bundleId trialBundleId sourceType status startAt serverEndAt submittedAt gradedAt score maxScore',
      )
      .lean(),
  ]);

  // Auto-close timed-out attempts so Home / My papers never show a dead "Resume".
  const liveAttempts = attempts.filter((row) => row.status === ATTEMPT_STATUS.IN_PROGRESS);
  if (liveAttempts.length > 0) {
    await Promise.all(liveAttempts.map((row) => finalizeExpiredAttempt(row)));
  }

  const refreshed =
    liveAttempts.length > 0
      ? await ExamAttempt.find({
          studentId: student._id,
          $or: [
            ...(examIds.length ? [{ examId: { $in: examIds } }] : []),
            ...(mockExamIds.length ? [{ mockExamId: { $in: mockExamIds } }] : []),
          ],
        })
          .select(
            'examId mockExamId bundleId trialBundleId sourceType status startAt serverEndAt submittedAt gradedAt score maxScore',
          )
          .lean()
      : attempts;

  const attemptByExam = new Map(
    refreshed.filter((row) => row.examId).map((row) => [String(row.examId), row]),
  );

  /** Latest attempt + total count per mock (retakes allowed). */
  const grants = await bundleAccess(student, mocks);
  const mockAttemptStats = new Map();
  for (const row of refreshed.filter((entry) => entry.mockExamId)) {
    const key = String(row.mockExamId);
    const grant = grants.get(key);
    if (bundleId != null && attemptBundle(row, grant) !== bundleId) continue;
    const current = mockAttemptStats.get(key);
    if (!current) {
      mockAttemptStats.set(key, { latest: row, count: 1 });
      continue;
    }
    current.count += 1;
    if (new Date(row.startAt) > new Date(current.latest.startAt)) {
      current.latest = row;
    }
  }

  const examItems = exams.map((exam) => {
    const attempt = attemptByExam.get(String(exam._id));
    return serializeLobbyItem(exam, attempt, ATTEMPT_SOURCE.EXAM);
  });

  const classes = await resolveMockClasses(student, mocks);
  const mockItems = mocks.flatMap((mock) => {
    const stats = mockAttemptStats.get(String(mock._id));
    const access = mockAccess(mock, student, classes, grants, bundleId);
    if (isExcludedFromPaper(mock, student._id) || (access === 'hidden' && !stats)) return [];
    const item = serializeLobbyItem(mock, stats?.latest ?? null, ATTEMPT_SOURCE.MOCK_EXAM, {
      attemptCount: stats?.count ?? 0,
    });
    item.locked = !['available', 'trial'].includes(access);
    if (item.locked) item.canRetake = false;
    if (student.role === ROLES.INDIVIDUAL) {
      item.price = grants.has(String(mock._id)) ? null : mock.price;
      item.canPreview =
        !item.locked &&
        String(mock.ownerId) === String(student._id) &&
        [ATTEMPT_STATUS.SUBMITTED, ATTEMPT_STATUS.GRADED].includes(stats?.latest?.status);
    }
    return [item];
  });

  return {
    items: [...examItems, ...mockItems],
  };
}

/** Open exams to apply for + published mocks to enrol in. */
export async function listCatalog(user) {
  const mocks = await mockEnrolmentService.listAvailableMocksForStudent(user.id);
  return { mocks };
}

export async function startAttempt(examId, user) {
  if (user.role !== ROLES.STUDENT) throw ApiError.forbidden();
  const student = await loadActiveStudent(user.id);

  const exam = await Exam.findById(examId);
  if (!exam || exam.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.notFound('Exam not found or not published');
  }
  if (
    (exam.accessMode === 'direct_link' && user.directExamId !== String(exam._id)) ||
    (exam.accessMode !== 'direct_link' && user.directExamId)
  ) {
    throw ApiError.notFound('Exam not found');
  }

  const now = new Date();
  if (now < exam.scheduleStart) {
    throw ApiError.conflict('The exam has not started yet', { code: 'EXAM_NOT_STARTED' });
  }
  if (now > exam.scheduleEnd) {
    throw ApiError.conflict('The exam window has closed', { code: 'EXAM_CLOSED' });
  }

  if (isExcludedFromPaper(exam, student._id)) {
    throw ApiError.forbidden('You are not eligible for this exam', { code: 'NOT_ASSIGNED' });
  }
  const existing = await ExamAttempt.findOne({ examId, studentId: user.id });
  if (existing) return serializeAttempt(existing, exam, ATTEMPT_SOURCE.EXAM);
  await assertAssigned(examId, student);

  const lockKey = REDIS_KEYS.startLock(examId, user.id);
  const { acquired, result } = await withRedisLock(lockKey, async () => {
    const again = await ExamAttempt.findOne({ examId, studentId: user.id });
    if (again) return again;

    const startAt = new Date();
    const durationMs = exam.durationMinutes * 60_000;
    const graceMs = (exam.settings?.graceSeconds ?? 60) * 1000;
    const serverEndAt = new Date(
      Math.min(startAt.getTime() + durationMs + graceMs, exam.scheduleEnd.getTime() + graceMs),
    );

    return ExamAttempt.create({
      ...(await placement(student)),
      sourceType: ATTEMPT_SOURCE.EXAM,
      examId: exam._id,
      studentId: user.id,
      snapshotVersion: exam.snapshotVersion,
      status: ATTEMPT_STATUS.IN_PROGRESS,
      startAt,
      serverEndAt,
      shuffleSeed: randomBytes(8).toString('hex'),
      maxScore: exam.totalMarks,
    });
  });

  if (!acquired) {
    const raced = await ExamAttempt.findOne({ examId, studentId: user.id });
    if (raced) return serializeAttempt(raced, exam, ATTEMPT_SOURCE.EXAM);
    throw ApiError.conflict('Could not start the attempt; try again', { code: 'START_BUSY' });
  }

  return serializeAttempt(result, exam, ATTEMPT_SOURCE.EXAM);
}

export async function startMockAttempt(mockExamId, user, preferredBundleId) {
  const student = await loadActiveStudent(user.id);

  const mockExam = await MockExam.findById(mockExamId);
  if (!mockExam || mockExam.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.notFound('Mock exam not found or not published');
  }

  if (isExcludedFromPaper(mockExam, student._id)) throw ApiError.notFound('Mock exam not found');
  const scope = student.role === ROLES.INDIVIDUAL ? preferredBundleId : undefined;
  if (scope != null && (typeof scope !== 'string' || !/^[a-f0-9]{24}$/.test(scope)))
    throw ApiError.notFound('Bundle not found');
  async function findOpenMock() {
    const rows = await ExamAttempt.find({
      mockExamId: mockExam._id,
      studentId: student._id,
      status: ATTEMPT_STATUS.IN_PROGRESS,
    }).sort({ startAt: -1 });
    if (scope == null || !rows.length) return rows[0] ?? null;
    const grants = await bundleAccess(student, [mockExam]);
    const grant = grants.get(String(mockExam._id));
    return rows.find((row) => attemptBundle(row, grant) === scope) ?? null;
  }
  const lockKey = REDIS_KEYS.startLock(`mock:${mockExamId}`, user.id);
  const { acquired, result } = await withRedisLock(lockKey, async () => {
    // Resume only an open attempt; finished attempts stay in history and a new one is created.
    const inProgress = await findOpenMock();
    const resumed = await finalizeExpiredAttempt(inProgress);
    if (resumed?.status === ATTEMPT_STATUS.IN_PROGRESS) return resumed;

    const currentMock = await MockExam.findById(mockExamId);
    if (!currentMock || currentMock.status !== EXAM_STATUS.PUBLISHED) {
      throw ApiError.notFound('Mock exam not found or not published');
    }
    const origin = await assertMockAccess(
      currentMock,
      await loadActiveStudent(user.id),
      preferredBundleId,
    );
    // Mock papers are practice: start whenever enrolled, not tied to a schedule window.
    const enrolled = await MockExamEnrolment.exists({
      mockExamId: currentMock._id,
      studentId: student._id,
    });
    if (!enrolled) {
      throw ApiError.forbidden('Enrol in this mock exam before starting', {
        code: 'NOT_ENROLLED',
      });
    }

    const startAt = new Date();
    const durationMs = currentMock.durationMinutes * 60_000;
    const serverEndAt = new Date(startAt.getTime() + durationMs);

    return ExamAttempt.create({
      ...(await placement(student)),
      sourceType: ATTEMPT_SOURCE.MOCK_EXAM,
      mockExamId: currentMock._id,
      studentId: student._id,
      ...origin,
      snapshotVersion: currentMock.snapshotVersion,
      status: ATTEMPT_STATUS.IN_PROGRESS,
      startAt,
      serverEndAt,
      shuffleSeed: randomBytes(8).toString('hex'),
      maxScore: currentMock.totalMarks,
    });
  });

  if (!acquired) {
    const raced = await findOpenMock();
    if (raced && !isPastServerEnd(raced))
      return serializeAttempt(raced, mockExam, ATTEMPT_SOURCE.MOCK_EXAM);
    throw ApiError.conflict('Could not start the attempt; try again', { code: 'START_BUSY' });
  }

  return serializeAttempt(result, mockExam, ATTEMPT_SOURCE.MOCK_EXAM);
}

export async function getPaper(attemptId, user) {
  let attempt = await loadAttemptForStudent(attemptId, user);
  attempt = await finalizeExpiredAttempt(attempt);
  const paper = await loadStudentPaper(attempt);
  const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM;

  let questions = paper.questions ?? [];
  if (paper.settings?.shuffleQuestions) {
    questions = shuffleCopy(questions, `${attempt.shuffleSeed}:q`);
  }
  questions = orderQuestionsBySection(questions, paper.sections);
  if (paper.settings?.shuffleOptions) {
    questions = questions.map((question) => {
      if (!question.options?.length || question.optionsInImage) return question;
      return {
        ...question,
        options: shuffleCopy(question.options, `${attempt.shuffleSeed}:o:${question.questionId}`),
      };
    });
  }

  const [live, stored] = await Promise.all([
    readLiveAnswers(attempt.id),
    AttemptAnswer.find({ attemptId: attempt.id }).select('questionId answer savedAt').lean(),
  ]);
  const latest = new Map(
    stored.map((row) => [
      String(row.questionId),
      {
        questionId: String(row.questionId),
        value: row.answer,
        savedAt: row.savedAt,
      },
    ]),
  );
  for (const [questionId, payload] of Object.entries(live)) {
    const savedAt = new Date(payload.savedAt);
    if (!latest.has(questionId) || savedAt > latest.get(questionId).savedAt) {
      latest.set(questionId, { questionId, value: payload.value ?? null, savedAt });
    }
  }
  for (const key of attempt.activeSeconds?.keys() ?? [])
    if (!latest.has(key)) latest.set(key, { questionId: key, value: null, savedAt: null });
  const savedAnswers = [...latest.values()].map((r) => ({
    ...r,
    timeSpentSeconds: attempt.activeSeconds?.get(r.questionId),
  }));

  return {
    attemptId: attempt.id,
    sourceType: attempt.sourceType ?? ATTEMPT_SOURCE.EXAM,
    examId: attempt.examId ? String(attempt.examId) : null,
    mockExamId: attempt.mockExamId ? String(attempt.mockExamId) : null,
    version: attempt.snapshotVersion,
    title: paper.title,
    instructions: paper.instructions ?? '',
    durationMinutes: paper.durationMinutes,
    ...(!isMock && { scheduleStart: paper.scheduleStart, scheduleEnd: paper.scheduleEnd }),
    serverEndAt: attempt.serverEndAt,
    startAt: attempt.startAt,
    status: attempt.status,
    settings: isMock ? toMockSettings(paper.settings) : paper.settings,
    totalMarks: paper.totalMarks,
    sections: paper.sections ?? [],
    questions: questions.map((question) => ({
      questionId: String(question.questionId),
      sectionId: String(question.sectionId),
      order: question.order,
      type: question.type,
      stem: question.stem ?? '',
      media: question.media ?? [],
      ...(question.optionsInImage ? { optionsInImage: true } : {}),
      ...(question.options?.length
        ? {
            options: question.options.map((option) => ({
              key: option.key,
              text: option.text,
              image: option.image,
            })),
          }
        : {}),
      marks: question.marks,
    })),
    savedAnswers,
    integrityWarningCount: attempt.integrityWarningCount ?? 0,
    integrityWarningLimit: INTEGRITY_WARNING_LIMIT,
  };
}

/**
 * Record a lockdown integrity strike (e.g. left fullscreen). Persists a per-attempt
 * log for this student/exam. The third strike auto-submits the attempt.
 */
export async function recordIntegrityWarning(attemptId, body, user) {
  let attempt = await loadAttemptForStudent(attemptId, user);
  attempt = await finalizeExpiredAttempt(attempt);

  if (attempt.status === ATTEMPT_STATUS.SUBMITTED || attempt.status === ATTEMPT_STATUS.GRADED) {
    return serializeIntegrityState(attempt, { alreadySubmitted: true });
  }

  if (attempt.status !== ATTEMPT_STATUS.IN_PROGRESS) {
    throw ApiError.conflict('Warnings can only be recorded while the attempt is in progress', {
      code: 'ATTEMPT_NOT_IN_PROGRESS',
    });
  }

  const type = body.type ?? INTEGRITY_WARNING_TYPES.FULLSCREEN_EXIT;
  const detail = body.detail ? String(body.detail).slice(0, 200) : undefined;
  const userAgent = body.userAgent ? String(body.userAgent).slice(0, 300) : undefined;
  const now = new Date();

  while (attempt?.status === ATTEMPT_STATUS.IN_PROGRESS) {
    const previous = attempt.integrityWarningCount ?? 0;
    const warningNumber = previous + 1;
    const shouldSubmit = warningNumber >= INTEGRITY_WARNING_LIMIT;
    const updated = await ExamAttempt.findOneAndUpdate(
      {
        _id: attempt._id,
        status: ATTEMPT_STATUS.IN_PROGRESS,
        integrityWarningCount: previous === 0 ? { $in: [0, null] } : previous,
      },
      {
        $set: {
          integrityWarningCount: warningNumber,
          ...(shouldSubmit && { status: ATTEMPT_STATUS.SUBMITTED, submittedAt: now }),
        },
        $push: { integrityLogs: { type, warningNumber, at: now, detail, userAgent } },
      },
      { new: true },
    );
    if (updated) {
      if (shouldSubmit) await enqueueAttemptGrading(updated);
      return serializeIntegrityState(updated, { shouldSubmit, submitted: shouldSubmit });
    }
    attempt = await ExamAttempt.findById(attempt._id);
  }

  if (!attempt) throw ApiError.notFound('Attempt not found');
  return serializeIntegrityState(attempt, { alreadySubmitted: true });
}

function serializeIntegrityState(attempt, extras = {}) {
  const logs = (attempt?.integrityLogs ?? []).map((entry) => ({
    type: entry.type,
    warningNumber: entry.warningNumber,
    at: entry.at,
    detail: entry.detail ?? null,
  }));

  return {
    attemptId: String(attempt.id ?? attempt._id),
    warningCount: attempt.integrityWarningCount ?? logs.length,
    warningLimit: INTEGRITY_WARNING_LIMIT,
    shouldSubmit: Boolean(extras.shouldSubmit),
    submitted: Boolean(extras.submitted ?? extras.alreadySubmitted),
    status: attempt.status,
    logs,
  };
}

export async function saveAnswers(attemptId, body, user) {
  const attempt = await loadAttemptForStudent(attemptId, user);
  assertInProgress(attempt);

  const allowed = await loadQuestionIds(attempt);
  const invalid = [...body.answers, ...(body.timing ?? [])].filter(
    (entry) => !allowed.has(entry.questionId),
  );
  if (invalid.length > 0) {
    throw ApiError.badRequest('One or more answers are not on this paper', {
      code: 'UNKNOWN_QUESTION',
      details: { questionIds: invalid.map((entry) => entry.questionId) },
    });
  }

  const savedAt = body.clientSavedAt ?? new Date();
  const entries = body.answers.map((entry) => ({
    questionId: entry.questionId,
    value: entry.value,
    savedAt: entry.savedAt ?? savedAt,
    version: 1,
  }));
  const latestAllowed = Date.now() + 5 * 60_000;
  if (entries.some((entry) => entry.savedAt.getTime() > latestAllowed)) {
    throw ApiError.badRequest('Answer timestamp is too far in the future', {
      code: 'INVALID_SAVED_AT',
    });
  }
  const changed = await writeLiveAnswers(
    attempt.id,
    entries,
    answerTtlSeconds(attempt.serverEndAt),
  );
  if (changed < 0)
    throw ApiError.conflict('This attempt has already been submitted', {
      code: 'ATTEMPT_NOT_IN_PROGRESS',
    });

  const timing = (body.timing ?? []).map((a) => [
    'activeSeconds.' + a.questionId,
    Math.min(a.seconds, Math.ceil((Date.now() - attempt.startAt) / 1000)),
  ]);
  if (timing.length)
    await ExamAttempt.updateOne(
      { _id: attempt._id, status: ATTEMPT_STATUS.IN_PROGRESS },
      { $max: Object.fromEntries(timing) },
    );
  if (changed > 0) {
    await answerFlushQueue()
      .add(
        'flush',
        { attemptId: attempt.id },
        { delay: 5_000, deduplication: { id: attempt.id, ttl: 5_000 }, removeOnComplete: 100 },
      )
      .catch((err) => log.warn({ err, attemptId }, 'Background answer flush could not be queued'));
  }

  return {
    attemptId: attempt.id,
    accepted: body.answers.length,
    savedAt,
    status: attempt.status,
  };
}

export async function submitAttempt(attemptId, _body, user) {
  const attempt = await loadAttemptForStudent(attemptId, user);

  if (attempt.status === ATTEMPT_STATUS.SUBMITTED || attempt.status === ATTEMPT_STATUS.GRADED) {
    if (attempt.status === ATTEMPT_STATUS.SUBMITTED) await enqueueAttemptGrading(attempt);
    return {
      status: attempt.status,
      grading: attempt.status === ATTEMPT_STATUS.GRADED ? 'done' : 'in_progress',
      submittedAt: attempt.submittedAt,
    };
  }

  if (attempt.status !== ATTEMPT_STATUS.IN_PROGRESS) {
    throw ApiError.conflict('This attempt cannot be submitted', {
      code: 'ATTEMPT_NOT_IN_PROGRESS',
    });
  }

  // Late submit is allowed after serverEndAt so auto-submit / reconnect still works.
  const submitted = await markAttemptSubmitted(attempt.id);
  if (!submitted) {
    throw ApiError.conflict('Submit already in progress', { code: 'SUBMIT_BUSY' });
  }
  return {
    status: submitted.status,
    grading: 'in_progress',
    submittedAt: submitted.submittedAt,
  };
}

export async function getStatus(attemptId, user) {
  let attempt = await loadAttemptReadable(attemptId, user);
  attempt = await finalizeExpiredAttempt(attempt);
  const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM;
  const paper = isMock
    ? await MockExam.findById(attempt.mockExamId).select('title excludedStudentIds')
    : await Exam.findById(attempt.examId).select('title resultsPublishedAt excludedStudentIds');
  if (
    attempt.status === ATTEMPT_STATUS.IN_PROGRESS &&
    String(attempt.studentId) === String(user.id) &&
    paper &&
    isExcludedFromPaper(paper, user.id)
  ) {
    throw paperAccessRevoked();
  }
  const result = await Result.findOne({ attemptId: attempt._id });

  const canReadScore =
    attempt.status === ATTEMPT_STATUS.GRADED &&
    (roleHasPermission(user.role, PERMISSIONS.RESULT_READ_ALL) ||
      (result?.isPublished && String(attempt.studentId) === String(user.id)));

  const canReadIntegrity =
    String(attempt.studentId) === String(user.id) ||
    roleHasPermission(user.role, PERMISSIONS.RESULT_READ_ALL);

  return {
    attemptId: attempt.id,
    sourceType: attempt.sourceType ?? ATTEMPT_SOURCE.EXAM,
    examId: attempt.examId ? String(attempt.examId) : null,
    mockExamId: attempt.mockExamId ? String(attempt.mockExamId) : null,
    trialBundleId: attempt.trialBundleId,
    examTitle: paper?.title ?? null,
    status: attempt.status,
    startAt: attempt.startAt,
    serverEndAt: attempt.serverEndAt,
    submittedAt: attempt.submittedAt ?? null,
    gradedAt: attempt.gradedAt ?? null,
    integrityWarningCount: attempt.integrityWarningCount ?? 0,
    integrityWarningLimit: INTEGRITY_WARNING_LIMIT,
    submitReason: integritySubmitReasonForAttempt(attempt),
    ...(canReadIntegrity
      ? {
          integrityLogs: (attempt.integrityLogs ?? []).map((entry) => ({
            type: entry.type,
            warningNumber: entry.warningNumber,
            at: entry.at,
            detail: entry.detail ?? null,
          })),
        }
      : {}),
    ...(canReadScore
      ? {
          score: result?.score ?? attempt.score,
          maxScore: result?.maxScore ?? attempt.maxScore,
          isPublished: Boolean(result?.isPublished),
        }
      : {}),
  };
}

function integritySubmitReasonForAttempt(attempt) {
  const count = attempt?.integrityWarningCount ?? 0;
  if (count >= INTEGRITY_WARNING_LIMIT) {
    return `Auto-submitted after ${INTEGRITY_WARNING_LIMIT} integrity warnings (left fullscreen / switched tab)`;
  }
  if (count > 0) {
    return `${count} integrity warning${count === 1 ? '' : 's'} (fullscreen / tab)`;
  }
  return null;
}

/** Used by the flush worker: Redis → Mongo upserts. */
export async function flushAnswersToMongo(attemptId, { enqueueGrade = false } = {}) {
  const attempt = await ExamAttempt.findById(attemptId);
  if (!attempt || attempt.status === ATTEMPT_STATUS.GRADED) return { flushed: 0 };
  if (enqueueGrade && attempt.status === ATTEMPT_STATUS.SUBMITTED) {
    await sealLiveAnswers(attempt.id, attempt.serverEndAt);
  }

  const sourceId = paperSourceId(attempt);
  const live = await readLiveAnswers(attemptId);
  const stored = await AttemptAnswer.find({ attemptId }).select('questionId savedAt').lean();
  const savedByQuestion = new Map(stored.map((row) => [String(row.questionId), row.savedAt]));
  const entries = Object.entries(live).flatMap(([questionId, payload]) => {
    if (!payload.savedAt) return [];
    const savedAt = new Date(payload.savedAt);
    if (savedByQuestion.get(questionId) >= savedAt) return [];
    return [
      {
        filter: { attemptId: attempt._id, questionId },
        fields: { examId: sourceId, answer: payload.value, savedAt, version: payload.version ?? 1 },
      },
    ];
  });

  const firstWrites = entries.filter(({ filter }) => !savedByQuestion.has(filter.questionId));
  if (firstWrites.length) {
    await AttemptAnswer.bulkWrite(
      firstWrites.map(({ filter, fields }) => ({
        updateOne: {
          filter,
          update: { $setOnInsert: { ...fields, createdAt: new Date(), updatedAt: new Date() } },
          upsert: true,
        },
      })),
      { ordered: false, timestamps: false },
    );
  }
  if (entries.length) {
    await AttemptAnswer.bulkWrite(
      entries.map(({ filter, fields }) => ({
        updateOne: {
          filter: { ...filter, savedAt: { $lt: fields.savedAt } },
          update: { $set: fields },
        },
      })),
      { ordered: false },
    );
  }

  if (enqueueGrade && attempt.status === ATTEMPT_STATUS.SUBMITTED) {
    await gradingQueue().add(
      'grade',
      { attemptId: attempt.id },
      { jobId: `grade-${attempt.id}`, attempts: 3, removeOnComplete: true, removeOnFail: true },
    );
  }

  return { flushed: entries.length };
}

// ---------------------------------------------------------------- helpers

function paperSourceId(attempt) {
  return attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM ? attempt.mockExamId : attempt.examId;
}

function loadQuestionIds(attempt) {
  // Published snapshot versions are immutable. Keep only their question IDs.
  const key = `${organisationId()}:${attempt.sourceType}:${paperSourceId(attempt)}:${attempt.snapshotVersion}`;
  let ids = questionIdsByPaper.get(key);
  if (ids) {
    questionIdsByPaper.delete(key);
  } else {
    ids = loadStudentPaper(attempt)
      .then((paper) => new Set((paper.questions ?? []).map((entry) => String(entry.questionId))))
      .catch((error) => {
        if (questionIdsByPaper.get(key) === ids) questionIdsByPaper.delete(key);
        throw error;
      });
  }
  questionIdsByPaper.set(key, ids);
  if (questionIdsByPaper.size > PAPER_CACHE_LIMIT) {
    questionIdsByPaper.delete(questionIdsByPaper.keys().next().value);
  }
  return ids;
}

async function loadActiveStudent(userId) {
  const student = await User.findById(userId).select(
    'role status batch classes academicProfile individualPlanId',
  );
  if (
    !student ||
    ![ROLES.STUDENT, ROLES.INDIVIDUAL].includes(student.role) ||
    student.status !== USER_STATUS.ACTIVE
  ) {
    throw ApiError.forbidden('Only active students can take exams');
  }
  return student;
}

async function assertAssigned(examId, student) {
  const groups = await studentAssignmentGroups(student);
  const assigned = await ExamAssignment.exists({
    examId,
    $or: [{ studentId: student._id }, ...(groups.length ? [{ batch: { $in: groups } }] : [])],
  });
  if (!assigned) {
    throw ApiError.forbidden('You are not assigned to this exam', { code: 'NOT_ASSIGNED' });
  }
}

async function loadAttemptForStudent(attemptId, user) {
  const attempt = await ExamAttempt.findById(attemptId);
  if (!attempt) throw ApiError.notFound('Attempt not found');
  if (String(attempt.studentId) !== String(user.id)) {
    throw ApiError.forbidden('This attempt belongs to another student');
  }
  if (user.directExamId && String(attempt.examId) !== String(user.directExamId)) {
    throw ApiError.forbidden('This direct session is scoped to a different exam');
  }

  const paperFilter = { excludedStudentIds: attempt.studentId };
  const banned = attempt.mockExamId
    ? await MockExam.exists({ ...paperFilter, _id: attempt.mockExamId })
    : await Exam.exists({ ...paperFilter, _id: attempt.examId });
  if (banned) throw paperAccessRevoked();
  return attempt;
}

function paperAccessRevoked() {
  return ApiError.forbidden('Your access to this paper has been revoked', {
    code: 'PAPER_ACCESS_REVOKED',
  });
}

async function loadAttemptReadable(attemptId, user) {
  const attempt = await ExamAttempt.findById(attemptId);
  if (!attempt) throw ApiError.notFound('Attempt not found');

  const isOwner = String(attempt.studentId) === String(user.id);
  if (user.directExamId && String(attempt.examId) !== String(user.directExamId)) {
    throw ApiError.forbidden('This direct session is scoped to a different exam');
  }
  const canReadAll = roleHasPermission(user.role, PERMISSIONS.RESULT_READ_ALL);
  if (!isOwner && !canReadAll) {
    throw ApiError.forbidden('You cannot view this attempt');
  }
  return attempt;
}

function assertInProgress(attempt) {
  if (attempt.status !== ATTEMPT_STATUS.IN_PROGRESS) {
    throw ApiError.conflict('Answers can only be saved while the attempt is in progress', {
      code: 'ATTEMPT_NOT_IN_PROGRESS',
    });
  }
  if (new Date() > new Date(attempt.serverEndAt)) {
    throw ApiError.conflict('The attempt timer has ended', { code: 'ATTEMPT_TIME_UP' });
  }
}

function isPastServerEnd(attempt) {
  return Date.now() > new Date(attempt.serverEndAt).getTime();
}

/**
 * If an in-progress attempt is past serverEndAt, mark it submitted and enqueue flush/grade.
 * Safe to call from paper/status/lobby reads so abandoned tabs still close out.
 */
async function finalizeExpiredAttempt(attempt) {
  if (!attempt || attempt.status !== ATTEMPT_STATUS.IN_PROGRESS) return attempt;
  if (!isPastServerEnd(attempt)) return attempt;

  const submitted = await markAttemptSubmitted(attempt.id ?? attempt._id);
  if (submitted) return submitted;
  return ExamAttempt.findById(attempt.id ?? attempt._id);
}

export async function markAttemptSubmitted(attemptId) {
  const lockKey = REDIS_KEYS.attemptLock(String(attemptId));
  const { acquired, result } = await withRedisLock(lockKey, async () => {
    const fresh = await ExamAttempt.findById(attemptId);
    if (!fresh) return null;
    if (fresh.status !== ATTEMPT_STATUS.IN_PROGRESS) return fresh;
    return ExamAttempt.findOneAndUpdate(
      { _id: attemptId, status: ATTEMPT_STATUS.IN_PROGRESS },
      { $set: { status: ATTEMPT_STATUS.SUBMITTED, submittedAt: new Date() } },
      { new: true },
    );
  });

  if (!acquired) return null;
  if (result?.status === ATTEMPT_STATUS.SUBMITTED) await enqueueAttemptGrading(result);
  return result;
}

export async function enqueueAttemptGrading(attempt) {
  try {
    await answerFlushQueue().add(
      'flush-submit',
      { attemptId: attempt.id, enqueueGrade: true },
      {
        jobId: `flush-submit-${attempt.id}`,
        attempts: 3,
        priority: 1,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  } catch (err) {
    log.warn({ err, attemptId: attempt.id }, 'Submission saved; grading will be retried');
  }
}

async function loadStudentPaper(attempt) {
  const isMock = attempt.sourceType === ATTEMPT_SOURCE.MOCK_EXAM;

  if (isMock) {
    const mockExamId = String(attempt.mockExamId);
    const cached = await readMockSnapshotPaper(mockExamId, attempt.snapshotVersion);
    if (cached) return cached;

    const snapshot = await MockExamSnapshot.findOne({
      mockExamId: attempt.mockExamId,
      version: attempt.snapshotVersion,
    }).lean();
    if (!snapshot) throw ApiError.notFound('Mock exam snapshot not found');

    const mockExam = await MockExam.findById(attempt.mockExamId).select('title description').lean();
    return {
      mockExamId,
      version: snapshot.version,
      title: mockExam?.title ?? 'Mock exam',
      instructions: mockExam?.description ?? '',
      durationMinutes: snapshot.durationMinutes,
      settings: snapshot.settings,
      markingScheme: snapshot.markingScheme,
      totalMarks: snapshot.totalMarks,
      sections: snapshot.sections,
      questions: snapshot.paper,
    };
  }

  const examId = String(attempt.examId);
  const cached = await readSnapshotPaper(examId, attempt.snapshotVersion);
  if (cached) return cached;

  const snapshot = await ExamSnapshot.findOne({
    examId: attempt.examId,
    version: attempt.snapshotVersion,
  }).lean();
  if (!snapshot) throw ApiError.notFound('Exam snapshot not found');

  const exam = await Exam.findById(attempt.examId).select('title description').lean();
  return {
    examId,
    version: snapshot.version,
    title: exam?.title ?? 'Exam',
    instructions: exam?.description ?? '',
    durationMinutes: snapshot.durationMinutes,
    scheduleStart: snapshot.scheduleStart,
    scheduleEnd: snapshot.scheduleEnd,
    settings: snapshot.settings,
    markingScheme: snapshot.markingScheme,
    totalMarks: snapshot.totalMarks,
    sections: snapshot.sections,
    questions: snapshot.paper,
  };
}

function serializeLobbyItem(paper, attempt, sourceType, extras = {}) {
  const isMock = sourceType === ATTEMPT_SOURCE.MOCK_EXAM;
  const attemptCount = extras.attemptCount ?? (attempt ? 1 : 0);
  const canRetake =
    isMock &&
    (!attempt ||
      attempt.status === ATTEMPT_STATUS.SUBMITTED ||
      attempt.status === ATTEMPT_STATUS.GRADED);

  return {
    id: String(paper._id),
    kind: sourceType,
    cameraEnabled: paper.settings?.cameraEnabled === true,
    title: paper.title,
    thumbnailUrl: paper.thumbnailUrl ?? null,
    description: paper.description ?? '',
    ...(!isMock && { scheduleStart: paper.scheduleStart, scheduleEnd: paper.scheduleEnd }),
    durationMinutes: paper.durationMinutes,
    totalMarks: paper.totalMarks,
    resultsPublishedAt: paper.resultsPublishedAt ?? null,
    listedOnLanding: paper.listedOnLanding ?? false,
    attemptCount,
    canRetake,
    attempt: attempt
      ? {
          attemptId: String(attempt._id),
          status: attempt.status,
          startAt: attempt.startAt,
          serverEndAt: attempt.serverEndAt,
          submittedAt: attempt.submittedAt ?? null,
          gradedAt: attempt.gradedAt ?? null,
          score: attempt.score ?? null,
          maxScore: attempt.maxScore ?? null,
        }
      : null,
  };
}

function serializeAttempt(attempt, paper, sourceType) {
  return {
    id: attempt.id,
    sourceType,
    examId: attempt.examId ? String(attempt.examId) : null,
    mockExamId: attempt.mockExamId ? String(attempt.mockExamId) : null,
    status: attempt.status,
    snapshotVersion: attempt.snapshotVersion,
    startAt: attempt.startAt,
    serverEndAt: attempt.serverEndAt,
    durationMinutes: paper.durationMinutes,
    totalMarks: paper.totalMarks,
    title: paper.title,
  };
}

export { readMockSnapshotAnswerKey };
