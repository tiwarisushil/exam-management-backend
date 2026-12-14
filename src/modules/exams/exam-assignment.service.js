import { EXAM_STATUS, ROLES } from '#config/constants.js';
import { Batch } from '#modules/batches/batch.model.js';
import { reserveCustomBatches } from '#modules/batches/batch-catalog.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import {
  legacyClassesByBatch,
  studentGroupConditions,
} from '#modules/classes/student-placement.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { loadExam } from '#modules/exams/exam-rules.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { transaction } from '#utils/transaction.js';

/** Who may sit an exam: individual students and whole batches. */

export async function getAssignments(id) {
  const exam = await loadExam(id);

  const assignments = await ExamAssignment.find({ examId: id })
    .populate('studentId', 'fullName email batch status')
    .sort('createdAt');

  const students = assignments
    .filter((entry) => entry.studentId)
    .map((entry) => ({
      id: entry.studentId.id,
      fullName: entry.studentId.fullName,
      email: entry.studentId.email,
      batch: entry.studentId.batch ?? null,
      status: entry.studentId.status,
    }));

  const batchNames = assignments.filter((entry) => entry.batch).map((entry) => entry.batch);
  const batchCounts = await studentCountsByBatch(batchNames);

  return {
    students,
    batches: batchNames.map((batch) => ({ batch, studentCount: batchCounts.get(batch) ?? 0 })),
    excludedStudentIds: exam.excludedStudentIds.map(String),
    reachableStudents: await countReachableStudents(id, exam.excludedStudentIds),
  };
}

/** Batches for pickers include class codes, saved batches and legacy student assignments. */
export async function listAssignableBatches() {
  const [rows, classes, saved] = await Promise.all([
    User.aggregate([
      {
        $match: {
          role: ROLES.STUDENT,
          status: USER_STATUS.ACTIVE,
          batch: { $nin: [null, ''] },
        },
      },
      { $group: { _id: '$batch', studentCount: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    SchoolClass.find({ isActive: true }).select('code name').sort('order code').lean(),
    Batch.distinct('name'),
  ]);

  const byBatch = new Map(rows.map((row) => [row._id, row.studentCount]));
  for (const name of saved) if (!byBatch.has(name)) byBatch.set(name, 0);
  const items = [];

  const classCounts = await Promise.all(classes.map(countActiveClassStudents));
  for (const [index, schoolClass] of classes.entries()) {
    const code = schoolClass.code;
    items.push({
      batch: code,
      label: schoolClass.name ? `${code} — ${schoolClass.name}` : code,
      studentCount: classCounts[index],
    });
    byBatch.delete(code);
  }

  for (const [batch, studentCount] of byBatch) {
    items.push({ batch, label: batch, studentCount });
  }

  return items;
}

/**
 * Replaces who may sit the exam. Allowed on published exams too, so late
 * additions do not force a re-publish, but not once the window has closed.
 */
export async function setAssignments(id, { studentIds, batches, excludedStudentIds }, user) {
  await transaction(async () => {
    const exam = await loadExam(id);

    if (exam.status === EXAM_STATUS.ARCHIVED || exam.scheduleEnd <= new Date()) {
      throw ApiError.conflict('Assignments can no longer change for this exam', {
        code: 'EXAM_CLOSED',
      });
    }

    const uniqueStudents = [...new Set(studentIds.map(String))];
    const uniqueBatches = [...new Set(batches)];
    const uniqueExcluded = excludedStudentIds === undefined
      ? exam.excludedStudentIds.map(String)
      : [...new Set(excludedStudentIds.map(String))];

    const students = await User.find({ _id: { $in: uniqueStudents } }).select('role status');
    const invalidStudents = uniqueStudents.filter((studentId) => {
      const student = students.find((entry) => entry.id === studentId);
      return !student || student.role !== ROLES.STUDENT || student.status !== USER_STATUS.ACTIVE;
    });

    const counts = await studentCountsByBatch(uniqueBatches);
    const emptyBatches = uniqueBatches.filter((batch) => !counts.get(batch));

    if (invalidStudents.length > 0 || emptyBatches.length > 0) {
      throw ApiError.badRequest('Some students or batches cannot be assigned', {
        code: 'INVALID_ASSIGNMENTS',
        details: { invalidStudents, emptyBatches },
      });
    }

    const previouslyExcluded = new Set(exam.excludedStudentIds.map(String));
    const newExclusions = uniqueExcluded.filter((studentId) => !previouslyExcluded.has(studentId));
    if (newExclusions.length) {
      const eligibleCount = await User.countDocuments({
        _id: { $in: newExclusions },
        role: ROLES.STUDENT,
        $or: [
          { _id: { $in: uniqueStudents } },
          ...(await studentGroupConditions(uniqueBatches)),
        ],
      });
      if (eligibleCount !== newExclusions.length) {
        throw ApiError.badRequest('Only students in the exam audience can be banned', {
          code: 'STUDENT_OUTSIDE_AUDIENCE',
        });
      }
    }

    await reserveCustomBatches(uniqueBatches);

    // Serialize assignment edits with publication, which saves the same exam.
    await Exam.updateOne(
      { _id: id },
      { $set: { updatedBy: user.id, excludedStudentIds: uniqueExcluded } },
    );
    await replaceAssignmentRows(id, uniqueStudents, uniqueBatches, user);
  });

  return getAssignments(id);
}

export async function replaceAssignmentRows(id, uniqueStudents, uniqueBatches, user) {
  const wanted = [
    ...uniqueStudents.map((studentId) => ({ key: `student:${studentId}`, studentId })),
    ...uniqueBatches.map((batch) => ({ key: `batch:${batch}`, batch })),
  ];
  const wantedKeys = new Set(wanted.map((entry) => entry.key));

  const existing = await ExamAssignment.find({ examId: id }).select('studentId batch');
  const existingKeys = new Set(existing.map(assignmentKey));

  const toAdd = wanted.filter((entry) => !existingKeys.has(entry.key));
  const toRemove = existing.filter((entry) => !wantedKeys.has(assignmentKey(entry)));

  if (toAdd.length > 0) {
    await ExamAssignment.insertMany(
      toAdd.map(({ studentId, batch }) => ({
        examId: id,
        studentId,
        batch,
        assignedBy: user.id,
      })),
    );
  }
  if (toRemove.length > 0) {
    await ExamAssignment.deleteMany({ _id: { $in: toRemove.map((entry) => entry._id) } });
  }
}

function assignmentKey(entry) {
  return entry.studentId ? `student:${entry.studentId}` : `batch:${entry.batch}`;
}

export async function countAssignments(examIds) {
  if (examIds.length === 0) return new Map();

  const rows = await ExamAssignment.aggregate([
    { $match: { examId: { $in: examIds } } },
    { $group: { _id: '$examId', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}

async function studentCountsByBatch(batches) {
  if (batches.length === 0) return new Map();
  const [rows, classes] = await Promise.all([
    User.aggregate([
      { $match: { role: ROLES.STUDENT, status: USER_STATUS.ACTIVE, batch: { $in: batches } } },
      { $group: { _id: '$batch', count: { $sum: 1 } } },
    ]),
    legacyClassesByBatch(batches),
  ]);
  const counts = new Map(rows.map((row) => [row._id, row.count]));
  await Promise.all(
    [...classes.values()].map(async (item) => {
      counts.set(item.code, await countActiveClassStudents(item));
    }),
  );
  return counts;
}

function countActiveClassStudents(item) {
  return User.countDocuments({
    role: ROLES.STUDENT,
    status: USER_STATUS.ACTIVE,
    $or: [{ batch: item.code }, { classes: item._id }],
  });
}

export async function getAssignmentTargets(examId) {
  const assignments = await ExamAssignment.find({ examId }).select('studentId batch').lean();
  return {
    studentIds: assignments.filter((entry) => entry.studentId).map((entry) => entry.studentId),
    batches: assignments.filter((entry) => entry.batch).map((entry) => entry.batch),
  };
}

/** Distinct active students reached through direct and batch assignments. */
export async function countReachableStudents(examId, excludedStudentIds = []) {
  const { studentIds, batches } = await getAssignmentTargets(examId);
  if (studentIds.length === 0 && batches.length === 0) return 0;

  return User.countDocuments({
    role: ROLES.STUDENT,
    status: USER_STATUS.ACTIVE,
    _id: { $nin: excludedStudentIds },
    $or: [{ _id: { $in: studentIds } }, ...(await studentGroupConditions(batches))],
  });
}
