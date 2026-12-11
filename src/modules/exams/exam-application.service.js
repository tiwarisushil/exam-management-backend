import { EXAM_STATUS, ROLES } from '#config/constants.js';
import { studentAssignmentGroups } from '#modules/classes/student-placement.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { loadExam } from '#modules/exams/exam-rules.js';
import { isExcludedFromPaper } from '#modules/exams/paper-audience.js';
import { Exam } from '#modules/exams/exam.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';

/**
 * Self-enrolment for published exams with applicationsOpen.
 * Applying creates an individual assignment immediately — no staff review.
 */

/** Published exams accepting student self-enrolment, for the student catalog. */
export async function listOpenExamsForStudent(studentId) {
  const student = await loadActiveStudent(studentId);
  const now = new Date();

  const exams = await Exam.find({
    status: EXAM_STATUS.PUBLISHED,
    applicationsOpen: true,
    excludedStudentIds: { $ne: student._id },
    scheduleEnd: { $gt: now },
  })
    .select(
      'title thumbnailUrl description subjectIds classIds scheduleStart scheduleEnd durationMinutes totalMarks applicationsOpen',
    )
    .populate('subjectIds', 'code name')
    .populate('classIds', 'code name')
    .sort({ scheduleStart: 1 })
    .lean();

  if (exams.length === 0) return [];

  const examIds = exams.map((exam) => exam._id);
  const groups = await studentAssignmentGroups(student);
  const assignments = await ExamAssignment.find({
    examId: { $in: examIds },
    $or: [{ studentId: student._id }, ...(groups.length ? [{ batch: { $in: groups } }] : [])],
  })
    .select('examId')
    .lean();

  const assigned = new Set(assignments.map((row) => String(row.examId)));

  return exams.map((exam) => {
    const id = String(exam._id);
    const isAssigned = assigned.has(id);
    return {
      id,
      kind: 'exam',
      title: exam.title,
      thumbnailUrl: exam.thumbnailUrl ?? null,
      description: exam.description ?? '',
      subjectIds: (exam.subjectIds ?? []).map(serializeRef),
      classIds: (exam.classIds ?? []).map(serializeRef),
      scheduleStart: exam.scheduleStart,
      scheduleEnd: exam.scheduleEnd,
      durationMinutes: exam.durationMinutes,
      totalMarks: exam.totalMarks,
      assigned: isAssigned,
      canApply: !isAssigned,
    };
  });
}

/** Student self-enrols: creates an individual assignment right away. */
export async function applyToExam(examId, user) {
  const student = await loadActiveStudent(user.id);
  const exam = await loadExam(examId);

  if (exam.status !== EXAM_STATUS.PUBLISHED || !exam.applicationsOpen) {
    throw ApiError.conflict('This exam is not open for self-enrolment', {
      code: 'APPLICATIONS_CLOSED',
    });
  }
  if (isExcludedFromPaper(exam, student._id)) {
    throw ApiError.forbidden('You are not eligible for this exam', { code: 'NOT_ASSIGNED' });
  }
  if (exam.scheduleEnd <= new Date()) {
    throw ApiError.conflict('The exam window has closed', { code: 'EXAM_CLOSED' });
  }

  const groups = await studentAssignmentGroups(student);
  const alreadyAssigned = await ExamAssignment.exists({
    examId: exam._id,
    $or: [{ studentId: student._id }, ...(groups.length ? [{ batch: { $in: groups } }] : [])],
  });
  if (alreadyAssigned) {
    throw ApiError.conflict('You are already enrolled in this exam', {
      code: 'ALREADY_ASSIGNED',
    });
  }

  await ExamAssignment.create({
    examId: exam._id,
    studentId: student._id,
    assignedBy: student._id,
  });

  return {
    examId: exam.id,
    assigned: true,
    title: exam.title,
  };
}

export async function setApplicationsOpen(examId, applicationsOpen, user) {
  const exam = await loadExam(examId);
  if (exam.status === EXAM_STATUS.ARCHIVED) {
    throw ApiError.conflict('Archived exams cannot accept self-enrolment', {
      code: 'EXAM_ARCHIVED',
    });
  }
  // Drafts may open self-enrolment in advance; the catalog only lists published + open exams.
  exam.applicationsOpen = Boolean(applicationsOpen);
  exam.updatedBy = user.id;
  await exam.save();
  return { id: exam.id, applicationsOpen: exam.applicationsOpen };
}

async function loadActiveStudent(userId) {
  const student = await User.findById(userId).select('role status batch classes');
  if (!student || student.role !== ROLES.STUDENT || student.status !== USER_STATUS.ACTIVE) {
    throw ApiError.forbidden('Only active students can enrol in exams');
  }
  return student;
}

function serializeRef(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id ?? doc.id),
    code: doc.code,
    name: doc.name,
  };
}
