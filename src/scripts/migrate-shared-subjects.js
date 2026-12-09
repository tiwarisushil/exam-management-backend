import { Types } from 'mongoose';

import { connectMongo, disconnectMongo } from '#loaders/mongoose.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { Question } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { subjectNameKey, subjectNameMatch } from '#modules/subjects/subject.service.js';
import { Topic } from '#modules/topics/topic.model.js';
import { User } from '#modules/users/user.model.js';

const platformId = new Types.ObjectId(PLATFORM_LEARNER_SCOPE);
const subjects = Subject.collection;
const legacyFilter = {
  organisationId: { $ne: platformId },
  catalogSubjectId: null,
  deletedAt: null,
};

// Keep IDs when promoting an unmatched subject. For a match, remap live references and
// retain the old record as an alias. Published paper snapshots keep their original data.
await connectMongo();
const session = await Subject.db.startSession();
try {
  await Subject.createIndexes();
  const counts = { promoted: 0, linked: 0, skipped: 0 };
  for await (const { _id } of subjects.find(legacyFilter, { projection: { _id: 1 } }).sort('_id')) {
    const outcome = await session.withTransaction(async () => {
      const legacy = await subjects.findOne({ ...legacyFilter, _id }, { session });
      if (!legacy) return 'skipped';
      const scope = { organisationId: platformId };
      const target =
        (await subjects.findOne({ ...scope, code: legacy.code }, { session })) ??
        (await subjects.findOne(
          { ...scope, name: subjectNameMatch(legacy.name) },
          {
            session,
            sort: { createdAt: 1, _id: 1 },
          },
        ));

      if (!target) {
        await subjects.updateOne(
          { _id },
          {
            $set: {
              organisationId: platformId,
              organisationIds: [legacy.organisationId],
              nameKey: subjectNameKey(legacy.name),
            },
          },
          { session },
        );
        return 'promoted';
      }
      // Keep access to existing material when its proposed catalog match is in the bin.
      if (target.deletedAt) return 'skipped';

      await subjects.updateOne(
        { _id: target._id },
        {
          $addToSet: { organisationIds: legacy.organisationId },
        },
        { session },
      );
      await remapReferences(legacy, target._id);
      await subjects.updateOne({ _id }, { $set: { catalogSubjectId: target._id } }, { session });
      return 'linked';
    });
    counts[outcome] += 1;
  }
  // Earlier versions already linked these aliases without migrating paper targets.
  for await (const alias of subjects.find({
    organisationId: { $ne: platformId },
    catalogSubjectId: { $type: 'objectId' },
  })) {
    await session.withTransaction(() => remapPaperTargets(alias, alias.catalogSubjectId));
  }
  process.stdout.write(JSON.stringify(counts) + '\n');
} finally {
  await session.endSession();
  await disconnectMongo();
}

async function remapReferences(legacy, targetId) {
  const scope = { organisationId: legacy.organisationId };
  const subjectFilter = { ...scope, subjectId: legacy._id };
  for await (const topic of Topic.collection.find(subjectFilter, { session })) {
    const match = await Topic.collection.findOne(
      {
        ...scope,
        subjectId: targetId,
        name: topic.name,
      },
      { session },
    );
    if (match) {
      if (!topic.deletedAt && match.deletedAt) {
        await Topic.collection.updateOne(
          { _id: match._id, ...scope },
          {
            $set: { deletedAt: null, deletedBy: null, isActive: topic.isActive },
          },
          { session },
        );
      }
      await replaceArrayReference(Question, scope, 'topicIds', topic._id, match._id);
      await Topic.collection.deleteOne({ _id: topic._id, ...scope }, { session });
    } else {
      await Topic.collection.updateOne(
        { _id: topic._id, ...scope },
        {
          $set: { subjectId: targetId },
        },
        { session },
      );
    }
  }
  await Question.collection.updateMany(
    subjectFilter,
    { $set: { subjectId: targetId } },
    { session },
  );
  await remapPaperTargets(legacy, targetId);
  for (const Model of [Exam, MockExam, User]) {
    await replaceArrayReference(
      Model,
      scope,
      Model === User ? 'subjects' : 'subjectIds',
      legacy._id,
      targetId,
    );
  }
}

async function remapPaperTargets(legacy, targetId) {
  const filter = {
    organisationId: legacy.organisationId,
    'subjectQuestionTargets.subjectId': legacy._id,
  };
  for (const Model of [Exam, MockExam]) {
    for await (const paper of Model.collection.find(filter, {
      session,
      projection: { subjectQuestionTargets: 1 },
    })) {
      const counts = new Map();
      for (const target of paper.subjectQuestionTargets) {
        const subjectId = target.subjectId.equals(legacy._id) ? targetId : target.subjectId;
        const key = String(subjectId);
        const existing = counts.get(key);
        if (existing) existing.count += target.count;
        else counts.set(key, { subjectId, count: target.count });
      }
      await Model.collection.updateOne(
        { _id: paper._id, organisationId: legacy.organisationId },
        { $set: { subjectQuestionTargets: [...counts.values()] } },
        { session },
      );
    }
  }
}

async function replaceArrayReference(Model, scope, field, previousId, nextId) {
  await Model.collection.updateMany(
    { ...scope, [field]: previousId },
    [
      {
        $set: {
          [field]: {
            $setUnion: [
              {
                $map: {
                  input: '$' + field,
                  as: 'id',
                  in: { $cond: [{ $eq: ['$$id', previousId] }, nextId, '$$id'] },
                },
              },
              [],
            ],
          },
        },
      },
    ],
    { session },
  );
}
