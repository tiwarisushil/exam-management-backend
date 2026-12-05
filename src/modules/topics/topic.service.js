import { ROLES } from '#config/constants.js';
import { assertSubjectScope } from '#middlewares/authorize.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { ApiError } from '#utils/api-error.js';
import { toObjectId, toObjectIds } from '#utils/object-id.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

export async function listTopics(query, user) {
  const { page, limit, sort, isActive, search, subjectId } = query;
  const filter = { ...readScope(user, subjectId) };
  if (isActive !== undefined) filter.isActive = isActive;
  if (search) filter.$or = anyFieldContains(['name'], search);

  const { skip } = toMongoPagination({ page, limit });
  const [items, total] = await Promise.all([
    Topic.find(filter)
      .sort(sort ?? 'name')
      .skip(skip)
      .limit(limit)
      .populate('subjectId', 'code name')
      .populate('createdBy', 'fullName email'),
    Topic.countDocuments(filter),
  ]);

  return { items: items.map((item) => item.toJSON()), total };
}

export async function getTopic(id, user) {
  const topic = await Topic.findById(id)
    .populate('subjectId', 'code name')
    .populate('createdBy', 'fullName email');
  if (!topic) throw ApiError.notFound('Topic not found');
  assertCanRead(user, subjectIdOf(topic));
  return topic.toJSON();
}

export async function createTopic(payload, user) {
  assertSubjectScope(user, payload.subjectId);
  await assertSubjectUsable(payload.subjectId);

  const topic = await Topic.create({ ...payload, createdBy: user.id });
  await topic.populate([
    { path: 'subjectId', select: 'code name' },
    { path: 'createdBy', select: 'fullName email' },
  ]);
  return topic.toJSON();
}

export async function updateTopic(id, payload, user) {
  const topic = await Topic.findById(id);
  if (!topic) throw ApiError.notFound('Topic not found');

  assertSubjectScope(user, subjectIdOf(topic));
  Object.assign(topic, payload);
  await topic.save();
  await topic.populate([
    { path: 'subjectId', select: 'code name' },
    { path: 'createdBy', select: 'fullName email' },
  ]);
  return topic.toJSON();
}

/**
 * Moves a topic to the recycle bin. Questions keep their tag, so restoring the
 * topic brings the tag back with it.
 */
export async function deleteTopic(id, user) {
  const topic = await Topic.findById(id);
  if (!topic) throw ApiError.notFound('Topic not found');

  assertSubjectScope(user, subjectIdOf(topic));
  await moveToBin(Topic, topic._id, user);
}

/**
 * Removes a topic for good. Only the recycle bin calls this. Topics are tags on
 * questions, so the tag is taken off every question (including ones in the bin) first.
 */
export async function purgeTopic(topic) {
  await questionBankForScope().updateMany(
    { topicIds: topic._id },
    { $pull: { topicIds: topic._id } },
    { timestamps: false },
  );
  await topic.deleteOne();
}

/**
 * Rejects unknown, archived, or out-of-subject topic ids and returns the unique ids.
 * When `subjectId` is set, every topic must belong to that subject.
 */
export async function assertTopicsUsable(topicIds, subjectId, field = 'topicIds') {
  const unique = [...new Set((topicIds ?? []).map(String))];
  if (unique.length === 0) return unique;

  const filter = { _id: { $in: unique }, isActive: true };
  if (subjectId) filter.subjectId = toObjectId(subjectId);

  const count = await Topic.countDocuments(filter);
  if (count !== unique.length) {
    throw ApiError.badRequest(
      subjectId
        ? 'One or more topics do not exist, are archived, or belong to another subject'
        : 'One or more topics do not exist or are archived',
      {
        code: 'UNKNOWN_TOPIC',
        details: [{ field, message: 'Choose active topics for this subject only' }],
      },
    );
  }
  return unique;
}

function readScope(user, requestedSubjectId) {
  if (user.role === ROLES.ADMIN || user.role === ROLES.MODERATOR) {
    return requestedSubjectId ? { subjectId: toObjectId(requestedSubjectId) } : {};
  }

  if (requestedSubjectId) {
    assertSubjectScope(user, requestedSubjectId);
    return { subjectId: toObjectId(requestedSubjectId) };
  }

  return { subjectId: { $in: toObjectIds(user.subjects) } };
}

function assertCanRead(user, subjectId) {
  if (user.role === ROLES.ADMIN || user.role === ROLES.MODERATOR) return;
  assertSubjectScope(user, subjectId);
}

async function assertSubjectUsable(subjectId) {
  const subject = await Subject.findById(subjectId).select('isActive');
  if (!subject) throw ApiError.badRequest('Subject does not exist', { code: 'UNKNOWN_SUBJECT' });
  if (!subject.isActive) {
    throw ApiError.badRequest('Subject is archived', { code: 'SUBJECT_ARCHIVED' });
  }
}

function subjectIdOf(topic) {
  return topic.subjectId?._id ?? topic.subjectId;
}
