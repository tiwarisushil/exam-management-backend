import { EXAM_STATUS } from '#config/constants.js';
import {
  assertPaperMatchesClasses,
  assertPaperMatchesSubjects,
  assertSubjectsUsable,
  paperQuestions,
  preparePaperQuestions,
} from '#modules/exams/exam-rules.js';
import { managedMockFilter, MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { ApiError } from '#utils/api-error.js';

export {
  assertPaperMatchesClasses,
  assertPaperMatchesSubjects,
  assertSubjectsUsable,
  paperQuestions,
  preparePaperQuestions,
};

export function authorMockFilter(user) {
  if (user?.role !== 'teacher') return { ...managedMockFilter };
  return {
    ...managedMockFilter,
    createdBy: user.id,
    subjectIds: { $not: { $elemMatch: { $nin: user.subjects } } },
  };
}

export async function loadMockExam(id, user) {
  const mockExam = await MockExam.findOne({ _id: id, ...authorMockFilter(user) });
  if (!mockExam) throw ApiError.notFound('Mock exam not found');
  return mockExam;
}

export function assertEditable(mockExam) {
  if (mockExam.status !== EXAM_STATUS.DRAFT) {
    throw ApiError.conflict('Unpublish the mock exam before editing it', {
      code: 'MOCK_EXAM_LOCKED',
    });
  }
}

export function toMockExamAuthorView(mockExam) {
  const view = mockExam.toJSON();
  delete view.scheduleStart;
  delete view.scheduleEnd;
  if (view.settings) view.settings = toMockSettings(view.settings);
  if (inPlatformScope()) {
    delete view.organisationAudience;
    delete view.excludedStudentIds;
  } else {
    delete view.eligibility;
    delete view.planIds;
    delete view.price;
  }
  return view;
}

export function toMockSettings(settings) {
  const view = { ...settings };
  delete view.graceSeconds;
  return view;
}
