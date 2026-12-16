import { ROLES } from '#config/constants.js';
import { revokeAllSessions } from '#modules/auth/refresh-session.store.js';
import { savePaperThumbnail } from '#modules/media/s3-storage.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { organisationId } from '#modules/organisations/context.js';
import { inPlatformScope, withPlatformScope } from '#modules/organisations/platform-scope.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains, escapeRegex } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';
import { transaction } from '#utils/transaction.js';

const log = createLogger('subjects');

export async function listSubjects({ page, limit, sort, isActive, search }, filter = {}) {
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
  return { ...subject.toJSON(), shared: !subject.organisationId.equals(organisationId()) };
}

export async function createSubject(payload, thumbnail) {
  async function insert(extra = {}) {
    const subject = new Subject({ ...payload, nameKey: subjectNameKey(payload.name), ...extra });
    if (thumbnail) subject.thumbnailUrl = await savePaperThumbnail(thumbnail, subject.id);
    return (await subject.save()).toJSON();
  }

  if (inPlatformScope()) {
    if (await findCatalogMatch(payload)) {
      throw ApiError.conflict('A catalog subject already uses this code or name', {
        code: 'DUPLICATE_KEY',
      });
    }
    return insert();
  }

  const orgId = organisationId();
  return withPlatformScope(async () => {
    const existing = await findCatalogMatch(payload);
    if (existing) return attachOrganisation(existing.id, orgId);
    try {
      return await insert({ organisationIds: [orgId] });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const match = await findCatalogMatch(payload);
      if (!match) throw error;
      return attachOrganisation(match.id, orgId);
    }
  });
}

export function subjectNameKey(name) {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function subjectNameMatch(name) {
  return new RegExp('^' + subjectNameKey(name).split(' ').map(escapeRegex).join('\\s+') + '$', 'i');
}

async function findCatalogMatch({ code, name }) {
  const includeDeleted = { includeDeleted: true };
  return (
    (await Subject.findOne({ code }).setOptions(includeDeleted)) ??
    Subject.findOne({ name: subjectNameMatch(name) })
      .setOptions(includeDeleted)
      .sort('createdAt _id')
  );
}

export function listSubjectSuggestions(query) {
  if (inPlatformScope()) throw ApiError.notFound('Subject suggestions are for organisations');
  const orgId = organisationId();
  return withPlatformScope(() =>
    listSubjects({ ...query, isActive: true }, { organisationIds: { $ne: orgId } }),
  );
}

export function joinSubject(id) {
  if (inPlatformScope()) throw ApiError.notFound('Subject membership is for organisations');
  const orgId = organisationId();
  return withPlatformScope(() => attachOrganisation(id, orgId));
}

async function attachOrganisation(id, orgId) {
  const subject = await Subject.findOneAndUpdate(
    { _id: id, isActive: true },
    { $addToSet: { organisationIds: orgId } },
    { new: true },
  );
  if (!subject)
    throw ApiError.conflict('This subject is archived or unavailable', {
      code: 'SUBJECT_UNAVAILABLE',
    });
  return subject.toJSON();
}

export async function updateSubject(id, payload, thumbnail) {
  if (thumbnail || !inPlatformScope()) {
    const current = await Subject.findById(id).select('organisationId');
    if (!current) throw ApiError.notFound('Subject not found');
    if (!current.organisationId.equals(organisationId())) {
      throw ApiError.forbidden('Only the super admin can edit a catalog subject');
    }
  }
  const changes =
    inPlatformScope() && payload.name
      ? { ...payload, nameKey: subjectNameKey(payload.name) }
      : payload;
  if (
    changes.nameKey &&
    (await Subject.exists({
      _id: { $ne: id },
      name: subjectNameMatch(payload.name),
    }).setOptions({ includeDeleted: true }))
  ) {
    throw ApiError.conflict('A catalog subject already uses this name', { code: 'DUPLICATE_KEY' });
  }
  if (thumbnail) changes.thumbnailUrl = await savePaperThumbnail(thumbnail, id);
  const subject = await Subject.findByIdAndUpdate(
    id,
    { $set: changes },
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
  const subject = await Subject.findById(id).select('+organisationIds');
  if (!subject) throw ApiError.notFound('Subject not found');

  if (inPlatformScope() && subject.organisationIds?.length) {
    throw ApiError.conflict('Organisations still use this subject', { code: 'SUBJECT_IN_USE' });
  }
  if (!subject.organisationId.equals(organisationId())) {
    return removeOrganisationSubject(subject);
  }

  const [questions, exams] = await Promise.all([
    questionBankForScope().countDocuments({ subjectId: subject._id }),
    Exam.countDocuments({ subjectIds: subject._id }),
  ]);
  if (questions > 0 || exams > 0) throw subjectInUse(questions, exams);

  if (inPlatformScope()) {
    const result = await Subject.updateOne(
      { _id: subject._id, 'organisationIds.0': { $exists: false }, deletedAt: null },
      { $set: { deletedAt: new Date(), deletedBy: actor.id } },
      { timestamps: false },
    );
    if (!result.matchedCount) {
      throw ApiError.conflict('Organisations still use this subject', { code: 'SUBJECT_IN_USE' });
    }
  } else {
    await moveToBin(Subject, subject._id, actor);
  }
  log.info({ subjectId: id }, 'Subject moved to the recycle bin');
}

async function removeOrganisationSubject(subject) {
  const teachers = await transaction(() => detachOrganisationSubject(subject));
  await Promise.all(teachers.map((teacher) => revokeAllSessions(teacher.id)));
}

async function detachOrganisationSubject(subject) {
  const includeDeleted = { includeDeleted: true };
  const questions = await questionBankForScope()
    .countDocuments({ subjectId: subject._id })
    .setOptions(includeDeleted);
  const exams = await Exam.countDocuments({ subjectIds: subject._id }).setOptions(includeDeleted);
  const mocks = await MockExam.countDocuments({ subjectIds: subject._id }).setOptions(
    includeDeleted,
  );
  const topics = await Topic.countDocuments({ subjectId: subject._id }).setOptions(includeDeleted);
  if (questions || exams || mocks || topics) {
    throw ApiError.conflict(
      'This subject is used by questions, topics, exams, or mocks. Remove those references first.',
      { code: 'SUBJECT_IN_USE', details: { questions, exams, mocks, topics } },
    );
  }
  const orgId = organisationId();
  const teachers = await User.find({ subjects: subject._id }).select('_id');
  await User.updateMany({ subjects: subject._id }, { $pull: { subjects: subject._id } });
  await withPlatformScope(() =>
    Subject.updateOne({ _id: subject._id }, { $pull: { organisationIds: orgId } }),
  );
  return teachers;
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
