import { curriculumCatalog,resolvePath } from './curriculum.js';
import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { UnrecoverableError } from 'bullmq';

import { config } from '#config/index.js';
import { EXAM_STATUS, QUESTION_TYPES, ROLES } from '#config/constants.js';
import { PERMISSIONS, roleHasPermission } from '#config/permissions.js';
import { questionGenerationQueue } from '#jobs/queues.js';
import { getRedis } from '#loaders/redis.js';
import { studyContent } from '#modules/individuals/study-material.js';
import { getPlatformCurriculum } from '#modules/individuals/individual-curriculum.js';
import { Board } from '#modules/boards/board.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { assertMediaReferences } from '#modules/media/media.service.js';
import { mediaItemSchema } from '#modules/media/media.validation.js';
import { deleteGeneratedImage, saveImage } from '#modules/media/s3-storage.js';
import {
  prepareMockQuestionReplacement,
  replaceMockQuestion,
} from '#modules/mock-exams/mock-question-regeneration.js';
import {
  insertMockExamDraft,
  prepareMockExamDraft,
} from '#modules/mock-exams/mock-exam.service.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { buildMockSnapshot } from '#modules/mock-exams/mock-exam-publish.service.js';
import { toMockSettings } from '#modules/mock-exams/mock-exam-rules.js';
import { loadQuestionSubjectSnapshots } from '#modules/exams/paper-questions.service.js';
import { organisationId } from '#modules/organisations/context.js';
import { PlatformAdmin } from '#modules/organisations/models.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import {
  validateQuestionContent,
  validateQuestionCurriculum,
} from '#modules/questions/question.service.js';
import { createQuestionSchema } from '#modules/questions/question.validation.js';
import {
  assertQuestionTypeEnabled,
  getQuestionTypeSettings,
} from '#modules/settings/setting.service.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { subjectNameKey, subjectNameMatch } from '#modules/subjects/subject.service.js';
import { Topic } from '#modules/topics/topic.model.js';
import { assertTopicsUsable } from '#modules/topics/topic.service.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { createLogger } from '#utils/logger.js';
import { transaction } from '#utils/transaction.js';
import { toPlainText } from '#utils/rich-text.js';
import {
  generateMockPaperText,
  identifyStudyTopics,
  GenerationProviderError,
  generateQuestionDiagram,
  generateQuestionText,
} from './question-generation.openai.js';
import { findGenerationReceipt, saveGenerationReceipt } from './question-generation.receipt.js';
import {
  consumeQuestionQuota,
  releaseQuestionQuota,
  renewQuestionQuota,
  reserveIndividualQuota,
  reserveQuestionQuota,
} from './question-generation.quota.js';
import { MAX_DIAGRAM_QUESTIONS, MAX_TEXT_QUESTIONS } from './question-generation.validation.js';

const log = createLogger('question-generation');
const RETAIN_JOB = { age: 7 * 24 * 3600 };
const FAILURES = {
  material: 'Could not read your study material. Upload it again or paste the page text.',
  coverage:
    'Your material could not support the requested questions. Reduce the count or add more notes.',
  unmatched: 'No study topics could be identified. Try a clearer or more detailed source.',
  analysis: 'Could not identify subjects and topics. Try again or paste the material as text.',
  quota: 'The monthly AI question reservation expired. Submit a new request.',
  provider:
    'AI could not generate valid questions. Try a smaller batch or a more specific topic. No questions were added.',
  unavailable:
    'The AI service is temporarily unavailable. Try again in a few minutes. No questions were added.',
  configuration:
    'AI generation is unavailable. Ask an administrator to check AI access and billing. No questions were added.',
  refused:
    'AI could not use this content. Try a different example or revise the source material. No questions were added.',
  diagram: 'The diagram could not be generated. No questions were added.',
  fallback: 'The diagram and its text-only replacement both failed. No questions were added.',
  upload: 'Could not store the diagram. No questions were added.',
  composition:
    'The generated questions did not match the selected topics, subject counts, or paper sections. No questions were added. Try again.',
  curriculum: 'Your access or the selected curriculum changed. No questions were added.',
  save: 'Could not add the generated questions to the bank.',
  unconfirmed:
    'The save could not be confirmed. Check the question bank before generating more questions.',
};

export function getGenerationAvailability() {
  return {
    enabled: Boolean(config.openai.apiKey),
    diagramEnabled: Boolean(config.openai.apiKey && config.media.enabled),
    maxTextQuestions: MAX_TEXT_QUESTIONS,
    maxDiagramQuestions: MAX_DIAGRAM_QUESTIONS,
  };
}

function assertGenerationConfigured({ includeDiagram }) {
  const availability = getGenerationAvailability();
  if (!availability.enabled) {
    throw new ApiError(503, 'OpenAI question generation is not configured', {
      code: 'QUESTION_GENERATION_DISABLED',
    });
  }
  if (includeDiagram && !availability.diagramEnabled) {
    throw new ApiError(503, 'Diagram generation requires question image storage', {
      code: 'MEDIA_NOT_CONFIGURED',
    });
  }
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const authorJobId = (authorId, requestId) => `${authorId}-${requestId}`;
const receiptId = (jobId) => sha256(`${organisationId()}-${jobId}`);
const questionCount = (input) =>
  input.autoCount
    ? input.autoCount
    : input.mockExam
      ? input.mockExam.subjectQuestionTargets.reduce((sum, { count }) => sum + count, 0)
      : (input.quantity ?? 1);

function quotaOrganisation(input, validation) {
  if (!inPlatformScope()) return organisationId();
  if (input.replacement) return validation?.quotaOrganisationId;
  return input.mockExam && input.quotaOrganisationId;
}

function curriculumFields({ classId, subjectId, topicId, boardId, type }) {
  return { classIds: [classId], subjectId, topicIds: [topicId], boardIds: [boardId], type };
}

function generationGroups(input) {
  if (input.replacement) return [];
  if (!input.mockExam) return [input];
  if (!inPlatformScope()) throw ApiError.forbidden('Only Super Admins can generate mock exams');
  return (input.groups ?? []).map((group) => ({
    ...group,
    classId: input.classId,
    boardId: input.boardId,
  }));
}

async function validateGeneration(input, groups, user) {
  assertGenerationConfigured(input);
  for (const group of groups) assertGenerationConfigured(group);
  if (input.replacement) {
    const plan = await prepareMockQuestionReplacement(input.replacement, user);
    assertGenerationConfigured(plan.group);
    await validateQuestionCurriculum(curriculumFields(plan.group), user);
    return plan;
  }
  if (!input.mockExam) {
    await validateQuestionCurriculum(curriculumFields(input), user);
    return undefined;
  }
  if (input.individualPractice && input.material && input.autoCount) return;
  const draft = await prepareMockExamDraft(input.mockExam, user);
  if (groups.length === 0 && !input.subjectTopics) {
    const activeTopics = await Topic.distinct('subjectId', {
      subjectId: { $in: draft.subjectIds },
      isActive: true,
    });
    const covered = new Set(activeTopics.map(String));
    if (draft.subjectIds.some((id) => !covered.has(id))) {
      throw ApiError.badRequest(
        'Add at least one active topic to each subject before generating the mock exam.',
      );
    }
  }
  for (const type of new Set(groups.map((group) => group.type))) {
    await assertQuestionTypeEnabled(type);
  }
  for (const subjectId of draft.subjectIds) {
    const topicIds =
      input.subjectTopics?.find((entry) => entry.subjectId === subjectId)?.topicIds ??
      groups.filter((group) => group.subjectId === subjectId).map((group) => group.topicId);
    await assertTopicsUsable(topicIds, subjectId);
  }
  return draft;
}

async function loadMockCurriculum(input, draft, pending) {
  const selectedBySubject =
    input.subjectTopics &&
    new Map(input.subjectTopics.map(({ subjectId, topicIds }) => [subjectId, new Set(topicIds)]));
  const [schoolClass, board, subjects, topics, { enabledTypes }] = await Promise.all([
    SchoolClass.findOne({ _id: input.classId, isActive: true }).select('name code').lean(),
    Board.findOne({ _id: input.boardId, isActive: true }).select('name code').lean(),
    Subject.find({ _id: { $in: draft.subjectIds }, isActive: true })
      .select('name code')
      .lean(),
    Topic.find({
      subjectId: { $in: draft.subjectIds },
      isActive: true,
      ...(input.subjectTopics && {
        _id: { $in: input.subjectTopics.flatMap(({ topicIds }) => topicIds) },
      }),
    })
      .select('name subjectId')
      .lean(),
    getQuestionTypeSettings(),
  ]);
  if (!schoolClass || !board)
    throw ApiError.badRequest('The selected class or board is no longer available.');
  subjects.push(...pending.subjects);
  topics.push(...pending.topics);
  const curriculumSubjects = draft.subjectQuestionTargets.map(({ subjectId, count }) => {
    const subject = subjects.find(({ _id }) => String(_id) === subjectId);
    const selected = selectedBySubject?.get(subjectId);
    const active = topics.filter(
      (topic) =>
        String(topic.subjectId) === subjectId && (!selected || selected.has(String(topic._id))),
    );
    if (!subject || !active.length || (selected && active.length !== selected.size))
      throw ApiError.badRequest('The selected subject or topics are no longer available.');
    return {
      id: subjectId,
      name: subject.name,
      count,
      topics: active.map(({ _id, name }) => {
        const parent = pending.parents.get(String(_id));
        return { id: String(_id), name: parent ? parent.name + ' / ' + name : name };
      }),
    };
  });
  return {
    title: draft.title,
    difficulty: input.difficulty ?? 'medium',
    instructions: toPlainText(draft.description),
    class: schoolClass.name,
    board: board.name,
    subjects: curriculumSubjects,
    enabledTypes,
    diagramsAvailable: getGenerationAvailability().diagramEnabled,
    sections: draft.sections.map(({ title, instructions, questionLimit }, index) => ({
      index,
      title,
      instructions: toPlainText(instructions),
      ...(questionLimit != null && { questionLimit }),
    })),
  };
}

function validateMockComposition(generated, curriculum) {
  const expected = new Map(
    curriculum.subjects.map(({ id, count, topics }) => [
      id,
      { count, topics: new Set(topics.map((topic) => topic.id)) },
    ]),
  );
  const usedSections = new Map();
  for (const { subjectId, topicId, sectionIndex } of generated) {
    const subject = expected.get(subjectId);
    if (!subject) throw new Error('Generated mock paper contains an unrequested subject');
    if (!subject.topics.has(topicId))
      throw new Error('Generated mock paper uses a topic that was not selected for its subject');
    if (subject.count < 1)
      throw new Error('Generated mock paper exceeds a subject question target');
    subject.count -= 1;
    const used = (usedSections.get(sectionIndex) ?? 0) + 1;
    const { questionLimit } = curriculum.sections[sectionIndex];
    if (questionLimit != null && used > questionLimit) {
      throw new Error('Generated mock paper exceeds a section’s question limit');
    }
    usedSections.set(sectionIndex, used);
  }
  if ([...expected.values()].some(({ count }) => count !== 0))
    throw new Error('Generated mock paper leaves a subject question target incomplete');
  if (usedSections.size !== curriculum.sections.length)
    throw new Error('Generated mock paper leaves a section without questions');
}

export async function enqueueQuestionGeneration(input, user) {
  const groups = generationGroups(input);
  const { requestId } = input;
  const jobId = authorJobId(user.id, requestId);
  const requestHash = sha256(JSON.stringify(input));
  const queue = questionGenerationQueue();
  const id = receiptId(jobId);
  const receipt = await findGenerationReceipt(id);
  let existingHash = receipt?.requestHash ?? (await queue.get(jobId))?.data.requestHash;

  if (!existingHash) {
    const validation = await validateGeneration(
      input,
      groups,
      input.mockExam || input.replacement
        ? await loadAuthor(user.id, { individualPractice: input.individualPractice })
        : user,
    );
    const chargedOrganisation = quotaOrganisation(input, validation);
    const quota = input.individualPractice
      ? await reserveIndividualQuota(user.id, id, requestHash, questionCount(input))
      : chargedOrganisation &&
      (await reserveQuestionQuota(chargedOrganisation, id, requestHash, questionCount(input)));
    if (input.individualPractice && input.material) {
      const { material, ...settings } = input;
      const materialKey = 'ai-material:' + id + ':' + requestHash;
      await getRedis().set(materialKey, JSON.stringify(material), 'EX', 3600);
      input = { ...settings, materialKey };
    }
    await queue.add(
      'generate',
      { input, authorId: user.id, requestHash, ...(quota && { quota }) },
      {
        jobId,
        attempts: 2,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: RETAIN_JOB,
        removeOnFail: RETAIN_JOB,
      },
    );
    // BullMQ accepts duplicate job IDs without updating the first job's data.
    existingHash = (await queue.get(jobId))?.data.requestHash;
    if (existingHash && existingHash !== requestHash) await releaseQuestionQuota(quota);
  }

  if (existingHash !== requestHash) {
    throw ApiError.conflict('This request has already been used with different selections');
  }
  return { jobId: requestId };
}

export async function getQuestionGeneration(requestId, user) {
  const jobId = authorJobId(user.id, requestId);
  const receipt = await findGenerationReceipt(receiptId(jobId));
  if (receipt) return completedJob(requestId, receipt);

  const queue = questionGenerationQueue();
  const job = await queue.get(jobId);
  if (!job) throw ApiError.notFound('Generation request not found');
  const state = await job.getState();
  if (state === 'failed') {
    // The job may have recorded its failure stage after the first read.
    const { progress } = (await queue.get(jobId)) ?? job;
    return {
      jobId: requestId,
      status: 'failed',
      message:
        job.data.input.replacement && ['curriculum', 'save'].includes(progress?.stage)
          ? 'Could not replace the question. Refresh the paper before trying again.'
          : job.data.input.mockExam && progress?.stage === 'save'
            ? 'Could not save the mock exam and its questions.'
            : (FAILURES[progress?.stage] ?? FAILURES.save),
    };
  }
  if (state === 'completed') {
    // The commit may have landed between the receipt query and the queue read.
    const committed = await findGenerationReceipt(receiptId(jobId));
    return completedJob(requestId, committed);
  }
  const { stage, questionsWritten, diagramTotal, diagramsDone } = job.progress ?? {};
  const { input } = job.data;
  const questionTotal = questionCount(input);
  return {
    jobId: requestId,
    status: state === 'active' ? 'generating' : 'queued',
    stage: [
      'retrying',
      'preparing',
      'analysis',
      'text',
      'composition',
      'diagrams',
      'fallback',
      'saving',
    ].includes(stage)
      ? stage
      : undefined,
    progress: {
      questionTotal,
      questionsWritten: questionsWritten ?? 0,
      diagramTotal,
      diagramsDone,
    },
  };
}

function completedJob(jobId, receipt) {
  return {
    jobId,
    status: 'completed',
    questionIds: receipt.questionIds.map(String),
    ...(receipt.textFallbackCount && { textFallbackCount: receipt.textFallbackCount }),
    ...(Number.isInteger(receipt.diagramCount) && { diagramCount: receipt.diagramCount }),
    ...(receipt.mockExamId && { mockExamId: String(receipt.mockExamId) }),
  };
}

async function loadAuthor(id, { individualPractice = false } = {}) {
  if (inPlatformScope()) {
    if (individualPractice) {
      const user = await User.findById(id).select('role status').lean();
      if (user?.role === ROLES.INDIVIDUAL && user.status === USER_STATUS.ACTIVE) {
        return { id, role: ROLES.INDIVIDUAL };
      }
      throw ApiError.forbidden('This individual account can no longer generate mock papers');
    }
    if (await PlatformAdmin.exists({ _id: id })) return { id, role: ROLES.ADMIN };
  } else {
    const user = await User.findById(id).select('role status subjects').lean();
    if (
      user?.status === USER_STATUS.ACTIVE &&
      roleHasPermission(user.role, PERMISSIONS.QUESTION_WRITE)
    ) {
      return { id, role: user.role, subjects: (user.subjects ?? []).map(String) };
    }
  }
  throw ApiError.forbidden('This account can no longer write questions');
}

async function loadCurriculumLabels({ classId, subjectId, topicId, boardId }, parents) {
  const [schoolClass, subject, topic, board] = await Promise.all([
    SchoolClass.findOne({ _id: classId, isActive: true }).select('name code').lean(),
    Subject.findOne({ _id: subjectId, isActive: true }).select('name code').lean(),
    Topic.findOne({ _id: topicId, subjectId, isActive: true }).select('name parentId').lean(),
    Board.findOne({ _id: boardId, isActive: true }).select('name code').lean(),
  ]);
  if (!schoolClass || !subject || !topic || !board) {
    throw ApiError.badRequest('The selected curriculum is no longer available');
  }
  if (parents && topic.parentId) {
    const parent = await Topic.findOne({
      _id: topic.parentId,
      subjectId,
      parentId: null,
      isActive: true,
    })
      .select('name')
      .lean();
    if (!parent) throw ApiError.badRequest('Parent topic is unavailable');
    parents.set(topicId, parent);
    topic.name = parent.name + ' / ' + topic.name;
  }
  return Object.fromEntries(
    Object.entries({ class: schoolClass, subject, topic, board }).map(([key, item]) => [
      key,
      { name: item.name, code: item.code },
    ]),
  );
}

const plainHtml = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const optionKey = (index) => String.fromCharCode(97 + index);

function toQuestionPayload(item, curriculum, difficulty = 'medium') {
  const { type } = curriculum;
  let { correctAnswer } = item;
  let options;

  if (type === QUESTION_TYPES.TRUE_FALSE) {
    options = [
      { key: 'true', text: 'True' },
      { key: 'false', text: 'False' },
    ];
  } else if (type === QUESTION_TYPES.FILL_BLANK) {
    if (item.stem.split('____').length !== 2) throw new Error('Expected exactly one blank');
  } else {
    const distinct = new Set(item.options.map((option) => option.trim().toLowerCase()));
    if (distinct.size !== item.options.length)
      throw new Error('Generated choices must be distinct');
    options = item.options.map((text, index) => ({ key: optionKey(index), text: plainHtml(text) }));
    correctAnswer =
      type === QUESTION_TYPES.MCQ_SINGLE
        ? optionKey(correctAnswer - 1)
        : correctAnswer.map((position) => optionKey(position - 1));
  }

  return validateQuestionContent(
    createQuestionSchema.parse({
      ...curriculum,
      stem: plainHtml(item.stem),
      difficulty,
      options,
      correctAnswer,
      explanation: { html: plainHtml(item.explanation) },
    }),
  );
}

function academicName(value, min = 1) {
  const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (
    name.length < min ||
    name.length > 120 ||
    !/\p{L}/u.test(name) ||
    /[<>\p{C}@]|https?:\/\/|www\./iu.test(name)
  )
    throw new Error('Invalid academic label');
  return name;
}

async function detectStudyPlan(material, count, authorId, pending) {
  if (!inPlatformScope()) throw ApiError.forbidden();
  const { subjects, topics } = await getPlatformCurriculum();
  const children = new Map();
  for (const topic of topics) {
    if (!topic.parentId) continue;
    const id = String(topic.parentId);
    if (!children.has(id)) children.set(id, []);
    children.get(id).push(topic.name);
  }
  const catalog = subjects.map((s) => ({
    subject: s.name,
    topics: topics
      .filter((t) => !t.parentId && String(t.subjectId) === String(s._id))
      .map((t) => ({ name: t.name, subtopics: children.get(String(t._id)) ?? [] })),
  }));
  const matches = await identifyStudyTopics(material, catalog, count);
  const byName = new Map(subjects.map((s) => [subjectNameKey(s.name), s]));
  const byCode = new Map(subjects.map((s) => [subjectNameKey(s.code), s]));
  const byTopic = new Map(topics.map((t) => [t.subjectId + ':' + subjectNameKey(t.name), t]));
  function resolveTopic(subjectId, label, parent) {
    const parentId = parent ? String(parent._id) : '';
    let name = academicName(label);
    // The bank requires unique names across both levels within a subject.
    for (let attempt = 0; attempt < 3; attempt++) {
      const key = subjectId + ':' + subjectNameKey(name);
      const existing = byTopic.get(key);
      if (!existing) {
        const topic = {
          _id: new Types.ObjectId(),
          name,
          subjectId,
          createdBy: authorId,
          ...(parentId && { parentId }),
        };
        byTopic.set(key, topic);
        pending.topics.push(topic);
        return topic;
      }
      if (String(existing.parentId ?? '') === parentId) return existing;
      const suffix =
        attempt === 0
          ? parent
            ? parent.name.slice(0, 55)
            : 'Topic'
          : sha256(parentId + label).slice(0, 8);
      name = academicName(label).slice(0, 117 - suffix.length) + ' (' + suffix + ')';
    }
    throw new Error('Conflicting curriculum names');
  }
  const plan = new Map();
  const ranked = new Map();
  for (const match of matches) {
    const name = academicName(match.subject, 2);
    const nameKey = subjectNameKey(name);
    let subject = byName.get(nameKey) ?? byCode.get(nameKey);
    if (!subject) {
      const code = 'AI-' + sha256(nameKey).slice(0, 14).toUpperCase();
      subject = { _id: new Types.ObjectId(), name, nameKey, code };
      byName.set(nameKey, subject);
      pending.subjects.push(subject);
    }
    const subjectId = String(subject._id);
    const topic = resolveTopic(subjectId, match.topic);
    const child = resolveTopic(subjectId, match.subtopic, topic);
    pending.parents.set(String(child._id), topic);
    ranked.set(String(child._id), subjectId);
  }
  if (!ranked.size) return null;
  let rank = 0;
  for (const [topicId, subjectId] of ranked) {
    const entry = plan.get(subjectId) ?? { subjectId, topicIds: [], count: 0 };
    entry.topicIds.push(topicId);
    entry.count += Math.floor(count / ranked.size) + Number(rank++ < count % ranked.size);
    plan.set(subjectId, entry);
  }
  return [...plan.values()];
}

async function saveStudyCatalog(pending) {
  for (const subject of pending.subjects) {
    const existing = await Subject.findOne({ name: subjectNameMatch(subject.name) }).setOptions({
      includeDeleted: true,
    });
    if (existing) throw new Error('Subject archived or catalog changed during generation');
    await Subject.create(subject);
  }
  for (const topic of pending.topics) {
    const existing = await Topic.findOne({
      subjectId: topic.subjectId,
      name: subjectNameMatch(topic.name),
    }).setOptions({ includeDeleted: true });
    if (existing) throw new Error('Topic archived or catalog changed during generation');
    await Topic.create(topic);
  }
}

export async function processQuestionGeneration(job) {
  const { input, authorId, requestHash } = job.data;
  let { quota } = job.data;
  const id = receiptId(authorJobId(authorId, input.requestId));
  const existing = await findGenerationReceipt(id);
  if (existing) return existing.questionIds.map(String);

  let groups = generationGroups(input);
  const uploaded = [];
  let retrying = false;
  let phase = 'curriculum';
  let saving = false;
  let questionIds;
  try {
    await job.updateProgress({ stage: 'preparing' });
    const author = await loadAuthor(authorId, { individualPractice: input.individualPractice });
    if (input.individualPractice) {
      phase = 'quota';
      if (quota) await renewQuestionQuota(quota);
      else quota = await reserveIndividualQuota(authorId, id, requestHash, questionCount(input));
    }
    let material;
    const pending = { subjects: [], topics: [], parents: new Map() };
    if (input.individualPractice && input.materialKey) {
      phase = 'material';
      const saved = await getRedis().get(input.materialKey);
      if (!saved) throw new Error('Study material expired');
      material = await studyContent(JSON.parse(saved));
      if (input.autoCount) {
        phase = 'analysis';
        await job.updateProgress({ stage: phase });
        const plan = await detectStudyPlan(material, input.autoCount, authorId, pending);
        if (!plan) {
          phase = 'unmatched';
          throw new Error('No academic topics detected');
        }
        input.subjectTopics = plan.map(({ subjectId, topicIds }) => ({ subjectId, topicIds }));
        input.mockExam.subjectIds = plan.map(({ subjectId }) => subjectId);
        input.mockExam.subjectQuestionTargets = plan.map(({ subjectId, count }) => ({
          subjectId,
          count,
        }));
      }
    }
    phase = 'curriculum';
    // New IDs become queryable only inside the final transaction.
    const validation = pending.topics.length
      ? { ...input.mockExam, sections: input.mockExam.initialPaper.sections }
      : await validateGeneration(input, groups, author);
    const chargedOrganisation = quotaOrganisation(input, validation);
    phase = 'quota';
    if (quota && !input.individualPractice) await renewQuestionQuota(quota);
    else if (!quota && chargedOrganisation) {
      // Jobs queued by an older server still need admission before any provider call.
      quota = await reserveQuestionQuota(
        chargedOrganisation,
        id,
        requestHash,
        questionCount(input),
      );
    }
    const replacement = input.replacement ? validation : undefined;
    const draft = input.mockExam ? validation : undefined;
    if (replacement) groups = [replacement.group];
    const questions = [];
    const planned = [];
    if (draft && groups.length === 0) {
      const curriculum = await loadMockCurriculum(input, draft, pending);
      if (input.autoCount) curriculum.automatic = true;
      phase = 'provider';
      await job.updateProgress({ stage: 'text' });
      if (material) curriculum.diagramsAvailable = false;
      phase = 'provider';
      const generated = await generateMockPaperText(curriculum, material);
      if (!generated) {
        phase = 'coverage';
        throw new Error('Insufficient study material');
      }
      phase = 'composition';
      await job.updateProgress({ stage: 'composition', questionsWritten: generated.length });
      validateMockComposition(generated, curriculum);
      phase = 'provider';
      groups = generated.map(({ type, subjectId, topicId, sectionIndex, diagram }) => ({
        type,
        subjectId,
        topicId,
        sectionIndex,
        includeDiagram: Boolean(diagram),
        difficulty: input.difficulty ?? 'medium',
        classId: input.classId,
        boardId: input.boardId,
      }));
      planned.push(...generated.map((item, index) => ({ item, group: groups[index] })));
    } else {
      for (const group of groups) {
        phase = 'curriculum';
        const labels = await loadCurriculumLabels(
          group,
          draft || replacement ? null : pending.parents,
        );
        phase = 'provider';
        await job.updateProgress({ stage: 'text', questionsWritten: planned.length });
        const generated = await generateQuestionText(group, labels);
        if (generated.length !== group.quantity)
          throw new Error('Generated group size is incorrect');
        planned.push(...generated.map((item) => ({ item, group, labels })));
      }
    }
    const diagramTotal = planned.filter(({ group }) => group.includeDiagram).length;
    let diagramsDone = 0;
    for (const { item, group, labels } of planned) {
      phase = 'provider';
      let question = toQuestionPayload(item, curriculumFields(group), group.difficulty);
      const parent = pending.parents.get(group.topicId);

      if (
        group.previousStem &&
        group.previousStem.toLowerCase() === question.stemText.toLowerCase()
      ) {
        throw new Error('Generated replacement repeats the original stem');
      }
      if (group.includeDiagram) {
        await job.updateProgress({
          stage: 'diagrams',
          questionsWritten: planned.length,
          diagramTotal,
          diagramsDone,
        });
        phase = 'diagram';
        const prompt = item.diagram?.prompt ?? item.diagramPrompt;
        let buffer;
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            buffer = await generateQuestionDiagram(prompt);
            break;
          } catch (error) {
            if (!(error instanceof GenerationProviderError) || draft || replacement) throw error;
            log.warn(
              { jobId: job.id, attempt, reason: error.message },
              'Diagram generation failed',
            );
            if (error.status && error.status < 500 && error.status !== 408) break;
          }
        }
        if (!buffer) {
          phase = 'fallback';
          await job.updateProgress({
            stage: 'fallback',
            questionsWritten: planned.length,
            diagramTotal,
            diagramsDone,
          });
          const [standalone] = await generateQuestionText(
            { ...group, quantity: 1, includeDiagram: false },
            {
              ...labels,
              avoidStems: [
                ...planned.map(({ item }) => item.stem),
                ...questions.map(({ question }) => question.stemText),
              ],
            },
          );
          question = toQuestionPayload(standalone, curriculumFields(group), group.difficulty);
        } else {
          phase = 'upload';
          const upload = { subjectId: group.subjectId, id: randomBytes(12).toString('hex') };
          // Keep the key even if the client loses the response to a successful PUT.
          uploaded.push(upload);
          const media = await saveImage(buffer, { ...upload, fileName: 'generated-diagram' });
          question.media = [
            mediaItemSchema.parse({ ...media, alt: item.diagram?.alt ?? item.diagramAlt }),
          ];
          assertMediaReferences(question.media);
          diagramsDone += 1;
        }
      }
      if (parent) question.topicIds.push(String(parent._id));
      questions.push({ question, sectionIndex: group.sectionIndex });
    }

    phase = 'save';
    await job.updateProgress({
      stage: 'saving',
      questionsWritten: planned.length,
      diagramTotal,
      diagramsDone,
    });
    questionIds = questions.map(() => new Types.ObjectId());
    saving = true;
    const result = await transaction(async (session) => {
      const receipt = await findGenerationReceipt(id, session);
      if (receipt) return receipt.questionIds.map(String);
      phase = 'curriculum';
      const current = await loadAuthor(authorId, { individualPractice: input.individualPractice });
      if (pending.topics.length) await saveStudyCatalog(pending);
      if (pending.parents.size) {
        const parents = [...new Set([...pending.parents.values()].map((row) => String(row._id)))];
        await assertTopicsUsable(parents);
      }
      let preparedDraft;
      if (replacement) {
        await validateQuestionCurriculum(curriculumFields(replacement.group), current);
      } else {
        preparedDraft = await validateGeneration(input, groups, current);
      }
      phase = 'quota';
      await consumeQuestionQuota(
        quota,
        input.mockExam || replacement ? 'mock_exam' : 'question_bank',
      );
      phase = 'save';
      const entries = questions.map(({ question }, index) => ({
        ...question,
        createdBy: authorId,
        aiGenerated: true,
        _id: questionIds[index],
      }));
      const catalog=await curriculumCatalog(entries);
 for(const entry of entries) Object.assign(entry, resolvePath(entry,catalog));
      await questionBankForScope().insertMany(entries);
      const questionIdsBySection = preparedDraft?.sections.map(() => []);
      questions.forEach(({ sectionIndex }, index) => {
        if (questionIdsBySection) questionIdsBySection[sectionIndex].push(questionIds[index]);
      });
      let mockExamId;
      if (replacement) {
        mockExamId = await replaceMockQuestion(
          input.replacement,
          current,
          questionIds[0],
          entries[0],
          replacement.originalUpdatedAt,
        );
      } else if (preparedDraft) {
        const mockExam = await insertMockExamDraft(
          {
            ...preparedDraft,
            ...(quota && !input.individualPractice && { generationOrganisationId: quota.organisationId }),
            ...(input.individualPractice && { ownerId: current.id }),
          },
          current,
          questionIdsBySection,
        );
        mockExamId = input.individualPractice
          ? await publishIndividualPracticeMock(mockExam, current, entries)
          : mockExam.id;
      }
      await saveGenerationReceipt(
        id,
        requestHash,
        questionIds,
        mockExamId,
        diagramsDone,
        Boolean(quota),
        diagramTotal - diagramsDone,
      );
      return questionIds.map(String);
    });
    if (result[0] !== String(questionIds[0])) await discardUploads(uploaded);
    return result;
  } catch (error) {
    let releaseQuota = !saving;
    if (saving) {
      // Reconcile a competing worker or an ambiguous commit before touching its media.
      const receipt = await findGenerationReceipt(id).catch((readError) => {
        log.error({ err: readError, jobId: job.id }, 'Could not verify question generation commit');
        return undefined;
      });
      if (receipt) {
        const ids = receipt.questionIds.map(String);
        if (ids[0] !== String(questionIds[0])) await discardUploads(uploaded);
        return ids;
      }
      const uncertainCommit = error.hasErrorLabel?.('UnknownTransactionCommitResult');
      if (uncertainCommit) phase = 'unconfirmed';
      else if (receipt === null) {
        releaseQuota = true;
        await discardUploads(uploaded);
      }
      if (error.isOperational && phase !== 'quota') phase = 'curriculum';
    } else {
      await discardUploads(uploaded);
    }
    if (!saving && error instanceof GenerationProviderError) {
      if (['refusal', 'content_policy_violation', 'moderation_blocked'].includes(error.code))
        phase = 'refused';
      else if (
        [401, 403, 404].includes(error.status) ||
        ['insufficient_quota', 'billing_hard_limit_reached'].includes(error.code)
      )
        phase = 'configuration';
      else if (!error.status || [408, 429].includes(error.status) || error.status >= 500) {
        retrying = job.attemptsMade + 1 < job.opts?.attempts;
        if (error.status || error.cause) phase = 'unavailable';
      }
    } else if (!saving && phase === 'composition') {
      retrying = job.attemptsMade + 1 < job.opts?.attempts;
    }
    if (retrying) {
      // Keep the original reservation and source material for the same BullMQ job.
      await job.updateProgress({ stage: 'retrying' }).catch(() => {});
      throw error;
    }
    if (releaseQuota)
      await releaseQuestionQuota(quota).catch((releaseError) => {
        log.error({ err: releaseError, jobId: job.id }, 'Could not release question quota');
      });
    await job.updateProgress({ stage: phase }).catch(() => {});
    if (job.attemptsMade + 1 < job.opts?.attempts)
      throw Object.assign(new UnrecoverableError(error.message), { cause: error });
    throw error;
  } finally {
    if (!retrying && input.individualPractice && input.materialKey)
      await getRedis()
        .del(input.materialKey)
        .catch(() => {});
  }
}

async function publishIndividualPracticeMock(mockExam, individual, questions) {
  const subjectSnapshots = await loadQuestionSubjectSnapshots(questions);
  const { sections, paper, answerKey, totalMarks } = buildMockSnapshot(
    mockExam,
    questions,
    subjectSnapshots,
  );
  const version = 1;
  const publishedAt = new Date();

  await MockExamSnapshot.create({
    mockExamId: mockExam._id,
    version,
    markingScheme: mockExam.markingScheme,
    sections,
    paper,
    answerKey,
    totalMarks,
    durationMinutes: mockExam.durationMinutes,
    settings: toMockSettings(mockExam.settings.toObject()),
    publishedBy: individual.id,
  });

  mockExam.status = EXAM_STATUS.PUBLISHED;
  mockExam.snapshotVersion = version;
  mockExam.totalMarks = totalMarks;
  mockExam.publishedAt = publishedAt;
  mockExam.updatedBy = individual.id;
  await mockExam.save();
  await MockExamEnrolment.create({ mockExamId: mockExam._id, studentId: individual.id });

  return mockExam.id;
}

async function discardUploads(uploads) {
  for (const upload of uploads) {
    await deleteGeneratedImage(upload).catch((error) => {
      log.error({ err: error, ...upload }, 'Could not remove unused generated diagram');
    });
  }
}
