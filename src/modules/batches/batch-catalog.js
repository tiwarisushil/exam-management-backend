import { ROLES } from '#config/constants.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';

import { Batch } from './batch.model.js';

/** Read both assignments together, including when publication rechecks them in a transaction. */
export async function teacherAssignments(user) {
  if (user?.role !== ROLES.TEACHER) return { subjects: [], batches: [] };
  const teacher = await User.findOne({
    _id: user.id,
    role: ROLES.TEACHER,
    status: USER_STATUS.ACTIVE,
  })
    .select('subjects teacherBatchIds')
    .lean();
  const subjects = teacher?.subjects ?? [];
  if (!teacher?.teacherBatchIds?.length) return { subjects, batches: [] };
  const names = await Batch.distinct('name', { _id: { $in: teacher.teacherBatchIds } });
  // Legacy class codes in a mock audience would also grant access to a whole class.
  const classCodes = await classCodesForBatchNames(names);
  const batches = names.filter((name) => !classCodes.has(name)).sort((a, b) => a.localeCompare(b));
  return { subjects, batches };
}

export async function assertBatchAudience(name, studentClassLists) {
  if (!name || !studentClassLists.length) return;
  const batch = await Batch.findOne({ name }).select('classIds').lean();
  const allowed = new Set((batch?.classIds ?? []).map(String));
  if (
    allowed.size &&
    studentClassLists.some((classes) => !classes.some((id) => allowed.has(String(id))))
  ) {
    throw ApiError.badRequest('Students must belong to an eligible Class/Course for this batch', {
      code: 'BATCH_CLASS_MISMATCH',
      details: [
        { field: 'batch', message: 'Choose a batch that accepts the student’s Class/Course' },
      ],
    });
  }
}

export async function classCodesForBatchNames(names) {
  return new Set(
    await SchoolClass.distinct('code', { code: { $in: names } }).setOptions({
      includeDeleted: true,
    }),
  );
}

/** Holding a write on the batch serializes membership and audience changes with a rename. */
export async function reserveCustomBatches(names) {
  const unique = [...new Set(names.filter(Boolean))].sort();
  if (!unique.length) return;

  const classCodes = await classCodesForBatchNames(unique);
  const custom = unique.filter((name) => !classCodes.has(name));
  if (!custom.length) return;

  await Batch.bulkWrite(
    custom.map((name) => ({
      updateOne: { filter: { name }, update: { $inc: { revision: 1 } }, upsert: true },
    })),
  );
}

export async function unknownAssignableBatches(names) {
  if (!names.length) return [];
  const known = new Set(await Batch.distinct('name', { name: { $in: names } }));
  const classes = await SchoolClass.find({ code: { $in: names }, isActive: true })
    .select('code')
    .lean();
  for (const { code } of classes) known.add(code);
  const existing = await User.distinct('batch', {
    batch: { $in: names },
    role: ROLES.STUDENT,
    status: USER_STATUS.ACTIVE,
  });
  for (const name of existing) known.add(name);
  return names.filter((name) => !known.has(name));
}
