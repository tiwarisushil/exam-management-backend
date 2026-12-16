import { ROLES } from '#config/constants.js';
import { config } from '#config/index.js';
import { suggestCurriculumNames } from '#modules/questions/question-generation.openai.js';
import { transaction } from '#utils/transaction.js';
import { assertSubjectScope } from '#middlewares/authorize.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { ApiError } from '#utils/api-error.js';
import { toObjectId, toObjectIds } from '#utils/object-id.js';
import { toMongoPagination } from '#utils/pagination.js';
import { anyFieldContains } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

const listPopulation = [
  { path: 'parentId', select: 'name' },
  { path: 'subjectId', select: 'code name' },
  { path: 'createdBy', select: 'fullName email' },
];

export async function listTopics(query, user) {
  const { page, limit, sort, isActive, search, subjectId, includeQuestionCounts } = query;
  const scope = readScope(user, subjectId);
  const filter = { ...scope };
  if (query.parentId)
    filter.parentId = query.parentId === 'root' ? null : toObjectId(query.parentId);
  if (isActive !== undefined) filter.isActive = isActive;
  if (search) filter.$or = anyFieldContains(['name'], search);

  const { skip } = toMongoPagination({ page, limit });
  if (sort?.split(/\s+/).some((field) => field.replace(/^-/, '') === 'questionCount')) {
    const [items, total] = await Promise.all([
      listTopicsSortedByCount(filter, scope, sort, skip, limit),
      Topic.countDocuments(filter),
    ]);
    return { items: await withSubtopicCounts(items, query, scope), total };
  }

  const [items, total] = await Promise.all([
    Topic.find(filter)
      .sort(sort ?? 'name')
      .skip(skip)
      .limit(limit)
      .populate(listPopulation),
    Topic.countDocuments(filter),
  ]);

  const rows = includeQuestionCounts
    ? await topicsWithQuestionCounts(items, scope, includeQuestionCounts === 'hierarchy')
    : items.map((item) => item.toJSON());
  return { items: await withSubtopicCounts(rows, query, scope), total };
}

async function withSubtopicCounts(rows, query, scope) {
  if (query.parentId !== 'root' || !query.includeQuestionCounts || !rows.length) return rows;
  const counts = await Topic.aggregate([
    {
      $match: {
        ...scope,
        parentId: { $in: toObjectIds(rows.map((row) => row.id)) },
        ...(query.isActive === true && { isActive: true }),
      },
    },
    { $group: { _id: '$parentId', count: { $sum: 1 } } },
  ]);
  const byParent = new Map(counts.map(({ _id, count }) => [String(_id), count]));
  return rows.map((row) => ({ ...row, subtopicCount: byParent.get(String(row.id)) ?? 0 }));
}

async function listTopicsSortedByCount(filter, scope, sort, skip, limit) {
  const order = Object.fromEntries(
    sort.split(/\s+/).map((field) => [field.replace(/^-/, ''), field.startsWith('-') ? -1 : 1]),
  );
  order.name ??= 1;
  order._id = 1;

  const rows = await Topic.aggregate([
    { $match: filter },
    {
      $lookup: {
        from: questionBankForScope().collection.name,
        localField: '_id',
        foreignField: 'topicIds',
        pipeline: [{ $match: { ...scope, deletedAt: null } }, { $count: 'count' }],
        as: 'questionTotals',
      },
    },
    { $set: { questionCount: { $ifNull: [{ $first: '$questionTotals.count' }, 0] } } },
    { $unset: 'questionTotals' },
    { $sort: order },
    { $skip: skip },
    { $limit: limit },
  ]).allowDiskUse(true);

  const items = await Topic.populate(
    rows.map((row) => Topic.hydrate(row)),
    listPopulation,
  );
  return items.map((item, index) => ({
    ...item.toJSON(),
    questionCount: rows[index].questionCount,
  }));
}

export async function topicsWithQuestionCounts(topics, questionFilter, includeChildren = false) {
  if (topics.length === 0) return [];

  const topicIds = topics.map((topic) => topic._id);
  const parents = includeChildren
    ? topics.filter((topic) => !topic.parentId).map((topic) => topic._id)
    : [];
  const children = parents.length
    ? await Topic.find({ parentId: { $in: parents } })
        .select('parentId')
        .lean()
    : [];
  const childIds = children.map((child) => child._id);
  // Count each question once per parent, even when several siblings are tagged.
  const tags = children.length
    ? {
        $setUnion: [
          '$topicIds',
          {
            $map: {
              input: { $setIntersection: ['$topicIds', childIds] },
              as: 'child',
              in: {
                $arrayElemAt: [
                  children.map((child) => child.parentId),
                  { $indexOfArray: [childIds, '$$child'] },
                ],
              },
            },
          },
        ],
      }
    : '$topicIds';
  const counts = await questionBankForScope().aggregate([
    { $match: { ...questionFilter, topicIds: { $in: [...topicIds, ...childIds] } } },
    { $project: { topicIds: { $setIntersection: [tags, topicIds] } } },
    { $unwind: '$topicIds' },
    { $group: { _id: '$topicIds', count: { $sum: 1 } } },
  ]);
  const countsByTopic = new Map(counts.map(({ _id, count }) => [String(_id), count]));

  return topics.map((topic) => ({
    ...topic.toJSON(),
    questionCount: countsByTopic.get(topic.id) ?? 0,
  }));
}

export async function getTopic(id, user) {
  const topic = await Topic.findById(id)
    .populate('parentId', 'name')
    .populate('subjectId', 'code name')
    .populate('createdBy', 'fullName email');
  if (!topic) throw ApiError.notFound('Topic not found');
  assertCanRead(user, subjectIdOf(topic));
  return topic.toJSON();
}

async function placement(payload, user) {
  assertSubjectScope(user, payload.subjectId);
  const subject = await assertSubjectUsable(payload.subjectId);
  let parent;
  if (payload.parentId) {
    parent = await Topic.findOne({
      _id: payload.parentId,
      subjectId: payload.subjectId,
      parentId: null,
      isActive: true,
    });
    if (!parent) throw ApiError.badRequest('Choose an active top-level topic in this subject');
  }
  return { subject: subject.name, parent: parent?.name };
}

const key = (name) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
function existingTopics(subjectId) {
  return Topic.find({ subjectId })
    .setOptions({ includeDeleted: true })
    .select('name parentId -_id')
    .lean();
}

export async function suggestTopics(payload, user) {
  const context = await placement(payload, user);
  if (!config.openai.apiKey) throw new ApiError(503, 'AI generation is unavailable');
  const rows = await existingTopics(payload.subjectId);
  const existing = new Set(rows.map((row) => key(row.name)));
  const excluded = { topics: [], subtopicsUnderSelectedParent: [], otherSubtopics: [] };
  for (const { name, parentId } of rows) {
    if (!parentId) excluded.topics.push(name);
    else if (String(parentId) === payload.parentId)
      excluded.subtopicsUnderSelectedParent.push(name);
    else excluded.otherSubtopics.push(name);
  }
  let names;
  try {
    names = await suggestCurriculumNames({
      ...context,
      count: payload.count,
      existing: excluded,
    });
  } catch {
    throw new ApiError(502, 'Could not generate suggestions. Try again.');
  }
  return names.filter((name) => {
    if (existing.has(key(name))) return false;
    existing.add(key(name));
    return true;
  });
}

export async function bulkTopics(payload, user) {
  return transaction(async () => {
    await placement(payload, user);
    const existing = new Set((await existingTopics(payload.subjectId)).map((row) => key(row.name)));
    const rows = payload.names.map((name) => {
      if (existing.has(key(name)))
        throw ApiError.conflict('Duplicate name in this subject or list: ' + name);
      existing.add(key(name));
      return { name, subjectId: payload.subjectId, parentId: payload.parentId, createdBy: user.id };
    });
    return Topic.insertMany(rows);
  });
}

export async function createTopic(payload, user) {
  await placement(payload, user);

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
  if (payload.isActive === false && (await Topic.exists({ parentId: topic._id, isActive: true })))
    throw ApiError.conflict('Archive active subtopics first');
  if (payload.isActive && topic.parentId) await placement(topic, user);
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
  if (await Topic.exists({ parentId: topic._id }))
    throw ApiError.conflict('Move subtopics to the recycle bin first');
  await moveToBin(Topic, topic._id, user);
}

/**
 * Removes a topic for good. Only the recycle bin calls this. Topics are tags on
 * questions, so the tag is taken off every question (including ones in the bin) first.
 */
export async function purgeTopic(topic) {
  if (await Topic.exists({ parentId: topic._id }).setOptions({ includeDeleted: true }))
    throw ApiError.conflict('Permanently remove subtopics first');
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
  const subject = await Subject.findById(subjectId).select('isActive name');
  if (!subject) throw ApiError.badRequest('Subject does not exist', { code: 'UNKNOWN_SUBJECT' });
  if (!subject.isActive) {
    throw ApiError.badRequest('Subject is archived', { code: 'SUBJECT_ARCHIVED' });
  }
  return subject;
}

function subjectIdOf(topic) {
  return topic.subjectId?._id ?? topic.subjectId;
}
