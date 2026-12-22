import { reviews } from './review.js';
import { learningAdvice } from '#modules/questions/question-generation.openai.js';
import { batchComparison, discrimination } from './metrics.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Topic } from '#modules/topics/topic.model.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '#middlewares/authenticate.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { objectIdSchema as id } from '#utils/validators.js';
import { User } from '#modules/users/user.model.js';
import { Batch } from '#modules/batches/batch.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Result } from '#modules/reports/result.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Performance, dashboardRows, LearningAttempt } from './performance.js';
import { defaults, attempts, report, recommend, groups, metrics } from './metrics.js';

export const learningRouter = Router();
learningRouter.use(authenticate);
export const learningFilters = z.object({
  studentId: id.optional(),
  classId: id.optional(),
  batchId: id.optional(),
  subjectId: id.optional(),
  topicId: id.optional(),
  subtopicId: id.optional(),
  paperId: id.optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  paperKind: z.enum(['exam', 'mock_exam']).default('exam'),
  mode: z.enum(['first', 'latest', 'all']).default('first'),
  days: z.coerce.number().int().min(0).max(3650).default(90),
  count: z.coerce.number().int().min(1).max(500).default(20),
});
const deny = () => {
  throw ApiError.forbidden('Learning report unavailable for this account');
};
async function learning(req, res) {
  const release = req.organisation?.learningRelease ?? 3;
  if (
    release < 2 ||
    (release < 3 && ['/review', '/recommended-blueprint'].includes(req.path)) ||
    (release < 4 && req.path === '/advice')
  )
    deny();
  const user = req.user;
  const self = ['student', 'individual'].includes(user.role);
  const teacher = user.role === 'teacher';
  if (!self && !teacher && user.role !== 'admin') deny();
  if (self && req.path !== '/me/learning') deny();
  const key = {
    students: 'studentId',
    classes: 'classId',
    batches: 'batchId',
    questions: 'sourceQuestionId',
  }[req.path.split('/')[1]];
  const input = learningFilters
    .extend({ sourceQuestionId: id.optional() })
    .safeParse({ ...req.query, ...req.body, ...(key && { [key]: req.params.id }) });
  if (req.path === '/me/learning' && !self) deny();
  if (!input.success) throw ApiError.badRequest('Invalid analytics filters');
  const { days, mode, count, batchId, classId, ...match } = input.data;
  if (batchId) match.batchIds = batchId;
  if (classId) match.classIds = classId;
  if (days) match.submittedAt = { $gte: new Date(Date.now() - days * 86400000) };
  if (self) {
    match.studentId = user.id;
    match.attemptId = {
      $in: await Result.distinct('attemptId', { studentId: user.id, isPublished: true }),
    };
  }
  if (teacher) {
    const account = await User.findById(user.id).select('teacherBatchIds subjects').lean();
    if (!account || (batchId && !account.teacherBatchIds?.some((v) => String(v) === batchId)))
      deny();
    match.$and = [
      { batchIds: { $in: account.teacherBatchIds ?? [] } },
      { subjectId: { $in: account.subjects ?? [] } },
    ];
  }
  if (req.path === '/scopes') {
    const filter = {
      paperKind: match.paperKind,
      ...(match.submittedAt && { submittedAt: match.submittedAt }),
      ...(teacher && match.$and[0]),
    };
    const ids = await LearningAttempt.distinct('batchIds', filter);
    const batches = await Batch.find({
      _id: {
        $in: ids.filter(
          (id) => !teacher || match.$and[0].batchIds.$in.some((b) => String(b) === String(id)),
        ),
      },
    })
      .select('name')
      .sort({ name: 1 });
    return sendSuccess(res, { batches });
  }
  const quality = req.path.endsWith('/quality');
  if (quality) {
    const rows = attempts(
      await Performance.find(match).select('+optionsSelected').lean(),
      mode,
    ).filter((r) => r.outcome !== 'excluded');
    const choices = new Map();
    for (const row of rows)
      for (const option of row.optionsSelected ?? []) {
        const item = choices.get(option) ?? { option, total: 0, incorrect: 0 };
        item.total++;
        if (row.outcome === 'incorrect') item.incorrect++;
        choices.set(option, item);
      }
    const stats = metrics(rows),
      students = groups(rows, (r) => r.studentId).size;
    return sendSuccess(res, {
      ...stats,
      students,
      discrimination: discrimination(rows),
      review: students >= 30 && stats.correctResponseRate < 20,
      choices: [...choices.values()].sort((a, b) => b.incorrect - a.incorrect),
    });
  }
  const rows = await dashboardRows(match, mode);
  const thresholds = { ...defaults, ...req.organisation?.learningThresholds };
  const result = report(rows, thresholds);
  const group = !match.studentId;
  const candidates = result.curriculum.filter((r) => r.level === 'topic');
  if (req.path === '/advice') {
    const evidence = candidates.slice(0, 12).map((r) => ({
      accuracy: group ? r.meanAccuracy : r.accuracy,
      completion: r.attemptRate,
      assessment: group ? r.priority : r.classification,
    }));
    const advice = await learningAdvice(evidence);
    if (!advice) throw ApiError.unprocessable('AI recommendations are not configured.');
    return sendSuccess(
      res,
      evidence.map((item, i) => ({
        ...item,
        name: candidates[i].topicName,
        action: advice.actions[i] ?? 'reassess',
      })),
    );
  }
  if (release >= 3) await reviews({ req, rows, match, topics: candidates, self });
  if (self) {
    result.coverage = candidates.map((topic) => ({
      topicId: topic.topicId,
      topicName: topic.topicName,
      assessed: topic.totalQuestions,
      status: topic.distinctQuestionsAttempted < thresholds.minQuestions ? 'limited' : 'assessed',
    }));
  }
  if (req.path === '/curriculum-coverage') {
    const filter = { isActive: true };
    if (teacher) filter.subjectId = { $in: match.$and[1].subjectId.$in };
    const inventory = await questionBankForScope().aggregate([
      { $match: filter },
      { $group: { _id: '$primaryTopicId', count: { $sum: 1 } } },
    ]);
    const topics = await Topic.find({
      parentId: null,
      ...(teacher && { subjectId: filter.subjectId }),
      isActive: true,
    }).lean();
    result.coverage = [];
    for (const t of topics) {
      if (
        (match.subjectId && String(t.subjectId) !== match.subjectId) ||
        (match.topicId && String(t._id) !== match.topicId)
      )
        continue;
      const r = candidates.find((r) => String(r.topicId) === String(t._id));
      const available = inventory.find((v) => String(v._id) === String(t._id))?.count ?? 0;
      result.coverage.push({
        topicId: t._id,
        topicName: t.name,
        available,
        assessed: r?.totalQuestions ?? 0,
        status: !r ? 'untested' : r.distinctQuestionsAttempted < 10 ? 'limited' : 'assessed',
      });
    }
  }
  if (req.path === '/curriculum-coverage') return sendSuccess(res, { coverage: result.coverage });
  const targets = self ? [] : recommend(candidates, count, group);
  if (req.path === '/recommended-blueprint') return sendSuccess(res, { targets });
  const unique = (fn) => [...new Set(rows.flatMap(fn).map(String))];
  const fields = async (Model, ids, label) =>
    ids.length
      ? (
          await Model.find({ _id: { $in: ids } })
            .select(label)
            .lean()
        ).map((r) => ({ id: r._id, name: r[label] }))
      : [];
  const [students, batches, classes, papers] = await Promise.all([
    self
      ? []
      : fields(
          User,
          unique((r) => r.studentId),
          'fullName',
        ),
    self
      ? []
      : fields(
          Batch,
          unique((r) => r.batchIds).filter(
            (v) => !teacher || match.$and[0].batchIds.$in.some((x) => String(x) === v),
          ),
          'name',
        ),
    self
      ? []
      : fields(
          SchoolClass,
          unique((r) => r.classIds),
          'name',
        ),
    fields(
      match.paperKind === 'exam' ? Exam : MockExam,
      unique((r) => r.paperId),
      'title',
    ),
  ]);
  return sendSuccess(res, {
    ...result,
    release,
    comparison: group ? batchComparison(rows, batches) : [],
    targets,
    students,
    batches,
    classes,
    papers,
    group,
    history: match.studentId
      ? rows.map((r) => ({
          questionId: r.sourceQuestionId,
          paperId: r.paperId,
          topicName: r.topicName,
          subtopicName: r.subtopicName,
          difficulty: r.difficulty,
          outcome: r.outcome,
          date: r.submittedAt,
        }))
      : [],
  });
}
learningRouter.get(
  [
    '/me/learning',
    '/students/:id/learning',
    '/students/:id/progress',
    '/students/:id/weaknesses',
    '/batches/:id/learning',
    '/classes/:id/learning',
    '/heatmap',
    '/scopes',
    '/questions/:id/quality',
    '/curriculum-coverage',
  ],
  learning,
);
learningRouter.post(['/recommended-blueprint', '/review', '/advice'], learning);
