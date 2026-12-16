import { assertCoverage } from '#modules/exams/blueprint.js';
import { curriculumCatalog, resolvePath } from '#modules/questions/curriculum.js';
import { PaperQuestionSnapshot } from '#modules/exams/paper-question-snapshot.model.js';
import { inPlatformScope, withPlatformScope } from '#modules/organisations/platform-scope.js';
import { PlatformQuestion, questionBankForScope } from '#modules/questions/question.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { ApiError } from '#utils/api-error.js';
import { EXAM_STATUS } from '#config/constants.js';

export const PAPER_QUESTION_FIELDS =
  'type stem stemText media options optionsInImage difficulty primaryTopicId primarySubtopicId topicIds subjectId classIds boardIds isActive tags';

/** Resolve immutable subject labels for local and copied global-bank questions. */
export async function loadQuestionSubjectSnapshots(questions) {
  const subjectIdOf = (question) => String(question.subjectId?._id ?? question.subjectId ?? '');
  const localIds = [
    ...new Set(questions.filter((q) => q.source !== 'global').map(subjectIdOf)),
  ].filter(Boolean);
  const globalIds = [
    ...new Set(questions.filter((q) => q.source === 'global').map(subjectIdOf)),
  ].filter(Boolean);
  const [localSubjects, globalSubjects] = await Promise.all([
    localIds.length
      ? Subject.find({ _id: { $in: localIds } })
          .select('code name isActive')
          .lean()
      : [],
    globalIds.length
      ? withPlatformScope(() =>
          Subject.find({ _id: { $in: globalIds } })
            .select('code name isActive')
            .lean()
            .exec(),
        )
      : [],
  ]);
  const snapshots = new Map();
  for (const subject of localSubjects) snapshots.set(`local:${subject.id ?? subject._id}`, subject);
  for (const subject of globalSubjects)
    snapshots.set(`global:${subject.id ?? subject._id}`, subject);
  for (const global of [false, true]) {
    const rows = questions.filter((q) => (q.source === 'global') === global);
    if (!rows.length) continue;
    const catalog = global
      ? await withPlatformScope(() => curriculumCatalog(rows))
      : await curriculumCatalog(rows);
    for (const q of rows) {
      const subject = snapshots.get((global ? 'global:' : 'local:') + subjectIdOf(q));
      if (!subject?.isActive) throw ApiError.unprocessable('Choose an active subject.');
      const path = resolvePath(q, catalog);
      snapshots.set('path:' + q._id, {
        sourceQuestionId: q.sourceQuestionId ?? q._id,
        curriculumSource: global || inPlatformScope() ? 'global' : 'organisation',
        topicId: path.primaryTopicId,
        topicName: catalog.get(path.primaryTopicId).name,
        subtopicId: path.primarySubtopicId,
        subtopicName: catalog.get(path.primarySubtopicId)?.name,
        difficulty: q.difficulty,
      });
    }
  }
  return snapshots;
}

export function questionSubjectSnapshot(question, snapshots) {
  const subjectId = question.subjectId?._id ?? question.subjectId;
  if (!subjectId) return {};
  const source = question.source === 'global' ? 'global' : 'local';
  const subject = snapshots.get(`${source}:${String(subjectId)}`);
  return {
    subjectId,
    ...snapshots.get('path:' + question._id),
    ...(subject?.name ? { subjectName: subject.name } : {}),
    ...(subject?.code ? { subjectCode: subject.code } : {}),
  };
}

export async function curriculumReadiness(paper, questions, readiness) {
  if (paper.status !== EXAM_STATUS.DRAFT || !questions.length) return readiness;

  const check = {
    code: 'CURRICULUM_READY',
    label: 'Question classifications and blueprint targets are valid',
    passed: true,
  };
  try {
    const snapshots = await loadQuestionSubjectSnapshots(questions);
    assertCoverage(
      paper,
      questions.map((question) => ({
        questionId: question._id,
        ...questionSubjectSnapshot(question, snapshots),
      })),
    );
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    check.passed = false;
    check.label = error.message;
  }

  return {
    ...readiness,
    ready: readiness.ready && check.passed,
    checks: [...readiness.checks, check],
  };
}

export async function publishedPaperForExport(exam, Snapshot, idField) {
  if (exam.status === EXAM_STATUS.DRAFT || !exam.snapshotVersion) return null;

  const snapshot = await Snapshot.findOne({
    [idField]: exam._id,
    version: exam.snapshotVersion,
  })
    .select('sections paper totalMarks durationMinutes')
    .lean();
  if (!snapshot) throw ApiError.notFound('The published paper could not be found');

  return {
    title: exam.title,
    description: exam.description,
    printHeader: exam.toJSON().printHeader ?? null,
    durationMinutes: snapshot.durationMinutes,
    totalMarks: snapshot.totalMarks,
    sections: snapshot.sections.map((section) => ({
      id: section.sectionId,
      title: section.title,
      instructions: section.instructions,
      questions: snapshot.paper
        .filter((question) => String(question.sectionId) === String(section.sectionId))
        .map((question) => ({
          effectiveMarks: question.marks,
          effectiveNegativeMarks: question.negativeMarks,
          question,
        })),
    })),
  };
}

function paperFilter(paper) {
  return {
    paperKind: paper.constructor.modelName === 'MockExam' ? 'mock_exam' : 'exam',
    paperId: paper._id,
  };
}

export async function paperQuestions(paper, { full = false, answers = false } = {}) {
  if (!paper.questions.length) return [];

  const localIds = paper.questions
    .filter((entry) => !entry.globalQuestionId)
    .map((entry) => entry.questionId);
  const copyIds = paper.questions
    .filter((entry) => entry.globalQuestionId)
    .map((entry) => entry.questionId);
  const fields = full || answers ? PAPER_QUESTION_FIELDS : 'subjectId classIds boardIds isActive';
  const privateQuery = questionBankForScope()
    .find({ _id: { $in: localIds } })
    .select(fields);
  if (full) privateQuery.populate('subjectId', 'code name');
  if (answers) privateQuery.select('+correctAnswer +explanation');

  const copyQuery = PaperQuestionSnapshot.find({
    ...paperFilter(paper),
    _id: { $in: copyIds },
  }).lean();
  if (answers) copyQuery.select('+correctAnswer +explanation');
  const [privateQuestions, copies] = await Promise.all([
    localIds.length ? privateQuery : [],
    copyIds.length ? copyQuery : [],
  ]);

  return [
    ...privateQuestions,
    ...copies.map((copy) => {
      const id = String(copy._id);
      const publicContent = {
        ...copy.content,
        sourceQuestionId: copy.sourceQuestionId,
        id,
        isActive: true,
        source: 'global',
      };
      return {
        ...publicContent,
        _id: copy._id,
        correctAnswer: copy.correctAnswer,
        explanation: copy.explanation,
        toJSON: () => publicContent,
      };
    }),
  ];
}

export async function saveGlobalCopies(paper, entries, assertBoardMatch) {
  const ids = entries.filter((entry) => entry.source === 'global').map((entry) => entry.questionId);
  if (!ids.length && !paper.questions.some((entry) => entry.globalQuestionId)) return new Map();
  if (inPlatformScope()) throw ApiError.badRequest('Platform papers use their own question bank');

  const filter = paperFilter(paper);
  const existing = await PaperQuestionSnapshot.find(filter)
    .select('sourceQuestionId content.boardIds')
    .lean();
  await assertBoardMatch?.(
    existing
      .filter((copy) => ids.includes(String(copy.sourceQuestionId)))
      .map((copy) => ({
        _id: copy.sourceQuestionId,
        boardIds: copy.content.boardIds,
        source: 'global',
      })),
  );
  const copies = new Map(existing.map((copy) => [String(copy.sourceQuestionId), copy._id]));
  const newIds = ids.filter((id) => !copies.has(id));

  if (newIds.length) {
    const questions = await withPlatformScope(async () =>
      PlatformQuestion.find({ _id: { $in: newIds }, isActive: true })
        .select(PAPER_QUESTION_FIELDS + ' +correctAnswer +explanation')
        .lean(),
    );
    if (questions.length !== newIds.length) {
      const found = new Set(questions.map((question) => String(question._id)));
      throw ApiError.badRequest('Some Global questions are no longer available', {
        code: 'INVALID_QUESTIONS',
        details: { missing: newIds.filter((id) => !found.has(id)) },
      });
    }
    await assertBoardMatch?.(questions.map((question) => ({ ...question, source: 'global' })));
    const created = await PaperQuestionSnapshot.insertMany(
      questions.map((question) => {
        const { _id, correctAnswer, explanation, ...content } = question;
        return { ...filter, sourceQuestionId: _id, content, correctAnswer, explanation };
      }),
    );
    for (const copy of created) copies.set(String(copy.sourceQuestionId), copy._id);
  }

  await PaperQuestionSnapshot.deleteMany({ ...filter, sourceQuestionId: { $nin: ids } });
  return copies;
}

export function purgePaperQuestionSnapshots(paper) {
  return PaperQuestionSnapshot.deleteMany(paperFilter(paper));
}

export function assertPaperUnchanged(original, current) {
  if (original.__v !== current.__v || +original.updatedAt !== +current.updatedAt) {
    throw ApiError.conflict('The draft changed while it was being published. Retry publishing.', {
      code: 'PAPER_CHANGED',
    });
  }
}
