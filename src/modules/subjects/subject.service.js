import { ROLES } from '#config/constants.js';
import { revokeAllSessions } from '#modules/auth/refresh-session.store.js';
import { Exam } from '#modules/exams/exam.model.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

const log = createLogger('subjects');

export async function listSubjects({ page, limit, sort, isActive, search }) {
  const filter = {};
  if (isActive !== undefined) filter.isActive = isActive;
  if (search) filter.$or = anyFieldContains(['code', 'name'], search);

  const { skip } = toMongoPagination({ page, limit });

  const [items, total] = await Promise.all([
    Subject.find(filter)
      .sort(sort ?? 'code')
      .skip(skip)
      .limit(limit),
    Subject.countDocuments(filter),
  ]);

  return { items: items.map((item) => item.toJSON()), total };
}

export async function getSubject(id) {
  const subject = await Subject.findById(id);
  if (!subject) throw ApiError.notFound('Subject not found');
  return subject.toJSON();
}

export async function createSubject(payload) {
  const subject = await Subject.create(payload);
  return subject.toJSON();
}

export async function updateSubject(id, payload) {
  const subject = await Subject.findByIdAndUpdate(
    id,
    { $set: payload },
    { new: true, runValidators: true },
  );
  if (!subject) throw ApiError.notFound('Subject not found');
  return subject.toJSON();
}

/**
 * Moves a subject to the recycle bin. Questions and exams belong to a subject, so any that
 * still exist block it: move them to the bin (or archive the subject) first. Teachers stay
 * assigned, so restoring the subject puts them straight back.
 */
export async function deleteSubject(id, actor) {
  const subject = await Subject.findById(id);
  if (!subject) throw ApiError.notFound('Subject not found');

  const [questions, exams] = await Promise.all([
    questionBankForScope().countDocuments({ subjectId: subject._id }),
    Exam.countDocuments({ subjectIds: subject._id }),
  ]);
  if (questions > 0 || exams > 0) throw subjectInUse(questions, exams);

  await moveToBin(Subject, subject._id, actor);
  log.info({ subjectId: id }, 'Subject moved to the recycle bin');
}

/**
 * Removes a subject for good. Only the recycle bin calls this. Anything that still points
 * at the subject, including questions and exams sitting in the bin, blocks it. Teachers are
 * unassigned and signed out, as when an admin removes them from a subject.
 */
export async function purgeSubject(subject) {
  const includeDeleted = { includeDeleted: true };
  const [questions, exams] = await Promise.all([
    questionBankForScope().countDocuments({ subjectId: subject._id }).setOptions(includeDeleted),
    Exam.countDocuments({ subjectIds: subject._id }).setOptions(includeDeleted),
  ]);
  if (questions > 0 || exams > 0) throw subjectInUse(questions, exams);

  const teachers = await User.find({ subjects: subject._id }).select('_id');
  await User.updateMany({ subjects: subject._id }, { $pull: { subjects: subject._id } });
  await Promise.all(teachers.map((teacher) => revokeAllSessions(teacher.id)));

  await subject.deleteOne();
  log.info({ subjectId: subject.id, unassigned: teachers.length }, 'Subject deleted for good');
}

function subjectInUse(questions, exams) {
  const parts = [];
  if (questions > 0) parts.push(questions === 1 ? '1 question' : `${questions} questions`);
  if (exams > 0) parts.push(exams === 1 ? '1 exam' : `${exams} exams`);

  return ApiError.conflict(
    `This subject still has ${parts.join(' and ')}. Delete or move them first, or archive the subject instead.`,
    { code: 'SUBJECT_IN_USE', details: { questions, exams } },
  );
}
export async function listSubjectTeachers(id) {
  if (!(await Subject.exists({ _id: id }))) throw ApiError.notFound('Subject not found');

  const teachers = await User.find({ role: ROLES.TEACHER, subjects: id })
    .sort('fullName')
    .select('fullName email status lastLoginAt subjects');

  return teachers.map((teacher) => teacher.toJSON());
}

/**
 * Replaces the set of teachers assigned to a subject.
 *
 * Teachers gain the subject on their next token refresh, since access tokens
 * carry `subjects[]`. Teachers who lose it have their sessions revoked, so a
 * removal takes effect at once instead of up to one access-token lifetime later.
 */
export async function setSubjectTeachers(id, { teacherIds }) {
  const subject = await Subject.findById(id);
  if (!subject) throw ApiError.notFound('Subject not found');

  const wanted = [...new Set(teacherIds.map(String))];

  if (wanted.length > 0 && !subject.isActive) {
    throw ApiError.badRequest('Restore the subject before assigning teachers', {
      code: 'SUBJECT_ARCHIVED',
    });
  }

  const found = await User.find({ _id: { $in: wanted } }).select('role');
  const nonTeachers = found.filter((user) => user.role !== ROLES.TEACHER).map((user) => user.id);
  const missing = wanted.filter((teacherId) => !found.some((user) => user.id === teacherId));

  if (missing.length > 0 || nonTeachers.length > 0) {
    throw ApiError.badRequest('Only existing teacher accounts can be assigned', {
      code: 'INVALID_TEACHERS',
      details: { missing, nonTeachers },
    });
  }

  const current = await User.find({ role: ROLES.TEACHER, subjects: id }).select('_id');
  const currentIds = current.map((user) => user.id);
  const removed = currentIds.filter((teacherId) => !wanted.includes(teacherId));
  const added = wanted.filter((teacherId) => !currentIds.includes(teacherId));

  await Promise.all([
    added.length > 0 &&
      User.updateMany({ _id: { $in: added } }, { $addToSet: { subjects: subject._id } }),
    removed.length > 0 &&
      User.updateMany({ _id: { $in: removed } }, { $pull: { subjects: subject._id } }),
  ]);

  await Promise.all(removed.map((teacherId) => revokeAllSessions(teacherId)));

  log.info(
    { subjectId: id, added: added.length, removed: removed.length },
    'Subject teachers updated',
  );

  return { added: added.length, removed: removed.length, teachers: await listSubjectTeachers(id) };
}
