import { verifyAccessToken } from '#utils/jwt.js';
import { ApiError } from '#utils/api-error.js';
import { organisationId } from '#modules/organisations/context.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { permissionsForRole } from '#config/permissions.js';

export async function authenticateDirectExam(req, _res, next) {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    return next(ApiError.unauthorized('Missing direct exam session', { code: 'TOKEN_MISSING' }));
  }
  const claims = verifyAccessToken(header.slice('Bearer '.length).trim());
  if (
    claims.scope !== 'direct_exam' ||
    claims.role !== 'student' ||
    claims.organisationId !== String(organisationId()) ||
    !claims.examId ||
    !claims.sub
  ) {
    return next(ApiError.unauthorized('Invalid direct exam session', { code: 'TOKEN_INVALID' }));
  }
  const [student, exam] = await Promise.all([
    User.findById(claims.sub).select('role status'),
    Exam.findById(claims.examId).select('accessMode status scheduleEnd'),
  ]);
  if (!student || student.role !== 'student' || student.status !== USER_STATUS.ACTIVE) {
    return next(ApiError.forbidden('Student account is unavailable'));
  }
  if (!exam || exam.accessMode !== 'direct_link' || exam.status !== 'published') {
    return next(ApiError.unauthorized('This direct exam session is no longer valid', { code: 'TOKEN_INVALID' }));
  }
  req.user = {
    id: claims.sub,
    role: 'student',
    directExamId: claims.examId,
    permissions: permissionsForRole('student'),
  };
  return next();
}
