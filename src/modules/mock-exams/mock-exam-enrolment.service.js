import { bundleAccess } from '#modules/individuals/bundle-access.js';
import { EXAM_STATUS, ROLES } from '#config/constants.js';
import { assertMockAccess, mockAccess, resolveMockClasses } from './mock-exam-access.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';

/** Published mocks a student can enrol in (or already has). Always available once published. */
export async function listAvailableMocksForStudent(studentId) {
  const student = await loadActiveStudent(studentId);

  const published = await MockExam.find({
    status: EXAM_STATUS.PUBLISHED,
    $or: [{ ownerId: { $exists: false } }, { ownerId: student._id }],
  })
    .select(
      'title thumbnailUrl description subjectIds classIds durationMinutes totalMarks listedOnLanding landingOrder organisationAudience eligibility bundleOnly planIds price ownerId excludedStudentIds',
    )
    .populate('subjectIds', 'code name')
    .populate('classIds', 'code name')
    .sort({ listedOnLanding: -1, landingOrder: 1, publishedAt: -1, _id: 1 })
    .lean();

  const grants = await bundleAccess(student, published);
  const classes = await resolveMockClasses(student, published);
  const mocks = published.filter((mock) => mockAccess(mock, student, classes, grants) !== 'hidden');
  if (mocks.length === 0) return [];

  const enrolments = await MockExamEnrolment.find({
    mockExamId: { $in: mocks.map((row) => row._id) },
    studentId: student._id,
  })
    .select('mockExamId')
    .lean();
  const enrolled = new Set(enrolments.map((row) => String(row.mockExamId)));

  return mocks.map((mock) => {
    const id = String(mock._id);
    const access = mockAccess(mock, student, classes, grants);
    const locked = !grants.get(id)?.resumable && !['available', 'trial'].includes(access);
    return {
      id,
      locked,
      ...(student.role === ROLES.INDIVIDUAL && {
        personal: Boolean(mock.ownerId),
        trial: access === 'trial',
        bundleId: grants.get(id)?.bundleId,
        price: grants.has(id) ? null : (mock.price ?? null),
      }),
      kind: 'mock_exam',
      title: mock.title,
      thumbnailUrl: mock.thumbnailUrl ?? null,
      description: mock.description ?? '',
      subjectIds: (mock.subjectIds ?? []).map(serializeRef),
      classIds: (mock.classIds ?? []).map(serializeRef),
      durationMinutes: mock.durationMinutes,
      totalMarks: mock.totalMarks,
      listedOnLanding: Boolean(mock.listedOnLanding),
      enrolled: enrolled.has(id),
      canEnrol: !locked && !enrolled.has(id),
    };
  });
}

export async function enrolInMockExam(mockExamId, user, bundleId) {
  const student = await loadActiveStudent(user.id);
  const mockExam = await MockExam.findById(mockExamId);
  if (!mockExam || mockExam.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.notFound('Mock exam not found or not published');
  }

  await assertMockAccess(mockExam, student, bundleId);

  const existing = await MockExamEnrolment.findOne({
    mockExamId: mockExam._id,
    studentId: student._id,
  });
  if (existing) {
    return {
      id: existing.id,
      mockExamId: mockExam.id,
      enrolledAt: existing.enrolledAt,
      already: true,
    };
  }

  const filter = { mockExamId: mockExam._id, studentId: student._id };
  let enrolment;
  try {
    enrolment = await MockExamEnrolment.create(filter);
  } catch (error) {
    if (error.code !== 11000) throw error;
    enrolment = await MockExamEnrolment.findOne(filter).orFail();
  }
  return {
    id: enrolment.id,
    mockExamId: mockExam.id,
    enrolledAt: enrolment.enrolledAt,
    already: false,
  };
}

async function loadActiveStudent(userId) {
  const student = await User.findById(userId).select(
    'role status batch classes academicProfile individualPlanId',
  );
  if (
    !student ||
    ![ROLES.STUDENT, ROLES.INDIVIDUAL].includes(student.role) ||
    student.status !== USER_STATUS.ACTIVE
  ) {
    throw ApiError.forbidden('Only active students can enrol in mock exams');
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
