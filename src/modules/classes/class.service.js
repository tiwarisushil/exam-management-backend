import { ROLES } from '#config/constants.js';
import { Batch } from '#modules/batches/batch.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

export async function listClasses({ page, limit, sort, isActive, search }) {
  const filter = {};
  if (isActive !== undefined) filter.isActive = isActive;
  if (search) filter.$or = anyFieldContains(['code', 'name'], search);

  const { skip } = toMongoPagination({ page, limit });
  const [items, total] = await Promise.all([
    SchoolClass.find(filter)
      .sort(sort ?? 'order code')
      .skip(skip)
      .limit(limit),
    SchoolClass.countDocuments(filter),
  ]);

  return { items: items.map((item) => item.toJSON()), total };
}

export async function getClass(id) {
  const item = await SchoolClass.findById(id);
  if (!item) throw ApiError.notFound('Class not found');
  return item.toJSON();
}

export async function createClass(payload) {
  await assertClassCodeAvailable(payload.code);
  return (await SchoolClass.create(payload)).toJSON();
}

export async function updateClass(id, payload) {
  if (payload.code) await assertClassCodeAvailable(payload.code);
  const item = await SchoolClass.findByIdAndUpdate(
    id,
    { $set: payload },
    { new: true, runValidators: true },
  );
  if (!item) throw ApiError.notFound('Class not found');
  return item.toJSON();
}

async function assertClassCodeAvailable(code) {
  if (await Batch.exists({ name: code })) {
    throw ApiError.conflict('This class code is already a batch name', {
      code: 'BATCH_NAME_TAKEN',
    });
  }
}

/**
 * Moves a class to the recycle bin. Questions, teachers and exams keep their link to it, so
 * restoring the class puts everything back as it was.
 */
export async function deleteClass(id, actor) {
  const item = await SchoolClass.findById(id);
  if (!item) throw ApiError.notFound('Class not found');

  await moveToBin(SchoolClass, item._id, actor);
}

/**
 * Removes a class for good. Only the recycle bin calls this. On questions and teachers a
 * class is only a tag, so the tag is taken off. Exams that target the class (even ones in
 * the bin) block it: dropping the class would quietly change who the exam is for.
 */
export async function purgeClass(item) {
  const exams = await Exam.countDocuments({ classIds: item._id }).setOptions({
    includeDeleted: true,
  });
  if (exams > 0) {
    const used = exams === 1 ? '1 exam targets this class.' : `${exams} exams target this class.`;
    throw ApiError.conflict(
      `${used} Remove the class from them first (or delete them for good), then try again.`,
      { code: 'CLASS_IN_USE', details: { exams } },
    );
  }

  // timestamps: false keeps each question's "updatedAt" (and so its place in the bank) as it was.
  await questionBankForScope().updateMany(
    { classIds: item._id },
    { $pull: { classIds: item._id } },
    { timestamps: false },
  );
  await User.updateMany({ classes: item._id }, { $pull: { classes: item._id } });
  await item.deleteOne();
}
/** Rejects unknown or archived class ids. */
export async function assertClassesUsable(classIds, field = 'classIds') {
  const unique = [...new Set((classIds ?? []).map(String))];
  if (unique.length === 0) return unique;

  const count = await SchoolClass.countDocuments({ _id: { $in: unique }, isActive: true });
  if (count !== unique.length) {
    throw ApiError.badRequest('One or more classes do not exist or are archived', {
      code: 'UNKNOWN_CLASS',
      details: [{ field, message: 'Choose active classes only' }],
    });
  }
  return unique;
}

/**
 * Teachers may only tag questions with classes assigned to them. Class
 * assignments are read from the database (not the token), so a change by an
 * admin applies on the next save. Admins may tag any class.
 */
export async function assertClassScope(user, classIds) {
  const unique = await assertClassesUsable(classIds);
  if (unique.length === 0 || user.role !== ROLES.TEACHER) return unique;

  const teacher = await User.findById(user.id).select('classes');
  const allowed = new Set((teacher?.classes ?? []).map(String));
  const outside = unique.filter((classId) => !allowed.has(classId));

  if (outside.length > 0) {
    throw ApiError.forbidden('Some classes are not assigned to you', {
      code: 'CLASS_NOT_ASSIGNED',
      details: { classIds: outside },
    });
  }
  return unique;
}

/** Classes a caller may tag questions with, for the editor. */
export async function listClassesForAuthor(user) {
  if (user.role === ROLES.ADMIN) {
    return (await SchoolClass.find({ isActive: true }).sort('order code')).map((item) =>
      item.toJSON(),
    );
  }
  if (user.role !== ROLES.TEACHER) return [];

  const teacher = await User.findById(user.id).select('classes');
  const items = await SchoolClass.find({ _id: { $in: teacher?.classes ?? [] } }).sort('order code');
  return items.map((item) => item.toJSON());
}
