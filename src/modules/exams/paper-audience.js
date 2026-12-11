import { ROLES } from '#config/constants.js';
import { unknownAssignableBatches } from '#modules/batches/batch-catalog.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { legacyClassesByBatch } from '#modules/classes/student-placement.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { objectIdSchema } from '#utils/validators.js';
import { z } from 'zod';

const groupFields = {
  batches: z.array(z.string().trim().min(1).max(50)).max(100),
  classIds: z.array(objectIdSchema.toLowerCase()).max(100),
};
const hasGroups = ({ batches, classIds }) => Boolean(batches.length || classIds.length);

export const audienceGroupsSchema = z.strictObject(groupFields).refine(hasGroups, {
  message: 'Choose at least one batch or class',
});

export const publishAudienceSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('current') }),
  z.strictObject({ mode: z.literal('all') }),
  z
    .strictObject({
      mode: z.literal('groups'),
      ...groupFields,
      excludedStudentIds: z.array(objectIdSchema.toLowerCase()).max(10000),
    })
    .refine(hasGroups, { message: 'Choose at least one batch or class' }),
]);

export async function resolveGroups(input, { scheduled = false, validate = true } = {}) {
  const batches = [...new Set(input.batches)];
  const classIds = [...new Set(input.classIds)];
  const selectedClasses = await SchoolClass.find({ _id: { $in: classIds }, isActive: true })
    .select('code name')
    .lean();
  if (
    validate &&
    (selectedClasses.length !== classIds.length || (await unknownAssignableBatches(batches)).length)
  ) {
    throw ApiError.badRequest('Choose available batches and classes from this organisation');
  }
  const batchClasses = scheduled
    ? [...(await legacyClassesByBatch(batches)).values()]
    : await SchoolClass.find({ code: { $in: batches }, isActive: true })
        .select('code')
        .lean();
  const codes = [...new Set([...batches, ...selectedClasses.map(({ code }) => code)])];
  const filter = {
    role: ROLES.STUDENT,
    $or: [
      { batch: { $in: codes } },
      { classes: { $in: [...selectedClasses, ...batchClasses].map(({ _id }) => _id) } },
    ],
  };
  return { batches, classIds, codes, filter, selectedClasses };
}

export async function listAudienceStudents(input, options) {
  const { filter } = await resolveGroups(input, options);
  return listStudentsMatching(filter);
}

export async function listStudentsMatching(filter) {
  const students = await User.find(filter)
    .select('fullName email status')
    .sort('fullName _id')
    .lean();
  return students.map(({ _id, fullName, email, status }) => ({
    id: String(_id),
    fullName,
    email,
    status,
  }));
}

export async function prepareGroupAudience(input, options) {
  const { filter, batches, classIds, codes } = await resolveGroups(input, options);
  const excludedStudentIds = [...new Set(input.excludedStudentIds)];
  // Run sequentially because publication also validates inside a Mongo transaction.
  const excludedCount = await User.countDocuments({ ...filter, _id: { $in: excludedStudentIds } });
  if (excludedCount !== excludedStudentIds.length) {
    throw ApiError.badRequest(
      'The audience roster has changed. Review the selected students and try again.',
    );
  }
  if (options?.scheduled) {
    const eligible = await User.exists({
      ...filter,
      status: USER_STATUS.ACTIVE,
      _id: { $nin: excludedStudentIds },
    });
    if (!eligible)
      throw ApiError.badRequest('Choose an audience with at least one eligible student');
  }
  return { batches, classIds, codes, excludedStudentIds };
}

export function isExcludedFromPaper(paper, studentId) {
  return paper.excludedStudentIds?.some((id) => String(id) === String(studentId)) ?? false;
}
