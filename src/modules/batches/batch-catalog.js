import { ROLES } from '#config/constants.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';

import { Batch } from './batch.model.js';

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
