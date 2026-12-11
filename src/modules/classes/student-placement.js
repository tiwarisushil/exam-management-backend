import { SchoolClass } from './class.model.js';

// Older student records can store a class code in the batch field.
export async function legacyClassesByBatch(batches) {
  const codes = [...new Set(batches.filter(Boolean))];
  if (!codes.length) return new Map();
  const classes = await SchoolClass.find({ code: { $in: codes } })
    .setOptions({ includeDeleted: true })
    .select('code name deletedAt')
    .lean();
  return new Map(classes.map((item) => [item.code, item]));
}

/** Scheduled exams stored class-code assignments in the same field as batches. */
export async function studentAssignmentGroups(student) {
  const codes = student.classes?.length
    ? await SchoolClass.distinct('code', { _id: { $in: student.classes } }).setOptions({
        includeDeleted: true,
      })
    : [];
  return [...new Set([student.batch, ...codes].filter(Boolean))];
}

export async function studentGroupConditions(batches, knownClasses) {
  if (!batches.length) return [];
  const classes = knownClasses ?? (await legacyClassesByBatch(batches));
  const conditions = [{ batch: { $in: batches } }];
  if (classes.size)
    conditions.push({ classes: { $in: [...classes.values()].map((item) => item._id) } });
  return conditions;
}
