import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';
import { transaction } from '#utils/transaction.js';
import { isSeat, recordUsage } from '#modules/organisations/billing.js';
import { ROLES } from '#config/constants.js';
import { listSessions, revokeAllSessions } from '#modules/auth/refresh-session.store.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { assertBatchAudience, reserveCustomBatches } from '#modules/batches/batch-catalog.js';
import { assertClassesUsable } from '#modules/classes/class.service.js';
import { assertBoardsUsable } from '#modules/boards/board.service.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { legacyClassesByBatch } from '#modules/classes/student-placement.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Question } from '#modules/questions/question.model.js';
import { Result } from '#modules/reports/result.model.js';
import { Setting } from '#modules/settings/setting.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { TEACHER_FIELDS, TEACHER_SELECTION, User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';
import { hashPassword } from '#utils/password.js';
import { anyFieldContains } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';
import { randomBytes } from 'node:crypto';

export async function listUsers(query) {
  const {
    page,
    limit,
    sort,
    role,
    status,
    batch,
    excludeBatch,
    unassignedBatch,
    subjectId,
    classId,
    search,
  } = query;

  const filter = dateMatch(query, DATE_FIELDS.accounts);
  if (role) filter.role = role;
  if (status) filter.status = status;
  const batchFilter = {};
  if (batch) batchFilter.$eq = batch;
  if (excludeBatch) batchFilter.$ne = excludeBatch;
  if (unassignedBatch) {
    const classCodes = await SchoolClass.distinct('code').setOptions({ includeDeleted: true });
    batchFilter.$in = [null, '', ...classCodes];
  }
  if (Object.keys(batchFilter).length) filter.batch = batchFilter;
  if (subjectId) filter.subjects = subjectId;
  if (classId) {
    const legacyClass =
      role === ROLES.STUDENT && (await SchoolClass.findById(classId).select('code').lean());
    if (legacyClass) filter.$and = [{ $or: [{ classes: classId }, { batch: legacyClass.code }] }];
    else filter.classes = classId;
  }
  if (search) filter.$or = anyFieldContains(['fullName', 'email'], search);

  const { skip } = toMongoPagination({ page, limit });

  const [items, total] = await Promise.all([
    User.find(filter)
      .sort(sort ?? '-createdAt')
      .skip(skip)
      .limit(limit)
      .populate('subjects', 'code name')
      .populate('classes', 'code name'),
    User.countDocuments(filter),
  ]);

  return { items: await serializeUsers(items), total };
}

export async function getUser(id) {
  const user = await User.findById(id)
    .select(TEACHER_SELECTION)
    .populate('subjects', 'code name')
    .populate('classes', 'code name');
  if (!user) throw ApiError.notFound('User not found');
  const [account] = await serializeUsers([user]);
  return account;
}

async function serializeUsers(users) {
  const rows = users.map((user) => user.toJSON());
  const legacyClasses = await legacyClassesByBatch(
    rows.filter(({ role }) => role === ROLES.STUDENT).map(({ batch }) => batch),
  );
  for (const student of rows) {
    const item = student.role === ROLES.STUDENT && legacyClasses.get(student.batch);
    if (!item) continue;
    delete student.batch;
    if (!item.deletedAt && !student.classes.some(({ id }) => id === String(item._id))) {
      student.classes.push({ id: String(item._id), code: item.code, name: item.name });
    }
  }
  return rows;
}

function assertTeacherFields(role, payload) {
  if (role !== ROLES.TEACHER && TEACHER_FIELDS.some((field) => field in payload)) {
    throw ApiError.badRequest('Teacher details can only be set on teacher accounts');
  }
}

export async function createUser(payload) {
  assertTeacherFields(payload.role, payload);
  if (payload.role === ROLES.STUDENT && !payload.email && !(payload.registrationNumber && payload.dateOfBirth)) {
    throw ApiError.badRequest('Email is optional only with registration number and date of birth');
  }
  // An account in the recycle bin still owns its email, so check those too.
  if (payload.email && await User.exists({ email: payload.email }).setOptions({ includeDeleted: true })) {
    throw ApiError.conflict(
      'An account with this email already exists (it may be in the recycle bin)',
      { code: 'EMAIL_TAKEN' },
    );
  }
  const registrationNumber = normalizeRegistrationNumber(payload.registrationNumber);
  if (registrationNumber && await User.exists({ registrationNumber }).setOptions({ includeDeleted: true })) {
    throw ApiError.conflict('Registration number already exists in this organisation', { code: 'REGISTRATION_NUMBER_TAKEN' });
  }
  await assertSubjectsExist(payload.role, payload.subjects ?? []);
  const supportsClasses = [ROLES.TEACHER, ROLES.STUDENT].includes(payload.role);
  const classes = supportsClasses ? await assertClassesUsable(payload.classes, 'classes') : [];

  const passwordHash = await hashPassword(payload.password ?? randomTemporarySecret());
  return transaction(async () => {
    const boardId = payload.role === ROLES.STUDENT ? payload.boardId : undefined;
    if (boardId) await assertBoardsUsable([boardId], 'boardId');
    let batch = payload.role === ROLES.STUDENT ? payload.batch || undefined : undefined;
    const legacy = (await legacyClassesByBatch([batch])).get(batch);
    if (legacy) {
      if (!classes.includes(String(legacy._id))) classes.push(String(legacy._id));
      batch = undefined;
    }
    await reserveCustomBatches([batch]);
    await assertBatchAudience(batch, [classes]);
    const user = await User.create({
      fullName: payload.fullName,
      email: payload.email,
      ...Object.fromEntries(TEACHER_FIELDS.map((field) => [field, payload[field]])),
      registrationNumber,
      ...(payload.dateOfBirth && {
        dateOfBirthHash: await hashPassword(payload.dateOfBirth),
        hasDateOfBirth: true,
      }),
      role: payload.role,
      passwordHash,
      subjects: payload.role === ROLES.TEACHER ? (payload.subjects ?? []) : [],
      classes,
      batch,
      ...(boardId && { academicProfile: { boardId } }),
    });

    if (isSeat(user)) await recordUsage(1);
    return user.toJSON();
  });
}

function normalizeRegistrationNumber(value) {
  const normalized = value?.trim().toUpperCase();
  return normalized || undefined;
}

function randomTemporarySecret() {
  return randomBytes(32).toString('base64url');
}

export async function bulkCreateStudents({ classId, batch, students }) {
  const [validatedClassId] = await assertClassesUsable([classId], 'classId');
  const normalizedBatch = batch?.trim() || undefined;
  await reserveCustomBatches([normalizedBatch]);
  await assertBatchAudience(normalizedBatch, [[validatedClassId]]);

  const results = [];
  for (const [index, row] of students.entries()) {
    const email = row.email?.trim().toLowerCase();
    const registrationNumber = normalizeRegistrationNumber(row.registrationNumber);
    if (email && await User.exists({ email }).setOptions({ includeDeleted: true })) {
      results.push({ row: index + 1, email, status: 'error', message: 'Email already exists' });
      continue;
    }
    if (registrationNumber && await User.exists({ registrationNumber }).setOptions({ includeDeleted: true })) {
      results.push({ row: index + 1, email, registrationNumber, status: 'error', message: 'Registration number already exists' });
      continue;
    }
    try {
      const temporaryPassword = email ? randomTemporarySecret() + 'A1a' : randomTemporarySecret();
      const passwordHash = await hashPassword(temporaryPassword);
      const user = await User.create({
        fullName: row.fullName.trim(),
        ...(email && { email }),
        ...(registrationNumber && { registrationNumber }),
        ...(row.dateOfBirth && {
          dateOfBirthHash: await hashPassword(row.dateOfBirth),
          hasDateOfBirth: true,
        }),
        role: ROLES.STUDENT,
        passwordHash,
        classes: [validatedClassId],
        batch: normalizedBatch,
      });
      if (isSeat(user)) await recordUsage(1);
      results.push({ row: index + 1, email, registrationNumber, id: String(user._id), status: 'created', ...(email && { temporaryPassword }) });
    } catch (error) {
      if (error.code === 11000) {
        results.push({ row: index + 1, email, registrationNumber, status: 'error', message: 'Email or registration number already exists' });
      } else {
        results.push({ row: index + 1, email, registrationNumber, status: 'error', message: error.message });
      }
    }
  }
  return { results, created: results.filter((item) => item.status === 'created').length };
}

export async function updateUser(id, payload, actor) {
  const result = await transaction(async () => {
    const user = await User.findById(id).select(TEACHER_SELECTION);
    if (!user) throw ApiError.notFound('User not found');

    const wasSeat = isSeat(user);
    const previousRole = user.role;
    const nextRole = payload.role ?? previousRole;
    assertTeacherFields(nextRole, payload);
    if (nextRole !== ROLES.STUDENT && (!user.email || (previousRole === ROLES.STUDENT && !payload.password))) {
      throw ApiError.badRequest('Email and password are required for staff accounts');
    }
    assertNotSelfLockout(id, payload, actor);
    await assertSubjectsExist(nextRole, payload.subjects ?? []);
    if (nextRole === ROLES.TEACHER && payload.classes) {
      await assertClassesUsable(payload.classes, 'classes');
    }

    const { password, dateOfBirth, registrationNumber, email, batch: requestedBatch, classes: requestedClasses, ...rest } = payload;
    let effectiveRegistrationNumber = user.registrationNumber;
    if (email !== undefined && email !== user.email) {
      if (await User.exists({ email }).setOptions({ includeDeleted: true })) {
        throw ApiError.conflict('An account with this email already exists', { code: 'EMAIL_TAKEN' });
      }
      user.email = email || undefined;
    }
    if (registrationNumber !== undefined) {
      const normalized = normalizeRegistrationNumber(registrationNumber ?? '');
      if (normalized && normalized !== user.registrationNumber && await User.exists({ registrationNumber: normalized }).setOptions({ includeDeleted: true })) {
        throw ApiError.conflict('Registration number already exists in this organisation', { code: 'REGISTRATION_NUMBER_TAKEN' });
      }
      user.registrationNumber = normalized;
      effectiveRegistrationNumber = normalized;
      if (!normalized && user.hasDateOfBirth && dateOfBirth === undefined) {
        throw ApiError.badRequest('Clear the date of birth before removing the registration number');
      }
    }
    if (dateOfBirth !== undefined) {
      if (dateOfBirth && !effectiveRegistrationNumber) {
        throw ApiError.badRequest('Registration number is required with date of birth');
      }
      user.dateOfBirthHash = dateOfBirth ? await hashPassword(dateOfBirth) : undefined;
      user.hasDateOfBirth = Boolean(dateOfBirth);
    }
    if (
      nextRole === ROLES.STUDENT &&
      (requestedBatch !== undefined || requestedClasses || previousRole !== nextRole)
    ) {
      const currentBatch = previousRole === ROLES.STUDENT ? user.batch : undefined;
      const legacy = await legacyClassesByBatch([currentBatch, requestedBatch]);
      const currentClasses = new Set(
        previousRole === ROLES.STUDENT ? user.classes.map(String) : [],
      );
      const formerClass = legacy.get(currentBatch);
      if (formerClass) currentClasses.add(String(formerClass._id));
      const classes = new Set(requestedClasses?.map((id) => id.toLowerCase()) ?? currentClasses);
      await assertClassesUsable(
        [...classes].filter((id) => !currentClasses.has(id)),
        'classes',
      );
      const requestedClass = legacy.get(requestedBatch);
      if (requestedClass) classes.add(String(requestedClass._id));
      const batch = requestedBatch ?? currentBatch;
      user.batch = batch && !legacy.has(batch) ? batch : undefined;
      user.classes = [...classes];
      await reserveCustomBatches([currentBatch, user.batch]);
      await assertBatchAudience(user.batch, [user.classes]);
    }
    if (nextRole === ROLES.TEACHER && (requestedClasses || previousRole !== nextRole)) {
      user.classes = requestedClasses ?? [];
    }
    if (previousRole === ROLES.STUDENT && nextRole !== previousRole)
      await reserveCustomBatches([user.batch]);
    Object.assign(user, rest);
    for (const field of TEACHER_FIELDS) {
      if (nextRole !== ROLES.TEACHER || payload[field] === null) user[field] = undefined;
    }
    if (password) user.passwordHash = await hashPassword(password);

    // Role changes must not leave stale scope behind.
    if (nextRole !== ROLES.TEACHER) {
      user.subjects = [];
    }
    if (![ROLES.TEACHER, ROLES.STUDENT].includes(nextRole)) user.classes = [];
    if (nextRole !== ROLES.STUDENT) {
      user.batch = undefined;
      user.registrationNumber = undefined;
      user.dateOfBirthHash = undefined;
      user.hasDateOfBirth = false;
    }
    if (password) user.passwordHash = await hashPassword(password);

    await user.save();

    const delta = Number(isSeat(user)) - Number(wasSeat);
    if (delta) await recordUsage(delta);
    return user.toJSON();
  });

  // Credential, role, scope or status changes must not survive in live sessions.
  if (
    payload.password ||
    payload.role ||
    payload.subjects ||
    payload.status === USER_STATUS.DISABLED
  ) {
    await revokeAllSessions(id);
  }

  return result;
}

/**
 * Moves an account to the recycle bin and signs it out. The account can no longer log in
 * or appear in lists, but everything it created stays linked to it, so restoring it brings
 * it all back. To block login without removing the account, disable it instead
 * (PATCH `status: "disabled"`).
 */
export async function deleteUser(id, actor, requiredRole) {
  if (String(id) === String(actor.id)) {
    throw ApiError.badRequest('You cannot delete your own account', { code: 'SELF_LOCKOUT' });
  }

  await transaction(async () => {
    const user = await User.findOne({ _id: id, ...(requiredRole && { role: requiredRole }) });
    if (!user) throw ApiError.notFound('User not found');
    if (isSeat(user)) await recordUsage(-1);
    await moveToBin(User, user._id, actor);
  });
  await revokeAllSessions(id);
}

/**
 * Removes an account for good. Only the recycle bin calls this.
 *
 * Staff (teachers, moderators, admins) leave work behind. Their questions, exams and
 * assignments move to the admin doing this, so nothing is left pointing at an account that
 * no longer exists. A student who has attempted an exam cannot be removed, so results stay
 * attached to a real person.
 */
export async function purgeUser(user, actor) {
  if (user.role === ROLES.STUDENT) {
    const [attempts, results] = await Promise.all([
      ExamAttempt.exists({ studentId: user._id }),
      Result.exists({ studentId: user._id }),
    ]);
    if (attempts || results) {
      throw ApiError.conflict(
        'This student has exam attempts or results, so the account cannot be deleted for good.',
        { code: 'STUDENT_HAS_ATTEMPTS' },
      );
    }
    await ExamAssignment.deleteMany({ studentId: user._id });
  } else {
    await transferWork(user._id, actor.id);
  }

  await revokeAllSessions(user.id);
  await user.deleteOne();
}
/** Hands everything an account created over to another account. */
async function transferWork(fromId, toId) {
  // timestamps: false keeps "updatedAt" as it was, so questions and exams do not jump in lists.
  const keepTimes = { timestamps: false };

  await Promise.all([
    Question.updateMany({ createdBy: fromId }, { $set: { createdBy: toId } }, keepTimes),
    Question.updateMany({ updatedBy: fromId }, { $set: { updatedBy: toId } }, keepTimes),
    Exam.updateMany({ createdBy: fromId }, { $set: { createdBy: toId } }, keepTimes),
    Exam.updateMany({ updatedBy: fromId }, { $set: { updatedBy: toId } }, keepTimes),
    ExamSnapshot.updateMany({ publishedBy: fromId }, { $set: { publishedBy: toId } }, keepTimes),
    ExamAssignment.updateMany({ assignedBy: fromId }, { $set: { assignedBy: toId } }, keepTimes),
    MockExam.updateMany({ createdBy: fromId }, { $set: { createdBy: toId } }, keepTimes),
    MockExam.updateMany({ updatedBy: fromId }, { $set: { updatedBy: toId } }, keepTimes),
    MockExamSnapshot.updateMany(
      { publishedBy: fromId },
      { $set: { publishedBy: toId } },
      keepTimes,
    ),
    Setting.updateMany({ updatedBy: fromId }, { $set: { updatedBy: toId } }, keepTimes),
  ]);
}

/** Force-logout used during exam-day incidents (docs/02). */
export async function revokeUserSessions(id) {
  if (!(await User.exists({ _id: id }))) throw ApiError.notFound('User not found');
  return { revoked: await revokeAllSessions(id) };
}

export async function getUserSessions(id) {
  if (!(await User.exists({ _id: id }))) throw ApiError.notFound('User not found');
  return listSessions(id);
}

function assertNotSelfLockout(id, payload, actor) {
  if (String(id) !== String(actor.id)) return;

  if (payload.status === USER_STATUS.DISABLED) {
    throw ApiError.badRequest('You cannot disable your own account', { code: 'SELF_LOCKOUT' });
  }
  if (payload.role && payload.role !== ROLES.ADMIN) {
    throw ApiError.badRequest('You cannot remove your own admin role', { code: 'SELF_LOCKOUT' });
  }
}

async function assertSubjectsExist(role, subjects) {
  if (role !== ROLES.TEACHER || subjects.length === 0) return;

  const unique = [...new Set(subjects.map(String))];
  const found = await Subject.countDocuments({ _id: { $in: unique }, isActive: true });

  if (found !== unique.length) {
    throw ApiError.badRequest('One or more subjects do not exist or are archived', {
      code: 'UNKNOWN_SUBJECT',
    });
  }
}
