import { Types } from 'mongoose';

import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { User } from '#modules/users/user.model.js';

/** Run once before starting the API version that uses a single Class/Course field. */
await initInfrastructure();
const session = await SchoolClass.db.startSession();
try {
  const organisationId = new Types.ObjectId(PLATFORM_LEARNER_SCOPE);
  const options = SchoolClass.db.collection('individualacademicoptions');
  const classes = SchoolClass.collection;
  const users = User.collection;
  const mocks = MockExam.collection;
  const now = new Date();
  const counts = await session.withTransaction(async () => {
    const courses = await options.find({ organisationId, kind: 'course' }, { session }).toArray();
    const batches = await options
      .find({ organisationId, kind: 'batch', courseId: { $ne: null } }, { session })
      .toArray();
    const profiles = await users
      .find(
        { organisationId, role: 'individual', 'academicProfile.courseId': { $exists: true } },
        { session },
      )
      .toArray();
    const papers = await mocks
      .find({ organisationId, 'eligibility.courseIds': { $exists: true } }, { session })
      .toArray();

    for (const { _id, name, isActive } of courses) {
      await classes.updateOne(
        { _id, organisationId },
        {
          $setOnInsert: {
            code: 'PREP-' + String(_id).slice(-15).toUpperCase(),
            name,
            isActive: isActive ?? true,
            order: 100,
            createdAt: now,
            updatedAt: now,
          },
        },
        { upsert: true, session },
      );
    }

    for (const batch of batches) {
      await options.updateOne(
        { _id: batch._id, organisationId },
        {
          $set: { classId: batch.classId ?? batch.courseId },
          $unset: { courseId: '' },
        },
        { session },
      );
    }

    const linked = await options
      .find({ organisationId, kind: 'batch', classId: { $ne: null } }, { session })
      .toArray();
    const parents = new Map(linked.map((batch) => [String(batch._id), batch.classId]));
    for (const { _id, academicProfile } of profiles) {
      const classId =
        parents.get(String(academicProfile.batchId)) ??
        academicProfile.classId ??
        academicProfile.courseId;
      await users.updateOne(
        { _id, organisationId },
        {
          ...(classId && { $set: { 'academicProfile.classId': classId } }),
          $unset: { 'academicProfile.courseId': '' },
        },
        { session },
      );
    }

    for (const { _id, eligibility } of papers) {
      const classIds = [
        ...new Map(
          [...(eligibility.classIds ?? []), ...(eligibility.courseIds ?? [])].map((id) => [
            String(id),
            id,
          ]),
        ).values(),
      ];
      await mocks.updateOne(
        { _id, organisationId },
        {
          $set: { 'eligibility.classIds': classIds },
          $unset: { 'eligibility.courseIds': '' },
        },
        { session },
      );
    }
    return {
      courses: courses.length,
      batches: batches.length,
      profiles: profiles.length,
      mocks: papers.length,
    };
  });
  process.stdout.write(JSON.stringify(counts) + '\n');
} finally {
  await session.endSession();
  await closeInfrastructure();
}
