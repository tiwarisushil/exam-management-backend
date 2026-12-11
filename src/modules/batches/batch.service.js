import { ROLES } from '#config/constants.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { assertClassesUsable } from '#modules/classes/class.service.js';
import { legacyClassesByBatch } from '#modules/classes/student-placement.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { dateBounds } from '#utils/date-range.js';
import { transaction } from '#utils/transaction.js';

import {
  assertBatchAudience,
  classCodesForBatchNames,
  reserveCustomBatches,
} from './batch-catalog.js';
import { Batch } from './batch.model.js';

const includeDeleted = { includeDeleted: true };
const studentBatch = (name) => ({ role: ROLES.STUDENT, batch: name });
const mockBatch = (name) => ({ 'organisationAudience.batches': name });

export async function listBatches(query = {}) {
  const [saved, members, exams, mocks, classes] = await Promise.all([
    Batch.find().select('name classIds createdAt').lean(),
    User.aggregate([
      { $match: { role: ROLES.STUDENT, batch: { $type: 'string', $ne: '' } } },
      {
        $group: {
          _id: '$batch',
          studentCount: { $sum: 1 },
          activeStudentCount: { $sum: { $cond: [{ $eq: ['$status', USER_STATUS.ACTIVE] }, 1, 0] } },
        },
      },
    ]),
    ExamAssignment.distinct('batch', { batch: { $type: 'string', $ne: '' } }),
    MockExam.distinct('organisationAudience.batches').setOptions(includeDeleted),
    SchoolClass.distinct('code').setOptions(includeDeleted),
  ]);
  const classCodes = new Set(classes);
  const byBatch = new Map(members.map((row) => [row._id, row]));
  const savedByName = new Map(saved.map((batch) => [batch.name, batch]));
  const names = new Set([...savedByName.keys(), ...byBatch.keys(), ...exams, ...mocks]);
  const { $gte: from, $lt: until } = dateBounds(query);

  return [...names]
    .filter((name) => typeof name === 'string' && name && !classCodes.has(name))
    .filter((name) => {
      if (!from && !until) return true;
      const created = savedByName.get(name)?.createdAt;
      return created && (!from || created >= from) && (!until || created < until);
    })
    .sort((left, right) => left.localeCompare(right))
    .map((name) => {
      const batch = savedByName.get(name);
      return {
        name,
        ...(batch?.classIds?.length && { classIds: batch.classIds }),
        ...(batch?.createdAt && { createdAt: batch.createdAt }),
        studentCount: byBatch.get(name)?.studentCount ?? 0,
        activeStudentCount: byBatch.get(name)?.activeStudentCount ?? 0,
      };
    });
}

async function batchExists(name) {
  return (
    (await Batch.exists({ name })) ||
    (await User.exists(studentBatch(name)).setOptions(includeDeleted)) ||
    (await ExamAssignment.exists({ batch: name })) ||
    MockExam.exists(mockBatch(name)).setOptions(includeDeleted)
  );
}

async function assertCustomName(name) {
  if ((await classCodesForBatchNames([name])).size) {
    throw ApiError.conflict('This batch name is already a class code', {
      code: 'CLASS_CODE_IN_USE',
    });
  }
}

async function assertNewName(name) {
  await assertCustomName(name);
  if (await batchExists(name)) {
    throw ApiError.conflict('A batch with this name already exists', { code: 'BATCH_NAME_TAKEN' });
  }
}

async function lockExistingBatch(name) {
  await assertCustomName(name);
  if (!(await batchExists(name))) throw ApiError.notFound('Batch not found');
  await reserveCustomBatches([name]);
}

function mapDuplicateName(error) {
  if (error.code === 11000) {
    throw ApiError.conflict('A batch with this name already exists', { code: 'BATCH_NAME_TAKEN' });
  }
  throw error;
}

export async function createBatch(name, classIds) {
  try {
    await assertNewName(name);
    const audience = await assertClassesUsable(classIds);
    await Batch.create({ name, classIds: audience });
    return {
      name,
      ...(audience.length && { classIds: audience }),
      studentCount: 0,
      activeStudentCount: 0,
    };
  } catch (error) {
    mapDuplicateName(error);
  }
}

export async function renameBatch(currentName, name, classIds) {
  try {
    return await transaction(async () => {
      await lockExistingBatch(currentName);
      if (classIds !== undefined) {
        const allowed = await assertClassesUsable(classIds);
        if (
          allowed.length &&
          (await User.exists({
            ...studentBatch(currentName),
            classes: { $nin: allowed },
          }).setOptions(includeDeleted))
        ) {
          throw ApiError.conflict(
            'The selected Class/Course entries must include at least one class for every student already in this batch.',
            { code: 'BATCH_CLASS_MISMATCH' },
          );
        }
        await Batch.updateOne({ name: currentName }, { $set: { classIds: allowed } });
      }
      if (currentName === name) return { name };
      await assertNewName(name);

      await Batch.updateOne({ name: currentName }, { $set: { name } });
      await User.updateMany(studentBatch(currentName), { $set: { batch: name } });
      await ExamAssignment.updateMany({ batch: currentName }, { $set: { batch: name } });
      await MockExam.updateMany(
        mockBatch(currentName),
        {
          $set: { 'organisationAudience.batches.$[member]': name },
        },
        { arrayFilters: [{ member: currentName }] },
      );
      return { name };
    });
  } catch (error) {
    mapDuplicateName(error);
  }
}

export async function deleteBatch(name) {
  await transaction(async () => {
    await lockExistingBatch(name);
    const exams = await ExamAssignment.countDocuments({ batch: name });
    const mocks = await MockExam.countDocuments(mockBatch(name)).setOptions(includeDeleted);
    if (exams || mocks) {
      throw ApiError.conflict(
        'Remove this batch from its exam assignments or mock audiences before deleting it.',
        { code: 'BATCH_IN_USE', details: { exams, mocks } },
      );
    }
    await User.updateMany(studentBatch(name), { $unset: { batch: 1 } }).setOptions(includeDeleted);
    const deleted = await Batch.findOneAndDelete({ name }).select('_id').lean();
    if (deleted) {
      await User.updateMany(
        { teacherBatchIds: deleted._id },
        { $pull: { teacherBatchIds: deleted._id } },
      );
    }
  });
}

export async function updateBatchStudents(name, { studentIds = [], removeStudentIds = [] }) {
  const assigning = new Set(studentIds.map((id) => id.toLowerCase()));
  const removing = new Set(removeStudentIds.map((id) => id.toLowerCase()));
  const ids = [...assigning, ...removing];
  return transaction(async () => {
    await assertCustomName(name);
    if (!(await batchExists(name))) throw ApiError.notFound('Batch not found');
    const filter = { _id: { $in: ids }, role: ROLES.STUDENT, deletedAt: null };
    const students = await User.find(filter).select('batch classes').lean();
    if (students.length !== ids.length) {
      throw ApiError.badRequest('Select students from this organisation', {
        code: 'INVALID_BATCH_STUDENTS',
      });
    }

    const toAssign = students.filter(
      (student) => assigning.has(String(student._id)) && student.batch !== name,
    );
    await reserveCustomBatches([name, ...toAssign.map((student) => student.batch)]);

    const legacyClasses = await legacyClassesByBatch(toAssign.map((student) => student.batch));
    await assertBatchAudience(
      name,
      toAssign.map((student) => [
        ...(student.classes ?? []),
        legacyClasses.get(student.batch)?._id,
      ]),
    );
    for (const [code, item] of legacyClasses) {
      await User.updateMany(
        {
          ...filter,
          _id: {
            $in: toAssign.filter((student) => student.batch === code).map((student) => student._id),
          },
        },
        { $addToSet: { classes: item._id } },
      );
    }
    const assigned = await User.updateMany(
      { ...filter, _id: { $in: toAssign.map((student) => student._id) } },
      { $set: { batch: name } },
    );
    const unassigned = await User.updateMany(
      { ...filter, _id: { $in: [...removing] }, batch: name },
      { $unset: { batch: 1 } },
    );
    return {
      name,
      assignedCount: assigned.modifiedCount,
      unassignedCount: unassigned.modifiedCount,
    };
  });
}

export async function batchTeacherIds(name) {
  await assertCustomName(name);
  const batch = await Batch.findOne({ name }).select('_id').lean();
  if (batch) return User.distinct('_id', { role: ROLES.TEACHER, teacherBatchIds: batch._id });
  if (!(await batchExists(name))) throw ApiError.notFound('Batch not found');
  return [];
}

export function updateBatchTeachers(name, { assign, remove }) {
  return transaction(async () => {
    await lockExistingBatch(name);
    const batch = await Batch.findOne({ name }).select('_id').lean();
    const teachers = { role: ROLES.TEACHER, deletedAt: null };
    const ids = [...assign, ...remove];
    if ((await User.countDocuments({ ...teachers, _id: { $in: ids } })) !== ids.length) {
      throw ApiError.badRequest('Select teachers from this organisation');
    }
    if (assign.length)
      await User.updateMany(
        { ...teachers, _id: { $in: assign } },
        { $addToSet: { teacherBatchIds: batch._id } },
      );
    if (remove.length)
      await User.updateMany(
        { ...teachers, _id: { $in: remove } },
        { $pull: { teacherBatchIds: batch._id } },
      );
    return { name };
  });
}
