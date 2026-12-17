import { EXAM_STATUS } from '#config/constants.js';
import { reserveCustomBatches, teacherAssignments } from '#modules/batches/batch-catalog.js';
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

export async function authorMockFilter(user) {
  if (user?.role !== 'teacher') return { ...managedMockFilter };
  const { subjects, batches } = await teacherAssignments(user);
  return {
    ...managedMockFilter,
    createdBy: user.id,
    'subjectIds.0': { $exists: true },
    subjectIds: { $not: { $elemMatch: { $nin: subjects } } },
    'organisationAudience.batches': { $not: { $elemMatch: { $nin: batches } } },
    'organisationAudience.classIds.0': { $exists: false },
    // Older drafts can still be assigned. A published empty audience means everyone.
    $nor: [
      { status: { $ne: EXAM_STATUS.DRAFT }, 'organisationAudience.batches.0': { $exists: false } },
    ],
    'questions.globalQuestionId': { $exists: false },
  };
}

/** Called inside the draft transaction so the audience follows concurrent batch renames. */
export async function teacherDraftAudience(user, selected) {
  if (user.role !== 'teacher') {
    throw ApiError.badRequest('Use the Audience tab to manage this mock exam’s audience');
  }
  const batches = [...new Set(selected)];
  if (!batches.length) {
    throw ApiError.badRequest('Select at least one assigned batch', { code: 'BATCH_REQUIRED' });
  }
  const allowed = new Set((await teacherAssignments(user)).batches);
  if (batches.some((name) => !allowed.has(name))) {
    throw ApiError.forbidden('Choose only batches assigned to you', { code: 'BATCH_NOT_ASSIGNED' });
  }
  await reserveCustomBatches(batches);
  return { batches, classIds: [] };
}

export async function loadMockExam(id, user) {
  const mockExam = await MockExam.findOne({ _id: id, ...(await authorMockFilter(user)) });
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

export function toMockExamAuthorView(mockExam, user) {
  const view = mockExam.toJSON();
  delete view.scheduleStart;
  delete view.scheduleEnd;
  if (user?.role === 'teacher') delete view.excludedStudentIds;
  if (view.settings) view.settings = toMockSettings(view.settings);
  if (inPlatformScope()) {
    delete view.organisationAudience;
    delete view.excludedStudentIds;
  } else {
    delete view.eligibility;
    delete view.planIds;
    delete view.bundleOnly;
    delete view.price;
  }
  return view;
}

export function toMockSettings(settings) {
  const view = { ...settings };
  delete view.graceSeconds;
  return view;
}
