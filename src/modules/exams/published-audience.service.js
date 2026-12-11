import { z } from 'zod';

import { ATTEMPT_STATUS, EXAM_STATUS, ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import {
  legacyClassesByBatch,
  studentGroupConditions,
} from '#modules/classes/student-placement.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { loadMockExam } from '#modules/mock-exams/mock-exam-rules.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { objectIdSchema } from '#utils/validators.js';

import { getAssignmentTargets } from './exam-assignment.service.js';
import { Exam } from './exam.model.js';
import { loadExam } from './exam-rules.js';
import { listStudentsMatching, resolveGroups } from './paper-audience.js';

export const audienceStudentParams = z.object({ id: objectIdSchema, studentId: objectIdSchema });
export const audienceBanSchema = z.strictObject({ banned: z.boolean() });
export const audienceBulkBanSchema = audienceBanSchema.extend({
  studentIds: z.array(objectIdSchema.toLowerCase()).min(1),
});

function assertPublished(paper) {
  if (paper.status !== EXAM_STATUS.PUBLISHED) {
    throw ApiError.conflict('Audience management is available for published papers');
  }
}

async function loadPublishedPaper(id, mock, user) {
  const paper = mock ? await loadMockExam(id, user) : await loadExam(id);
  assertPublished(paper);
  return paper;
}

async function resolveExamAudience(exam) {
  const { studentIds, batches } = await getAssignmentTargets(exam._id);
  const classes = await legacyClassesByBatch(batches);
  const conditions = [
    { _id: { $in: studentIds } },
    ...(await studentGroupConditions(batches, classes)),
  ];
  return {
    filter: exam.applicationsOpen
      ? { role: ROLES.STUDENT }
      : { role: ROLES.STUDENT, $or: conditions },
    mode: exam.applicationsOpen ? 'self_enrolment' : 'assigned',
    batches: batches.filter((code) => !classes.has(code)),
    classes: [...classes.values()].map(({ code, name }) => ({ code, name })),
    assignedStudentCount: studentIds.length,
  };
}

async function resolveMockAudience(mock) {
  if (inPlatformScope()) {
    const filter = { role: ROLES.INDIVIDUAL };
    const targets = ['class', 'board']
      .filter((dimension) => mock.eligibility?.[dimension + 'Ids']?.length)
      .map((dimension) => ({
        [`academicProfile.${dimension}Id`]: { $in: mock.eligibility[dimension + 'Ids'] },
      }));
    if (targets.length) filter.$or = targets;
    if (mock.planIds?.length) filter.individualPlanId = { $in: mock.planIds };
    return { filter, mode: 'platform' };
  }

  const { batches = [], classIds = [] } = mock.organisationAudience ?? {};
  if (!batches.length && !classIds.length) {
    return { filter: { role: ROLES.STUDENT }, mode: 'all' };
  }
  const { filter, selectedClasses } = await resolveGroups(
    { batches, classIds },
    { validate: false },
  );
  return {
    filter,
    mode: 'groups',
    batches,
    classes: selectedClasses.map(({ code, name }) => ({ code, name })),
  };
}

function liveAttemptFilter(paper, mock) {
  return {
    [mock ? 'mockExamId' : 'examId']: paper._id,
    status: ATTEMPT_STATUS.IN_PROGRESS,
    serverEndAt: { $gt: new Date() },
  };
}

export async function getPublishedAudience(id, user, { mock = false } = {}) {
  const paper = await loadPublishedPaper(id, mock, user);
  const { filter, ...audience } = mock
    ? await resolveMockAudience(paper)
    : await resolveExamAudience(paper);
  const [students, activeStudentIds] = await Promise.all([
    listStudentsMatching(filter),
    ExamAttempt.distinct('studentId', liveAttemptFilter(paper, mock)),
  ]);
  const excluded = new Set(paper.excludedStudentIds.map(String));
  const matched = new Set(students.map((student) => student.id));
  const outsideIds = [...new Set([...excluded, ...activeStudentIds.map(String)])].filter(
    (studentId) => !matched.has(studentId),
  );
  const outside = outsideIds.length
    ? await listStudentsMatching({ role: filter.role, _id: { $in: outsideIds } })
    : [];

  return {
    ...audience,
    students: students.map((student) => ({ ...student, banned: excluded.has(student.id) })),
    outsideAudience: outside.map((student) => ({ ...student, banned: excluded.has(student.id) })),
  };
}

export async function setPublishedAudienceBan(id, studentId, banned, user, options) {
  await setPublishedAudienceBans(id, [studentId], banned, user, options);
  return { studentId, banned };
}

export async function setPublishedAudienceBans(
  id,
  requestedIds,
  banned,
  user,
  { mock = false } = {},
) {
  const paper = await loadPublishedPaper(id, mock, user);
  const studentIds = [...new Set(requestedIds)];
  if (banned) {
    const excluded = new Set(paper.excludedStudentIds.map(String));
    const newBans = studentIds.filter((studentId) => !excluded.has(studentId));
    if (newBans.length) {
      const { filter } = mock ? await resolveMockAudience(paper) : await resolveExamAudience(paper);
      const [audienceIds, activeIds] = await Promise.all([
        User.distinct('_id', { $and: [filter, { _id: { $in: newBans } }] }),
        ExamAttempt.distinct('studentId', {
          ...liveAttemptFilter(paper, mock),
          studentId: { $in: newBans },
        }),
      ]);
      const eligible = new Set([...audienceIds, ...activeIds].map(String));
      if (newBans.some((studentId) => !eligible.has(studentId))) {
        throw ApiError.notFound('One or more students are outside this audience');
      }
    }
  }

  const Model = mock ? MockExam : Exam;
  const update = banned
    ? { $addToSet: { excludedStudentIds: { $each: studentIds } } }
    : { $pull: { excludedStudentIds: { $in: studentIds } } };
  const result = await Model.updateOne(
    { _id: paper._id, status: EXAM_STATUS.PUBLISHED, snapshotVersion: paper.snapshotVersion },
    { ...update, $set: { updatedBy: user.id } },
  );
  if (!result.matchedCount)
    throw ApiError.conflict('The publication changed. Reload the audience and try again.');
  return { studentIds, banned };
}
