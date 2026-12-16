import { ROLES } from '#config/constants.js';

/**
 * Capability catalogue. Routes declare the permission they need; roles are
 * mapped to permissions here, so the permission matrix in
 * planning-and-docs/02-roles-and-permissions.md has exactly one implementation.
 */
export const PERMISSIONS = Object.freeze({
  USER_MANAGE: 'user:manage',

  SUBJECT_READ: 'subject:read',
  SUBJECT_MANAGE: 'subject:manage',

  // Classes: school classes and competitive-exam levels, managed like subjects.
  CLASS_READ: 'class:read',
  CLASS_MANAGE: 'class:manage',

  // Boards: examination boards (CBSE, ISC, ...) that subjects follow.
  BOARD_READ: 'board:read',
  BOARD_MANAGE: 'board:manage',

  // Topics: curriculum topics within a subject; questions may carry several.
  TOPIC_READ: 'topic:read',
  TOPIC_MANAGE: 'topic:manage',

  // Restore deleted records or remove them for good.
  RECYCLE_BIN_MANAGE: 'recycle_bin:manage',

  // Teachers author questions only for subjects assigned to them; the scope
  // check lives in the service layer (assertSubjectScope).
  QUESTION_READ: 'question:read',
  QUESTION_READ_ALL: 'question:read_all',
  QUESTION_WRITE: 'question:write',

  EXAM_MANAGE: 'exam:manage',
  EXAM_PUBLISH: 'exam:publish',
  EXAM_ASSIGN: 'exam:assign',

  // Mock exams: separate collection/CRUD from scheduled exams; share the question bank.
  MOCK_EXAM_MANAGE: 'mock_exam:manage',
  MOCK_EXAM_PUBLISH: 'mock_exam:publish',
  MOCK_EXAM_PUBLISH_OWN: 'mock_exam:publish_own',
  MOCK_EXAM_RESULTS_OWN: 'mock_exam:results_own',
  // Feature mock exams on the public landing page (admin).
  MOCK_EXAM_LANDING: 'mock_exam:landing',

  ATTEMPT_TAKE: 'attempt:take',

  RESULT_READ_OWN: 'result:read_own',
  RESULT_READ_ALL: 'result:read_all',
  RESULT_PUBLISH: 'result:publish',

  // Platform configuration, e.g. which question types can be authored.
  SETTINGS_MANAGE: 'settings:manage',
  // Cross-teacher metrics on the admin dashboard.
  REPORT_VIEW: 'report:view',
});

const P = PERMISSIONS;

/**
 * One row per role. Note: the matrix in docs/02 lists "create/schedule exam =
 * Yes" for students, which contradicts every other rule in that document and
 * is treated as a typo here. Students get attempt + own-result capabilities only.
 */
export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.ADMIN]: Object.freeze([
    P.USER_MANAGE,
    P.SUBJECT_READ,
    P.SUBJECT_MANAGE,
    P.CLASS_READ,
    P.CLASS_MANAGE,
    P.BOARD_READ,
    P.BOARD_MANAGE,
    P.TOPIC_READ,
    P.TOPIC_MANAGE,
    P.RECYCLE_BIN_MANAGE,
    P.QUESTION_READ,
    P.QUESTION_READ_ALL,
    P.QUESTION_WRITE,
    P.EXAM_MANAGE,
    P.EXAM_PUBLISH,
    P.EXAM_ASSIGN,
    P.MOCK_EXAM_MANAGE,
    P.MOCK_EXAM_PUBLISH,
    P.MOCK_EXAM_LANDING,
    P.RESULT_READ_ALL,
    P.RESULT_PUBLISH,
    P.SETTINGS_MANAGE,
    P.REPORT_VIEW,
  ]),

  [ROLES.TEACHER]: Object.freeze([
    P.SUBJECT_READ,
    P.CLASS_READ,
    P.BOARD_READ,
    P.TOPIC_READ,
    P.TOPIC_MANAGE,
    P.QUESTION_READ,
    P.QUESTION_WRITE,
    P.MOCK_EXAM_MANAGE,
    P.MOCK_EXAM_PUBLISH_OWN,
    P.MOCK_EXAM_RESULTS_OWN,
  ]),

  [ROLES.MODERATOR]: Object.freeze([
    P.SUBJECT_READ,
    P.CLASS_READ,
    P.BOARD_READ,
    P.TOPIC_READ,
    P.QUESTION_READ,
    P.QUESTION_READ_ALL,
    P.EXAM_MANAGE,
    P.EXAM_PUBLISH,
    P.EXAM_ASSIGN,
    P.MOCK_EXAM_MANAGE,
    P.MOCK_EXAM_PUBLISH,
    P.RESULT_READ_ALL,
    P.RESULT_PUBLISH,
  ]),

  [ROLES.STUDENT]: Object.freeze([P.ATTEMPT_TAKE, P.RESULT_READ_OWN]),
  [ROLES.INDIVIDUAL]: Object.freeze([P.ATTEMPT_TAKE, P.RESULT_READ_OWN]),
});

const PERMISSION_SETS = new Map(
  Object.entries(ROLE_PERMISSIONS).map(([role, permissions]) => [role, new Set(permissions)]),
);

export function permissionsForRole(role) {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function roleHasPermission(role, permission) {
  return PERMISSION_SETS.get(role)?.has(permission) ?? false;
}

export function roleHasAnyPermission(role, permissions) {
  return permissions.some((permission) => roleHasPermission(role, permission));
}
