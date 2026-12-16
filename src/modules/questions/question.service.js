import { validatedPath } from './curriculum.js';
import { DATE_FIELDS, dateMatch } from '#utils/date-range.js';
import { PERMISSIONS, roleHasPermission } from '#config/permissions.js';
import { assertSubjectScope } from '#middlewares/authorize.js';
import { assertBoardsUsable } from '#modules/boards/board.service.js';
import { assertClassScope } from '#modules/classes/class.service.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { organisationId } from '#modules/organisations/context.js';
import {
  inPlatformScope,
  PLATFORM_LEARNER_SCOPE,
  withPlatformScope,
} from '#modules/organisations/platform-scope.js';
import { assertMediaReferences } from '#modules/media/media.service.js';
import {
  assertContent,
  assertOptionsMatchType,
  assertOptionsUsable,
  collectMedia,
  normalizeAnswerKey,
  sanitizeContent,
} from '#modules/questions/question.rules.js';
import {
  PlatformQuestion,
  Question,
  questionBankForScope,
} from '#modules/questions/question.model.js';
import { assertQuestionTypeEnabled } from '#modules/settings/setting.service.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { assertTopicsUsable } from '#modules/topics/topic.service.js';
import { ApiError } from '#utils/api-error.js';
import { toObjectId, toObjectIds } from '#utils/object-id.js';
import { toMongoPagination } from '#utils/pagination.js';
import { escapeRegex } from '#utils/search.js';
import { moveToBin } from '#utils/soft-delete.js';

async function questionListFilter(query, user, subjects) {
  const {
    type,
    difficulty,
    tag,
    isActive,
    onlyMine,
    aiGenerated,
    hasImages,
    search,
    classId,
    boardId,
    boardIds,
    topicId,
  } = query;

  const filter = {
    ...subjects,
    ...dateMatch(query, DATE_FIELDS.questions),
  };
  if(query.unclassified)filter.primaryTopicId=null;
  if (type) filter.type = type;
  if (classId) filter.classIds = toObjectId(classId);
  if (boardIds?.length) filter.boardIds = { $in: boardIds.map(toObjectId) };
  else if (boardId) filter.boardIds = toObjectId(boardId);
  if (topicId) {
    const children = await Topic.find({ parentId: topicId }).select('_id').lean();
    filter.topicIds = { $in: [toObjectId(topicId), ...children.map((child) => child._id)] };
  }
  if (difficulty) filter.difficulty = difficulty;
  if (tag) filter.tags = tag.toLowerCase();
  if (isActive !== undefined) filter.isActive = isActive;
  if (onlyMine) filter.createdBy = toObjectId(user.id);
  if (aiGenerated !== undefined) filter.aiGenerated = aiGenerated ? true : { $ne: true };
  if (hasImages === true) {
    filter.$or = [{ 'media.0': { $exists: true } }, { 'options.image': { $exists: true } }];
  } else if (hasImages === false) {
    filter['media.0'] = { $exists: false };
    filter['options.image'] = { $exists: false };
  }
  // Search the plain text, so formatting markup never matches or blocks a search.
  if (search) {
    const pattern = { $regex: escapeRegex(search), $options: 'i' };
    const textMatch = [{ stemText: pattern }, { stemText: { $in: [null, ''] }, stem: pattern }];
    filter.$and = [...(filter.$and ?? []), { $or: textMatch }];
  }
  return filter;
}

function questionListRows(Model, filter) {
  return Model.find(filter)
    .select('+aiGenerated')
    .populate('subjectId', 'code name')
    .populate('classIds', 'code name')
    .populate('boardIds', 'code name')
    .populate('topicIds', 'name')
    .populate('createdBy', 'fullName email');
}

export async function listQuestions(query, user) {
  const { skip, limit } = toMongoPagination(query);
  const Model = questionBankForScope();
  const filter = await questionListFilter(query, user, readScope(user, query.subjectId));
  const [items, total] = await Promise.all([
    questionListRows(Model, filter)
      .sort(query.sort ?? '-createdAt')
      .skip(skip)
      .limit(limit),
    Model.countDocuments(filter),
  ]);

  // Answer keys are never included in a list response, whatever the role.
  return { items: items.map((item) => item.toJSON()), total };
}

export async function listCombinedQuestions(query, user) {
  if (inPlatformScope()) return listQuestions(query, user);
  const { skip, limit } = toMongoPagination(query);
  const localFilter = await questionListFilter(query, user, readScope(user));
  const subject = query.subjectId ? { subjectId: toObjectId(query.subjectId) } : {};
  const localScope = {
    ...(query.localSubjectIds && { subjectId: { $in: toObjectIds(query.localSubjectIds) } }),
    ...(query.localClassIds && { classIds: { $in: toObjectIds(query.localClassIds) } }),
  };
  if (query.subjectId || Object.keys(localScope).length) {
    localFilter.$and = [...(localFilter.$and ?? []), subject, localScope];
  }
  const globalFilter = await withPlatformScope(() =>
    questionListFilter(
      {
        ...query,
        boardIds: query.globalBoardIds ?? query.boardIds,
        onlyMine: false,
        isActive: true,
      },
      user,
      subject,
    ),
  );
  const includeGlobal =
    !query.onlyMine && query.isActive !== false && query.globalBoardIds?.length !== 0;

  const localMatch = { ...localFilter, organisationId: organisationId(), deletedAt: null };
  const globalMatch = {
    ...globalFilter,
    organisationId: toObjectId(PLATFORM_LEARNER_SCOPE),
    deletedAt: null,
  };
  const sort = Object.fromEntries(
    (query.sort ?? '-createdAt')
      .split(/\s+/)
      .map((field) => (field.startsWith('-') ? [field.slice(1), -1] : [field, 1])),
  );
  sort._id = -1;
  const rankedIds = (match, source) => [
    { $match: match },
    { $sort: sort },
    { $limit: skip + limit },
    {
      $project: {
        ...Object.fromEntries(Object.keys(sort).map((field) => [field, 1])),
        source: { $literal: source },
      },
    },
  ];
  // Rank both banks before applying the page offset. Fetch full rows only for that page.
  const [ranked, localTotal, globalTotal] = await Promise.all([
    Question.collection
      .aggregate(
        [
          ...rankedIds(localMatch, 'organisation'),
          ...(includeGlobal
            ? [
                {
                  $unionWith: {
                    coll: PlatformQuestion.collection.name,
                    pipeline: rankedIds(globalMatch, 'global'),
                  },
                },
              ]
            : []),
          { $sort: { ...sort, source: 1 } },
          { $skip: skip },
          { $limit: limit },
        ],
        { allowDiskUse: true },
      )
      .toArray(),
    Question.countDocuments(localFilter),
    includeGlobal
      ? withPlatformScope(() => PlatformQuestion.countDocuments(globalFilter).exec())
      : 0,
  ]);
  const localIds = ranked.filter(({ source }) => source === 'organisation').map(({ _id }) => _id);
  const globalIds = ranked.filter(({ source }) => source === 'global').map(({ _id }) => _id);
  const [local, global] = await Promise.all([
    localIds.length
      ? questionListRows(Question, { ...localFilter, _id: { $in: localIds } }).exec()
      : [],
    globalIds.length
      ? withPlatformScope(() =>
          questionListRows(PlatformQuestion, { ...globalFilter, _id: { $in: globalIds } }).exec(),
        )
      : [],
  ]);
  const rows = new Map([
    ...local.map((question) => [`organisation:${question.id}`, question.toJSON()]),
    ...global.map((question) => [
      `global:${question.id}`,
      { ...question.toJSON(), source: 'global' },
    ]),
  ]);
  return {
    items: ranked.map(({ _id, source }) => rows.get(`${source}:${_id}`)).filter(Boolean),
    total: localTotal + globalTotal,
  };
}

export async function getQuestion(id, user, { activeOnly = false, includeAnswer = true } = {}) {
  const question = await questionBankForScope()
    .findOne({ _id: id, ...(activeOnly && { isActive: true }) })
    .select('+correctAnswer +explanation +aiGenerated')
    .populate('subjectId', 'code name')
    .populate('classIds', 'code name')
    .populate('boardIds', 'code name')
    .populate('topicIds', 'name')
    .populate('createdBy', 'fullName email');

  if (!question) throw ApiError.notFound('Question not found');
  assertCanRead(user, subjectIdOf(question));

  return toResponse(question, {
    includeAnswer: includeAnswer && canWrite(user, subjectIdOf(question)),
  });
}

export async function createQuestion(input, user) {
  const curriculum = await validateQuestionCurriculum(input, user);
  const payload = validateQuestionContent({ ...input, ...curriculum });
  const question = await questionBankForScope().create({ ...payload, createdBy: user.id });

  await question.populate([
    { path: 'subjectId', select: 'code name' },
    { path: 'classIds', select: 'code name' },
    { path: 'boardIds', select: 'code name' },
    { path: 'topicIds', select: 'name' },
  ]);
  return toResponse(question, { includeAnswer: true });
}

export async function validateQuestionCurriculum(payload, user) {
  assertSubjectScope(user, payload.subjectId);
  await assertSubjectUsable(payload.subjectId);
  await assertQuestionTypeEnabled(payload.type);
  const classIds = await assertClassScope(user, payload.classIds);
  const boardIds = await assertBoardsUsable(payload.boardIds);
  const topicIds = await assertTopicsUsable(payload.topicIds, payload.subjectId);

  return { classIds, boardIds, ...await validatedPath({...payload,topicIds}) };
}

export function validateQuestionContent(input) {
  const payload = sanitizeContent(input);
  assertOptionsMatchType(payload.type, payload.options);
  assertOptionsUsable(payload.type, payload.options);
  assertContent(payload);
  assertMediaReferences(collectMedia(payload));

  return { ...payload, correctAnswer: normalizeAnswerKey(payload) };
}

/**
 * Editing a question never changes a running exam: published papers are
 * immutable snapshots and only pick up edits when the exam is published again.
 */
export async function updateQuestion(id, input, user) {
  const payload = sanitizeContent(input);
  const question = await questionBankForScope()
    .findById(id)
    .select('+correctAnswer +explanation +aiGenerated');
  if (!question) throw ApiError.notFound('Question not found');

  assertSubjectScope(user, subjectIdOf(question));
  if (payload.classIds !== undefined) {
    // Only newly added tags need the caller's class scope; tags already on the
    // question (perhaps set by a co-teacher, or since archived) may be kept.
    const existing = new Set(question.classIds.map(String));
    const wanted = [...new Set(payload.classIds.map(String))];
    await assertClassScope(
      user,
      wanted.filter((classId) => !existing.has(classId)),
    );
    payload.classIds = wanted;
  }
  if (payload.boardIds !== undefined) {
    // As with classes, tags already on the question may stay even if since archived.
    const existing = new Set((question.boardIds ?? []).map(String));
    const wanted = [...new Set(payload.boardIds.map(String))];
    await assertBoardsUsable(wanted.filter((boardId) => !existing.has(boardId)));
    payload.boardIds = wanted;
  }
  if (payload.topicIds !== undefined) {
    // Tags already on the question may stay even if since archived; new ones must
    // be active and belong to this question's subject.
    const existing = new Set((question.topicIds ?? []).map(String));
    const wanted = [...new Set(payload.topicIds.map(String))];
    const subjectId = subjectIdOf(question);
    await assertTopicsUsable(
      wanted.filter((topicId) => !existing.has(topicId)),
      subjectId,
    );
    // Existing ids must still belong to this subject (guards against stale cross-subject tags).
    if (wanted.some((topicId) => existing.has(topicId))) {
      await assertTopicsBelongToSubject(
        wanted.filter((topicId) => existing.has(topicId)),
        subjectId,
      );
    }
    payload.topicIds = wanted;
  }

  await assertSubjectUsable(subjectIdOf(question));
 Object.assign(payload,await validatedPath({...question.toObject(),...payload}));
  const options = payload.options ?? question.options?.map((option) => option.toObject());
  const answerTouched = payload.correctAnswer !== undefined || payload.options !== undefined;

  if (payload.options !== undefined) {
    assertOptionsMatchType(question.type, payload.options);
    assertOptionsUsable(question.type, payload.options);
  }

  // Validate the question as it will look after the edit, not just the patch.
  const next = {
    type: question.type,
    optionsInImage: payload.optionsInImage ?? question.optionsInImage,
    stem: payload.stem ?? question.stem,
    media: payload.media ?? question.media.map((item) => item.toObject()),
    options,
  };
  assertContent(next);
  assertMediaReferences(collectMedia(payload));

  Object.assign(question, payload);

  if (answerTouched) {
    question.correctAnswer = normalizeAnswerKey({
      type: question.type,
      options,
      correctAnswer: payload.correctAnswer ?? question.correctAnswer,
    });
  }

  question.updatedBy = user.id;
  await question.save();
  await question.populate([
    { path: 'subjectId', select: 'code name' },
    { path: 'classIds', select: 'code name' },
    { path: 'boardIds', select: 'code name' },
    { path: 'topicIds', select: 'name' },
  ]);

  return toResponse(question, { includeAnswer: true });
}

/**
 * Moves a question to the recycle bin. Published exams keep working: they use their own
 * frozen copy. To only hide a question from new papers, deactivate it instead
 * (PATCH `isActive: false`).
 */
export async function deleteQuestion(id, user) {
  const question = await questionBankForScope().findById(id);
  if (!question) throw ApiError.notFound('Question not found');

  assertSubjectScope(user, subjectIdOf(question));
  await moveToBin(questionBankForScope(), question._id, user);
}

/**
 * Removes a question for good. Only the recycle bin calls this. A question that is part of
 * any exam paper, even one in the bin, cannot go: the paper would lose a question.
 */
export async function purgeQuestion(question) {
  const exams = await Exam.countDocuments({ 'questions.questionId': question._id }).setOptions({
    includeDeleted: true,
  });
  const platformDrafts = inPlatformScope()
    ? await MockExam.countDocuments({
        'questions.questionId': question._id,
        status: 'draft',
      }).setOptions({ includeDeleted: true })
    : 0;
  if (platformDrafts > 0) {
    throw ApiError.conflict('Remove this question from platform mock drafts first', {
      code: 'QUESTION_IN_USE',
    });
  }
  if (exams > 0) {
    const used = exams === 1 ? '1 exam paper uses' : `${exams} exam papers use`;
    throw ApiError.conflict(`${used} this question, so it cannot be deleted for good.`, {
      code: 'QUESTION_IN_USE',
      details: { exams },
    });
  }

  await question.deleteOne();
}
/** Counts for a teacher dashboard, within whatever the caller may read. */
export async function getQuestionStats(query, user) {
  const match = { ...readScope(user, query.subjectId) };
  if (query.onlyMine) match.createdBy = toObjectId(user.id);

  const [facets] = await questionBankForScope().aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: ['$isActive', 1, 0] } },
              // Questions carrying at least one diagram, in the stem or an option.
              withImages: {
                $sum: {
                  $cond: [
                    {
                      $or: [
                        { $gt: [{ $size: { $ifNull: ['$media', []] } }, 0] },
                        {
                          $gt: [
                            {
                              $size: {
                                $filter: {
                                  input: { $ifNull: ['$options', []] },
                                  cond: { $ne: [{ $ifNull: ['$$this.image', null] }, null] },
                                },
                              },
                            },
                            0,
                          ],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ],
        bySubject: [
          { $group: { _id: '$subjectId', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ],
        byType: [{ $group: { _id: '$type', count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
        byDifficulty: [
          { $group: { _id: '$difficulty', count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ],
      },
    },
  ]);

  const subjectIds = facets.bySubject.map((entry) => entry._id).filter(Boolean);
  const subjects = await Subject.find({ _id: { $in: subjectIds } }).select('code name');
  const byId = new Map(subjects.map((subject) => [subject.id, subject]));

  const totals = facets.totals[0] ?? { total: 0, active: 0, withImages: 0 };

  return {
    total: totals.total,
    active: totals.active,
    inactive: totals.total - totals.active,
    withImages: totals.withImages,
    bySubject: facets.bySubject.map((entry) => ({
      subjectId: entry._id?.toString(),
      code: byId.get(entry._id?.toString())?.code,
      name: byId.get(entry._id?.toString())?.name,
      count: entry.count,
    })),
    byType: toCountMap(facets.byType),
    byDifficulty: toCountMap(facets.byDifficulty),
  };
}

/**
 * Teachers are limited to the subjects assigned to them; moderators and admins
 * hold `question:read_all` and see the whole bank (docs/02).
 *
 * Ids are cast here so the same filter works for `find()` and for an
 * aggregation `$match`, which does no casting of its own.
 */
function readScope(user, requestedSubjectId) {
  if (roleHasPermission(user.role, PERMISSIONS.QUESTION_READ_ALL)) {
    return requestedSubjectId ? { subjectId: toObjectId(requestedSubjectId) } : {};
  }

  if (requestedSubjectId) {
    assertSubjectScope(user, requestedSubjectId);
    return { subjectId: toObjectId(requestedSubjectId) };
  }

  return { subjectId: { $in: toObjectIds(user.subjects) } };
}

function assertCanRead(user, subjectId) {
  if (roleHasPermission(user.role, PERMISSIONS.QUESTION_READ_ALL)) return;
  assertSubjectScope(user, subjectId);
}

/** Only an author in scope (or an admin) may see or edit the answer key. */
function canWrite(user, subjectId) {
  if (!roleHasPermission(user.role, PERMISSIONS.QUESTION_WRITE)) return false;

  try {
    assertSubjectScope(user, subjectId);
    return true;
  } catch {
    return false;
  }
}

async function assertSubjectUsable(subjectId) {
  const subject = await Subject.findById(subjectId).select('isActive');

  if (!subject) throw ApiError.badRequest('Subject does not exist', { code: 'UNKNOWN_SUBJECT' });
  if (!subject.isActive) {
    throw ApiError.badRequest('Subject is archived', { code: 'SUBJECT_ARCHIVED' });
  }
}

/** Existing topic tags may be archived, but must still belong to the question's subject. */
async function assertTopicsBelongToSubject(topicIds, subjectId) {
  if (topicIds.length === 0) return;
  const count = await Topic.countDocuments({
    _id: { $in: topicIds },
    subjectId: toObjectId(subjectId),
  }).setOptions({ includeDeleted: true });
  if (count !== topicIds.length) {
    throw ApiError.badRequest('One or more topics belong to another subject', {
      code: 'UNKNOWN_TOPIC',
      details: [{ field: 'topicIds', message: 'Choose topics for this subject only' }],
    });
  }
}

function subjectIdOf(question) {
  return question.subjectId?._id ?? question.subjectId;
}

/** Private answer fields are added back only for authorized readers. */
function toResponse(question, { includeAnswer }) {
  const json = question.toJSON();
  return includeAnswer
    ? {
        ...json,
        correctAnswer: question.correctAnswer,
        explanation: question.explanation?.toObject(),
      }
    : json;
}

function toCountMap(entries) {
  return Object.fromEntries(entries.map((entry) => [entry._id, entry.count]));
}
