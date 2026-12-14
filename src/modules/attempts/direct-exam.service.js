import { verifyPassword } from '#utils/password.js';
import { signDirectExamToken } from '#utils/jwt.js';
import { organisationId } from '#modules/organisations/context.js';
import { Exam } from '#modules/exams/exam.model.js';
import { directLinkHash } from '#modules/exams/direct-link.js';
import { ExamAssignment } from '#modules/exams/exam-assignment.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { studentAssignmentGroups } from '#modules/classes/student-placement.js';
import { isExcludedFromPaper } from '#modules/exams/paper-audience.js';
import { ApiError } from '#utils/api-error.js';

const invalid = () => ApiError.unauthorized('The exam link or student details are invalid', { code: 'DIRECT_EXAM_INVALID' });

export async function verifyDirectCandidate(token, { registrationNumber, dateOfBirth }) {
  const exam = await Exam.findOne({
    directLinkTokenHash: directLinkHash(token),
    accessMode: 'direct_link',
    status: 'published',
  });
  if (!exam || exam.scheduleEnd <= new Date()) throw invalid();

  const normalized = registrationNumber.trim().toUpperCase();
  const student = await User.findOne({
    registrationNumber: normalized,
    role: 'student',
    status: USER_STATUS.ACTIVE,
  }).select('+dateOfBirthHash registrationNumber role status batch classes');
  if (!student?.dateOfBirthHash || !(await verifyPassword(dateOfBirth, student.dateOfBirthHash))) {
    throw invalid();
  }
  if (isExcludedFromPaper(exam, student._id)) throw invalid();
  const groups = await studentAssignmentGroups(student);
  const assigned = await ExamAssignment.exists({
    examId: exam._id,
    $or: [{ studentId: student._id }, ...(groups.length ? [{ batch: { $in: groups } }] : [])],
  });
  if (!assigned) throw invalid();

  const seconds = Math.max(
    60,
    Math.ceil((exam.scheduleEnd.getTime() + (exam.settings?.graceSeconds ?? 60) * 1000 - Date.now()) / 1000),
  );
  const accessToken = signDirectExamToken(
    {
      sub: String(student._id),
      role: 'student',
      organisationId: String(organisationId()),
      scope: 'direct_exam',
      examId: String(exam._id),
    },
    seconds,
  );
  return {
    accessToken,
    exam: {
      id: String(exam._id),
      title: exam.title,
      scheduleStart: exam.scheduleStart,
      scheduleEnd: exam.scheduleEnd,
      durationMinutes: exam.durationMinutes,
    },
  };
}
