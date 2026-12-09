import { organisationId } from '#modules/organisations/context.js';
/**
 * Shared domain vocabulary. Mirrors planning-and-docs/02 and /05.
 */

export const ROLES = Object.freeze({
  ADMIN: 'admin',
  TEACHER: 'teacher',
  MODERATOR: 'moderator',
  STUDENT: 'student',
  INDIVIDUAL: 'individual',
});

export const ROLE_VALUES = Object.freeze(Object.values(ROLES));

export const QUESTION_TYPES = Object.freeze({
  TRUE_FALSE: 'true_false',
  MCQ_SINGLE: 'mcq_single',
  MCQ_MULTI: 'mcq_multi',
  FILL_BLANK: 'fill_blank',
});

export const QUESTION_TYPE_VALUES = Object.freeze(Object.values(QUESTION_TYPES));

export const EXAM_STATUS = Object.freeze({
  DRAFT: 'draft',
  PUBLISHED: 'published',
  ARCHIVED: 'archived',
});

export const ATTEMPT_STATUS = Object.freeze({
  IN_PROGRESS: 'in_progress',
  SUBMITTED: 'submitted',
  GRADED: 'graded',
});

/** Client lockdown: leave-fullscreen strikes before forced submit. */
export const INTEGRITY_WARNING_LIMIT = 3;

export const INTEGRITY_WARNING_TYPES = Object.freeze({
  FULLSCREEN_EXIT: 'fullscreen_exit',
  TAB_SWITCH: 'tab_switch',
});

/** Whether an attempt belongs to a scheduled exam or a mock exam. */
export const ATTEMPT_SOURCE = Object.freeze({
  EXAM: 'exam',
  MOCK_EXAM: 'mock_exam',
});

/** Student applications to sit a scheduled exam that accepts sign-ups. */
export const APPLICATION_STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});

/**
 * How a paper's marks are decided. Exactly one applies to a paper:
 *  section  -> every question in a section earns that section's marks / negative marks
 *  question -> each question in the paper carries its own marks / negative marks
 */
export const MARKING_SCHEMES = Object.freeze({
  PAPER: 'paper',
  SECTION: 'section',
  QUESTION: 'question',
});

export const SETTING_KEYS = Object.freeze({
  QUESTION_TYPES: 'question_types',
});

export const QUEUES = Object.freeze({
  ANSWER_FLUSH: 'answer-flush',
  GRADING: 'grading',
  RESULT_PUBLISH: 'result-publish',
});

export const REDIS_KEYS = Object.freeze({
  refreshSession: (userId, sessionId) =>
    `org:${organisationId()}:auth:refresh:${userId}:${sessionId}`,
  // The ids of one user's live sessions, so they can be listed and revoked without scanning Redis.
  userSessions: (userId) => `org:${organisationId()}:auth:sessions:${userId}`,
  examSnapshot: (examId, version) => `org:${organisationId()}:exam:snapshot:${examId}:v${version}`,
  // Kept under a separate key so the paper can be served without the key ever being read.
  examAnswerKey: (examId, version) =>
    `org:${organisationId()}:exam:answer-key:${examId}:v${version}`,
  mockExamSnapshot: (mockExamId, version) =>
    `org:${organisationId()}:mock-exam:snapshot:${mockExamId}:v${version}`,
  mockExamAnswerKey: (mockExamId, version) =>
    `org:${organisationId()}:mock-exam:answer-key:${mockExamId}:v${version}`,
  attemptAnswers: (attemptId) => `org:${organisationId()}:attempt:answers:${attemptId}`,
  attemptLock: (attemptId) => `org:${organisationId()}:attempt:lock:${attemptId}`,
  startLock: (examId, userId) => `org:${organisationId()}:attempt:start:${examId}:${userId}`,
});
