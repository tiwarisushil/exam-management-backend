import { Performance } from '#modules/learning/performance.js';
import { coverage, drawBlueprint } from './blueprint.js';
import { EXAM_STATUS } from '#config/constants.js';
import { PaperQuestionSnapshot } from '#modules/exams/paper-question-snapshot.model.js';
import {
  assertEditable as assertMockEditable,
  loadMockExam,
} from '#modules/mock-exams/mock-exam-rules.js';
import { inPlatformScope, withPlatformScope } from '#modules/organisations/platform-scope.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { topicsWithQuestionCounts } from '#modules/topics/topic.service.js';
import { ApiError } from '#utils/api-error.js';
import { toObjectId, toObjectIds } from '#utils/object-id.js';

import {
  assertEditable,
  loadExam,
  matchingGlobalBoardIds,
  selectedBoardIds,
} from './exam-rules.js';
import { PAPER_QUESTION_FIELDS } from './paper-questions.service.js';

async function loadDraft(id, mockUser) {
  if (mockUser) {
    const mock = await loadMockExam(id, mockUser);
    assertMockEditable(mock);
    return mock;
  }
  const exam = await loadExam(id);
  assertEditable(exam);
  return exam;
}

function examTopics(exam, filter = {}) {
  return Topic.find({ ...filter, subjectId: { $in: exam.subjectIds }, isActive: true }).select(
    'name subjectId',
  );
}

function examQuestionFilter(exam) {
  const boardIds = selectedBoardIds(exam);
  return {
    isActive: true,
    subjectId: { $in: exam.subjectIds },
    ...(exam.classIds.length && { classIds: { $in: exam.classIds } }),
    ...(boardIds.length && { boardIds: { $in: boardIds } }),
  };
}

async function listGlobalTopics(exam, options) {
  const { filter, subjects } = await globalEligibility(exam, options);
  return withPlatformScope(async () => {
    const topics = await examTopics({ subjectIds: [...subjects.keys()] }).sort({ name: 1, _id: 1 });
    return (await topicsWithQuestionCounts(topics, filter)).map((topic) => ({
      ...topic,
      source: 'global',
      subjectName: subjects.get(String(topic.subjectId)),
    }));
  });
}

async function listLocalTopics(exam, options) {
  const topics = await examTopics(exam).sort({ name: 1, _id: 1 });
  if (!options) return topicsWithQuestionCounts(topics, examQuestionFilter(exam));
  if (!options.difficulties.length) {
    return topics.map((topic) => ({ ...topic.toJSON(), questionCount: 0 }));
  }
  const { filter } = await drawEligibility(exam, options);
  return topicsWithQuestionCounts(topics, filter);
}

export async function listRandomPaperTopics(id, options, { mockUser } = {}) {
  const exam = await loadDraft(id, mockUser);
  if (options?.source === 'global') return listGlobalTopics(exam, options);
  if (options?.source !== 'all' || inPlatformScope()) return listLocalTopics(exam, options);
  const [local, global] = await Promise.all([
    listLocalTopics(exam, options),
    listGlobalTopics(exam, { ...options, existingQuestionIds: options.globalQuestionIds }),
  ]);
  return [...local, ...global];
}

function bankQuestionIds(questions, global) {
  return questions
    .filter((entry) => Boolean(entry.globalQuestionId) === global)
    .map((entry) => String(global ? entry.globalQuestionId : entry.questionId));
}

async function recentQuestionIds(exam, limit, global = false) {
  if (!limit) return [];
  const isMock = exam.constructor.modelName === 'MockExam';
  const field = isMock ? 'publishedAt' : 'scheduleStart';
  const exams = await exam.constructor
    .find({
      _id: { $ne: exam._id },
      status: { $in: [EXAM_STATUS.PUBLISHED, EXAM_STATUS.ARCHIVED] },
      ...(isMock && { ownerId: { $exists: false } }),
      [field]: { $lt: isMock ? new Date() : new Date(Math.min(Date.now(), +exam.scheduleStart)) },
    })
    .sort({ [field]: -1, _id: -1 })
    .limit(limit)
    .select('questions.questionId questions.globalQuestionId')
    .lean();
  return exams.flatMap(({ questions }) => bankQuestionIds(questions, global));
}

async function globalEligibility(exam, options) {
  const existingIds = options.existingQuestionIds ?? bankQuestionIds(exam.questions, true);
  const boardIds = selectedBoardIds(exam);
  const [boards, subjects, pastIds] = await Promise.all([
    matchingGlobalBoardIds(boardIds),
    withPlatformScope(() =>
      Subject.find({
        isActive: true,
        ...(exam.subjectQuestionTargets?.length && { _id: { $in: exam.subjectIds } }),
      })
        .select('name')
        .lean()
        .exec(),
    ),
    recentQuestionIds(exam, options.excludeLastExams, true),
  ]);
  const excludeIds = [...new Set([...existingIds, ...pastIds])];
  return {
    existingIds,
    subjects: new Map(subjects.map(({ _id, name }) => [String(_id), name])),
    filter: {
      isActive: true,
      subjectId: { $in: subjects.map(({ _id }) => _id) },
      difficulty: { $in: options.difficulties },
      ...(boardIds.length && { boardIds: { $in: boards } }),
      ...(excludeIds.length && { _id: { $nin: toObjectIds(excludeIds) } }),
    },
  };
}

async function globalSubjectSlots(exam, existingIds, privateIds) {
  if (!exam.subjectQuestionTargets?.length) return null;
  const [local, copies] = await Promise.all([
    questionBankForScope()
      .find({
        _id: { $in: privateIds ?? bankQuestionIds(exam.questions, false) },
      })
      .setOptions({ includeDeleted: true })
      .select('subjectId')
      .lean(),
    PaperQuestionSnapshot.find({
      paperKind: exam.constructor.modelName === 'MockExam' ? 'mock_exam' : 'exam',
      paperId: exam._id,
      sourceQuestionId: { $in: existingIds },
    })
      .select('sourceQuestionId content.subjectId')
      .lean(),
  ]);
  const copiedIds = new Set(copies.map(({ sourceQuestionId }) => String(sourceQuestionId)));
  const global = await withPlatformScope(() =>
    questionBankForScope()
      .find({
        _id: { $in: existingIds.filter((id) => !copiedIds.has(id)) },
      })
      .setOptions({ includeDeleted: true })
      .select('subjectId')
      .lean()
      .exec(),
  );
  const remaining = new Map(
    exam.subjectQuestionTargets.map(({ subjectId, count }) => [String(subjectId), count]),
  );
  for (const question of [...local, ...global, ...copies.map(({ content }) => content)]) {
    const id = String(question.subjectId);
    if (remaining.has(id)) remaining.set(id, remaining.get(id) - 1);
  }
  return remaining;
}

async function drawEligibility(exam, options) {
  const existingQuestionIds = options.existingQuestionIds ?? bankQuestionIds(exam.questions, false);
  const pastIds = await recentQuestionIds(exam, options.excludeLastExams);
  const excludeIds = [...new Set([...existingQuestionIds, ...pastIds])];
  return {
    existingQuestionIds,
    filter: {
      ...examQuestionFilter(exam),
      difficulty: { $in: options.difficulties },
      ...(excludeIds.length && { _id: { $nin: toObjectIds(excludeIds) } }),
    },
  };
}

async function subjectSlots(bank, targets, existingQuestionIds, replaceQuestionIds) {
  if (!replaceQuestionIds && !targets?.length) return null;

  const existing = await bank
    .find({ _id: { $in: existingQuestionIds } })
    .setOptions({ includeDeleted: true })
    .select('subjectId')
    .lean();
  const replacements = new Set(replaceQuestionIds);
  const remaining = new Map();
  if (!replaceQuestionIds) {
    for (const { subjectId, count } of targets) remaining.set(String(subjectId), count);
  }
  for (const { _id, subjectId } of existing) {
    const key = String(subjectId);
    if (replaceQuestionIds) {
      if (replacements.has(String(_id))) remaining.set(key, (remaining.get(key) ?? 0) + 1);
    } else if (remaining.has(key)) {
      remaining.set(key, remaining.get(key) - 1);
    }
  }
  return remaining;
}

async function sampleIds(bank, filter, count, slots) {
  const candidates = bank.aggregate([{ $match: filter }, { $project: { subjectId: 1 } }]);
  if (!slots) return (await candidates.sample(count)).map((question) => question._id);

  // Draw one random ordering across subjects, keeping only the first entries each target allows.
  const facets = Object.fromEntries(
    [...slots]
      .filter(([, available]) => available > 0)
      .map(([subjectId, available]) => [
        subjectId,
        [
          { $match: { subjectId: toObjectId(subjectId) } },
          { $sort: { rank: 1 } },
          { $limit: Math.min(count, available) },
        ],
      ]),
  );
  if (Object.keys(facets).length === 0) return [];

  const [groups] = await candidates.addFields({ rank: { $rand: {} } }).facet(facets);
  return Object.values(groups ?? {})
    .flat()
    .sort((left, right) => left.rank - right.rank)
    .slice(0, count)
    .map((question) => question._id);
}

function assertTopicSlots(requests, topics, slots) {
  if (!slots) return;
  const remaining = new Map(slots);
  for (const { topicId, count: requested } of requests) {
    const subjectId = String(topics.get(topicId).subjectId);
    const available = remaining.get(subjectId) ?? 0;
    if (requested > available) {
      throw ApiError.unprocessable(
        'The requested topic counts exceed a subject’s remaining target',
        {
          code: 'SUBJECT_TARGET_REACHED',
        },
      );
    }
    remaining.set(subjectId, available - requested);
  }
}

async function sampleTopicAssignments(bank, filter, requests, topics, slots, count) {
  assertTopicSlots(requests, topics, slots);

  // Any topic with at least the total requested count has enough candidates to
  // substitute for every other allocated question, so sampling at that size is safe.
  const facets = Object.fromEntries(
    requests.map(({ topicId }) => {
      const { _id, subjectId } = topics.get(topicId);
      return [
        topicId,
        [
          { $match: { subjectId, topicIds: _id } },
          { $sample: { size: count } },
          { $project: { _id: 1 } },
        ],
      ];
    }),
  );
  const [groups] = await bank
    .aggregate([{ $match: filter }, { $project: { subjectId: 1, topicIds: 1 } }])
    .facet(facets);
  const candidates = new Map(
    requests.map(({ topicId }) => [
      topicId,
      (groups?.[topicId] ?? []).map(({ _id }) => String(_id)),
    ]),
  );
  const owners = new Map();

  // A question tagged with several topics can fill only one slot. Reassign it
  // if another topic needs it and its current topic has an alternative.
  function assign(topicId, visited) {
    const options = candidates.get(topicId);
    const free = options.find((id) => !owners.has(id));
    if (free) {
      owners.set(free, topicId);
      return true;
    }
    for (const id of options) {
      const owner = owners.get(id);
      if (visited.has(owner)) continue;
      visited.add(owner);
      if (assign(owner, visited)) {
        owners.set(id, topicId);
        return true;
      }
    }
    return false;
  }

  const ordered = [...requests].sort(
    (left, right) => candidates.get(left.topicId).length - candidates.get(right.topicId).length,
  );
  for (const { topicId, count: requested } of ordered) {
    for (let index = 0; index < requested; index += 1) {
      if (!assign(topicId, new Set([topicId]))) {
        throw ApiError.unprocessable(
          `There are not enough distinct eligible questions to fill the requested count for ${topics.get(topicId).name}. Reduce the topic counts or change the filters.`,
          { code: 'INSUFFICIENT_TOPIC_QUESTIONS' },
        );
      }
    }
  }

  return requests.flatMap(({ topicId }) =>
    [...owners]
      .filter(([, owner]) => owner === topicId)
      .map(([id]) => ({ id: toObjectId(id), topicId })),
  );
}

export async function selectRandomPaperQuestions(id, options, { mockUser } = {}) {
  const exam = await loadDraft(id, mockUser);
  if (options.source === 'global') {
    const { filter, subjects, existingIds } = await globalEligibility(exam, options);
    const slots = await globalSubjectSlots(exam, existingIds, options.privateQuestionIds);
    return withPlatformScope(() =>
      selectFromBank({ subjectIds: [...subjects.keys()] }, options, filter, slots, 'global'),
    );
  }
  const { existingQuestionIds, filter } = await drawEligibility(exam, options);
  if (options.source === 'all' && !inPlatformScope()) {
    return selectFromBothBanks(exam, options, filter, existingQuestionIds);
  }
  const slots = await subjectSlots(
    questionBankForScope(),
    exam.subjectQuestionTargets,
    existingQuestionIds,
    options.replaceQuestionIds,
  );
  return selectFromBank(exam, options, filter, slots);
}

async function selectFromBothBanks(exam, options, localFilter, localIds) {
  const {
    filter: globalFilter,
    subjects,
    existingIds,
  } = await globalEligibility(exam, {
    ...options,
    existingQuestionIds: options.globalQuestionIds,
  });
  const globalExam = { subjectIds: [...subjects.keys()] };
  const topicMatch = { _id: { $in: options.topicIds } };
  const [localTopics, globalTopics, slots] = await Promise.all([
    examTopics(exam, topicMatch).lean(),
    withPlatformScope(() => examTopics(globalExam, topicMatch).lean().exec()),
    globalSubjectSlots(exam, existingIds, localIds),
  ]);
  const topics = new Map(
    [...localTopics, ...globalTopics].map((topic) => [String(topic._id), topic]),
  );
  if (topics.size !== options.topicIds.length) {
    throw ApiError.badRequest('Choose active topics available for this paper', {
      code: 'UNKNOWN_TOPIC',
    });
  }
  if (options.subjectCounts) {
    return drawCombinedSubjects(
      options.subjectCounts,
      localTopics,
      globalTopics,
      localFilter,
      globalFilter,
      slots,
    );
  }
  assertTopicSlots(options.topicCounts, topics, slots);

  const select = (bankExam, bankTopics, filter, source) => {
    if (!bankTopics.length) return [];
    const topicIds = bankTopics.map(({ _id }) => String(_id));
    const topicCounts = options.topicCounts.filter(({ topicId }) => topicIds.includes(topicId));
    const count = topicCounts.reduce((total, topic) => total + topic.count, 0);
    return selectFromBank(
      bankExam,
      { ...options, topicIds, topicCounts, count },
      filter,
      null,
      source,
    );
  };
  const [local, global] = await Promise.all([
    select(exam, localTopics, localFilter),
    withPlatformScope(() => select(globalExam, globalTopics, globalFilter, 'global')),
  ]);
  return [...local, ...global];
}

async function drawCombinedSubjects(
  requests,
  localTopics,
  globalTopics,
  localFilter,
  globalFilter,
  slots,
) {
  const topicFilters = (topics) =>
    new Map(
      requests.map(({ subjectId }) => [
        subjectId,
        topics.filter((topic) => String(topic.subjectId) === subjectId).map(({ _id }) => _id),
      ]),
    );
  const local = topicFilters(localTopics);
  const global = topicFilters(globalTopics);
  for (const { subjectId, count } of requests) {
    if (!local.get(subjectId).length && !global.get(subjectId).length) {
      throw ApiError.badRequest('Select at least one topic for each requested subject', {
        code: 'MISSING_SUBJECT_TOPICS',
      });
    }
    if (slots && count > (slots.get(subjectId) ?? 0)) {
      throw ApiError.unprocessable('The requested count exceeds a subject’s remaining target', {
        code: 'SUBJECT_TARGET_REACHED',
      });
    }
  }

  async function candidates(eligible, selectedTopics) {
    const facets = Object.fromEntries(
      requests
        .filter(({ subjectId }) => selectedTopics.get(subjectId).length)
        .map(({ subjectId, count }) => [
          subjectId,
          [
            {
              $match: {
                subjectId: toObjectId(subjectId),
                topicIds: { $in: selectedTopics.get(subjectId) },
              },
            },
            { $sort: { rank: 1 } },
            { $limit: count },
          ],
        ]),
    );
    if (!Object.keys(facets).length) return {};
    const [rows] = await questionBankForScope().aggregate([
      { $match: { ...eligible, topicIds: { $in: [...selectedTopics.values()].flat() } } },
      { $project: { subjectId: 1, topicIds: 1, rank: { $rand: {} } } },
      { $facet: facets },
    ]);
    return rows ?? {};
  }

  // Random ranks are comparable across banks, so the combined pool needs no bank-specific quota.
  const [localRows, globalRows] = await Promise.all([
    candidates(localFilter, local),
    withPlatformScope(() => candidates(globalFilter, global)),
  ]);
  const selected = [];
  for (const { subjectId, count } of requests) {
    const ranked = [
      ...(localRows[subjectId] ?? []),
      ...(globalRows[subjectId] ?? []).map((question) => ({ ...question, source: 'global' })),
    ].sort((a, b) => a.rank - b.rank);
    if (ranked.length < count) {
      throw ApiError.unprocessable(
        'There are not enough eligible questions to fill a requested subject count. Reduce the count or select more topics.',
        { code: 'INSUFFICIENT_SUBJECT_QUESTIONS' },
      );
    }
    selected.push(...ranked.slice(0, count));
  }

  async function readSelected(eligible, selectedTopics, source) {
    const ids = selected.filter((row) => row.source === source).map(({ _id }) => _id);
    if (!ids.length) return new Map();
    const rows = await questionBankForScope()
      .find({ ...eligible, _id: { $in: ids } })
      .select(PAPER_QUESTION_FIELDS + ' topicIds +aiGenerated');
    return new Map(
      rows
        .filter((row) =>
          row.topicIds.some((id) =>
            selectedTopics.get(String(row.subjectId))?.some((topicId) => topicId.equals(id)),
          ),
        )
        .map((row) => [row.id, row]),
    );
  }
  const [localQuestions, globalQuestions] = await Promise.all([
    readSelected(localFilter, local, undefined),
    withPlatformScope(() => readSelected(globalFilter, global, 'global')),
  ]);
  return selected.map(({ _id, source, subjectId }) => {
    const question = (source ? globalQuestions : localQuestions).get(String(_id));
    if (!question || String(question.subjectId) !== String(subjectId)) {
      throw ApiError.conflict('Some questions changed while you were selecting. Try again.');
    }
    return { ...question.toJSON(), ...(source && { source }) };
  });
}

async function selectFromBank(exam, options, eligible, slots, source) {
  const topicIds = [...new Set(options.topicIds)];
  const topics = await examTopics(exam, { _id: { $in: topicIds } }).lean();
  if (topics.length !== topicIds.length) {
    throw ApiError.badRequest('Choose active topics from this exam’s subjects', {
      code: 'UNKNOWN_TOPIC',
    });
  }

  const requests = options.subjectCounts;
  const topicFilters = requests?.map(({ subjectId }) => ({
    subjectId: toObjectId(subjectId),
    topicIds: {
      $in: topics
        .filter((topic) => String(topic.subjectId) === subjectId)
        .map((topic) => topic._id),
    },
  }));
  if (topicFilters?.some(({ topicIds }) => !topicIds.$in.length)) {
    throw ApiError.badRequest('Select at least one topic for each requested subject', {
      code: 'MISSING_SUBJECT_TOPICS',
    });
  }

  const filter = {
    ...eligible,
    ...(topicFilters
      ? { $or: topicFilters }
      : { topicIds: { $in: topics.map((topic) => topic._id) } }),
  };
  const bank = questionBankForScope();
  const requestedSlots = requests
    ? new Map(
        requests.map(({ subjectId, count }) => [
          subjectId,
          slots ? Math.min(count, slots.get(subjectId) ?? 0) : count,
        ]),
      )
    : slots;
  const topicsById = new Map(topics.map((topic) => [String(topic._id), topic]));
  const assignments = options.topicCounts
    ? await sampleTopicAssignments(
        bank,
        filter,
        options.topicCounts,
        topicsById,
        slots,
        options.count,
      )
    : null;
  const ids =
    assignments?.map(({ id }) => id) ??
    (await sampleIds(bank, filter, options.count, requestedSlots));
  const exactSubjectDraw = requests && !options.replaceQuestionIds;
  if (exactSubjectDraw && ids.length < options.count) {
    throw ApiError.unprocessable(
      'There are not enough eligible questions to fill a requested subject count. Reduce the count or select more topics.',
      { code: 'INSUFFICIENT_SUBJECT_QUESTIONS' },
    );
  }
  if (ids.length === 0) return [];

  const questions = await bank
    .find({ ...filter, _id: { $in: ids } })
    .select(PAPER_QUESTION_FIELDS + ' topicIds +aiGenerated');
  const byId = new Map(questions.map((question) => [question.id, question]));
  if (exactSubjectDraw) {
    const counts = new Map();
    for (const question of questions) {
      const id = String(question.subjectId);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    if (requests.some(({ subjectId, count }) => counts.get(subjectId) !== count)) {
      throw ApiError.conflict('Some questions changed while you were selecting. Try again.');
    }
  }
  if (
    assignments?.some(({ id, topicId }) => {
      const question = byId.get(String(id));
      return (
        !question ||
        String(question.subjectId) !== String(topicsById.get(topicId).subjectId) ||
        !question.topicIds.some((id) => String(id) === topicId)
      );
    })
  ) {
    throw ApiError.conflict('Some questions changed while you were selecting. Try again.');
  }
  return ids.flatMap((id) => {
    const question = byId.get(String(id));
    return question ? [{ ...question.toJSON(), ...(source && { source }) }] : [];
  });
}

export async function blueprintPreview(id, options, { mockUser } = {}) {
  const exam = await loadDraft(id, mockUser);
  const global = options.source === 'global';
  const { filter } = global
    ? await globalEligibility(exam, options)
    : await drawEligibility(exam, options);
  const targets = options.curriculumTargets ?? [];
  const exposure = options.existingQuestionIds?.length
    ? await Performance.aggregate([
        {
          $match: {
            sourceQuestionId: { $in: toObjectIds(options.existingQuestionIds) },
            paperId: { $ne: exam._id },
            ...(mockUser?.role === 'teacher' && {
              subjectId: { $in: toObjectIds(mockUser.subjects) },
            }),
          },
        },
        { $group: { _id: '$sourceQuestionId', count: { $sum: 1 } } },
      ])
    : [];
  coverage(targets, []);
  const run = async () => {
    const bank = questionBankForScope();
    const topics = await Topic.find({ subjectId: filter.subjectId, isActive: true })
      .select('name parentId subjectId')
      .lean();
    const inventory = await bank.aggregate([
      { $match: { ...filter, primaryTopicId: { $in: topics.map((t) => t._id) } } },
      {
        $group: {
          _id: {
            topicId: '$primaryTopicId',
            subtopicId: '$primarySubtopicId',
            difficulty: '$difficulty',
          },
          count: { $sum: 1 },
        },
      },
    ]);
    if (!options.generate) return { topics, inventory, exposure };
    const active = new Map(topics.map((t) => [String(t._id), t]));
    for (const t of targets) {
      const root = active.get(t.topicId),
        child = active.get(t.subtopicId);
      if (
        !root ||
        root.parentId ||
        String(root.subjectId) !== t.subjectId ||
        (t.subtopicId && String(child?.parentId) !== t.topicId)
      )
        throw ApiError.unprocessable('Choose an active path in this question bank.');
    }
    const candidates = await bank.aggregate([
      {
        $match: { ...filter, primaryTopicId: { $in: toObjectIds(targets.map((t) => t.topicId)) } },
      },
      {
        $project: {
          subjectId: 1,
          topicId: '$primaryTopicId',
          subtopicId: '$primarySubtopicId',
          difficulty: 1,
          rank: { $rand: {} },
        },
      },
      { $sort: { rank: 1 } },
    ]);
    const selected = drawBlueprint(targets, candidates);
    const questions = await bank
      .find({ ...filter, _id: { $in: selected.map((r) => r._id) } })
      .select(PAPER_QUESTION_FIELDS);
    if (questions.length !== selected.length)
      throw ApiError.conflict('Inventory changed. Refresh and try again.');
    return {
      questions: questions.map((q) => ({ ...q.toJSON(), ...(global && { source: 'global' }) })),
    };
  };
  return global ? withPlatformScope(run) : run();
}
