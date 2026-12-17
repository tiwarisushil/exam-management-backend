import { categoryAdmin } from './exam-categories.js';
import { publicCatalog } from './public-catalog.js';
import { bundleAdmin, bundleLearner } from './bundle.routes.js';
import { individualInsights } from '#modules/insights/insights.routes.js';
import { learningRouter } from '#modules/learning/learning.routes.js';
import { json, Router } from 'express';
import { z } from 'zod';

import { ROLES } from '#config/constants.js';
import { authenticate } from '#middlewares/authenticate.js';
import {
  authLimiter,
  contentLimiter,
  questionGenerationLimiter,
} from '#middlewares/rate-limiter.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { PERMISSIONS, permissionsForRole, roleHasPermission } from '#config/permissions.js';
import { curriculumMetricsRouter } from '#modules/admin/admin.routes.js';
import { PaperQuestionSnapshot } from '#modules/exams/paper-question-snapshot.model.js';
import { attemptRouter } from '#modules/attempts/attempt.routes.js';
import * as auth from '#modules/auth/auth.controller.js';
import { sessionRoutes } from '#modules/auth/auth.routes.js';
import { startSession } from '#modules/auth/auth.service.js';
import { boardRouter } from '#modules/boards/board.routes.js';
import { classRouter } from '#modules/classes/class.routes.js';
import {
  academicProfileFields,
  getPlatformCurriculum,
  validateAcademicOptions,
} from './individual-curriculum.js';
import { finishGoogleLogin, startGoogleLogin } from './individual-google.js';
import { consumeIndividualOtp, issueIndividualOtp } from './individual-otp.js';
import {
  aiPracticeSchema,
  generateAiPractice,
  getIndividualAiPracticeJob,
  individualAiPracticeStatus,
  generatePractice,
  practiceSchema,
  previewPractice,
} from './individual-practice.service.js';
import { generationParamsSchema } from '#modules/questions/question-generation.validation.js';
import { mediaRouter } from '#modules/media/media.routes.js';
import { platformMockExamRouter } from '#modules/mock-exams/mock-exam.routes.js';
import { notificationRouter } from '#modules/notifications/notification.routes.js';
import { Plan } from '#modules/organisations/models.js';
import { INDIVIDUAL_SLUG, withPlatformScope } from '#modules/organisations/platform-scope.js';
import { profileRouter } from '#modules/profile/profile.routes.js';
import { questionRouter } from '#modules/questions/question.routes.js';
import { getQuestion, listQuestions } from '#modules/questions/question.service.js';
import { listQuestionsQuerySchema } from '#modules/questions/question.validation.js';
import {
  individualPerformanceQuery,
  getIndividualPerformance,
} from '#modules/reports/individual-performance.service.js';
import { recycleBinRouter } from '#modules/recycle-bin/recycle-bin.routes.js';
import { settingRouter } from '#modules/settings/setting.routes.js';
import { subjectRouter } from '#modules/subjects/subject.routes.js';
import { topicRouter } from '#modules/topics/topic.routes.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { revokeAllSessions } from '#modules/auth/refresh-session.store.js';
import { deleteUser } from '#modules/users/user.service.js';
import { ApiError } from '#utils/api-error.js';
import {
  paginationMeta,
  sendAccepted,
  sendCreated,
  sendNoContent,
  sendSuccess,
} from '#utils/api-response.js';
import { toMongoPagination, paginationQuerySchema } from '#utils/pagination.js';
import { DATE_FIELDS, dateMatch, withDateRange } from '#utils/date-range.js';
import { escapeRegex } from '#utils/search.js';
import { emailSchema, idParamSchema, objectIdSchema } from '#utils/validators.js';

export const individualRouter = Router();
export const individualAdminRouter = Router();
export const globalBankRouter = Router();

export const individualProfileSchema = z.strictObject(academicProfileFields);
export const individualOtpRequestSchema = z.strictObject({ email: emailSchema });
export const individualOtpLoginSchema = z.strictObject({
  challengeId: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.string().regex(/^\d{6}$/),
});
export const registrationSchema = z.strictObject({
  fullName: z.string().trim().min(2).max(120),
  email: emailSchema,
  academicProfile: individualProfileSchema.default({}),
});
const individualAccount = { role: ROLES.INDIVIDUAL, status: USER_STATUS.ACTIVE };

individualRouter.use((req, _res, next) => {
  req.organisation = { slug: INDIVIDUAL_SLUG };
  req.authPath = '/individual/auth';
  return withPlatformScope(next);
});
individualRouter.get('/catalog', contentLimiter, async (_req, res) =>
  sendSuccess(res, await publicCatalog()),
);
individualRouter.get('/branding', contentLimiter, (_req, res) =>
  sendSuccess(res, { name: 'Individual learning', themeColor: '#ff9b60' }),
);
individualRouter.get('/curriculum', contentLimiter, async (_req, res) => {
  const { classes, boards } = await getPlatformCurriculum();
  return sendSuccess(res, { classes, boards });
});
const individualAuthRouter = Router();
individualAuthRouter.use(authLimiter, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
individualAuthRouter.post('/register', validate({ body: registrationSchema }), async (req, res) => {
  await validateAcademicOptions(req.body.academicProfile);
  return sendAccepted(
    res,
    await issueIndividualOtp({
      email: req.body.email,
      identity: { registration: req.body },
    }),
  );
});
individualAuthRouter.post(
  '/otp/request',
  validate({ body: individualOtpRequestSchema }),
  async (req, res) => {
    const { email } = req.body;
    const user = await User.findOne({ ...individualAccount, email }).select('_id');
    return sendAccepted(
      res,
      await issueIndividualOtp({ email, identity: user ? { userId: user.id, email } : null }),
    );
  },
);
individualAuthRouter.post(
  '/login',
  validate({ body: individualOtpLoginSchema }),
  async (req, res) => {
    const { userId, email, registration } = await consumeIndividualOtp(req.body);
    let user;
    if (registration) {
      await validateAcademicOptions(registration.academicProfile);
      try {
        user = await User.create({ ...registration, ...individualAccount });
      } catch (error) {
        if (error.code === 11000)
          throw ApiError.conflict('This email is already registered. Sign in instead.');
        throw error;
      }
    } else {
      user = await User.findOne({ ...individualAccount, _id: userId, email });
      if (!user)
        throw ApiError.unauthorized('This code is incorrect or has expired.', {
          code: 'OTP_INVALID',
        });
    }
    return auth.sendSession(req, res, await startSession(user, auth.requestMeta(req)));
  },
);
individualAuthRouter.get('/google/start', startGoogleLogin);
individualAuthRouter.get('/google/callback', finishGoogleLogin);
individualAuthRouter.use(sessionRoutes);
individualRouter.use('/auth', individualAuthRouter);
individualRouter.use(authenticate, (req, _res, next) => {
  if (req.user.role !== ROLES.INDIVIDUAL) throw ApiError.forbidden();
  next();
});
individualRouter.patch(
  '/academic-profile',
  contentLimiter,
  validate({ body: individualProfileSchema }),
  async (req, res) => {
    await validateAcademicOptions(req.body);
    const user = await User.findById(req.user.id).orFail();
    for (const [field, value] of Object.entries(req.body))
      user.set('academicProfile.' + field, value);
    await user.save();
    return sendSuccess(res, {
      classId: user.academicProfile.classId,
      boardId: user.academicProfile.boardId,
    });
  },
);
individualRouter.get('/practice/topics', contentLimiter, async (_req, res) => {
  const { topics, subjects, classes, boards } = await getPlatformCurriculum();
  return sendSuccess(res, { topics, subjects, classes, boards });
});
individualRouter.get('/practice/ai-mock/status', contentLimiter, (_req, res) =>
  sendSuccess(res, individualAiPracticeStatus()),
);
individualRouter.post(
  '/practice/ai-mock',
  questionGenerationLimiter,
  json({ limit: '15mb' }),
  validate({ body: aiPracticeSchema }),
  async (req, res) => sendAccepted(res, await generateAiPractice(req.body, req.user)),
);
individualRouter.get(
  '/practice/ai-mock/:jobId',
  contentLimiter,
  validate({ params: generationParamsSchema }),
  async (req, res) =>
    sendSuccess(res, await getIndividualAiPracticeJob(req.params.jobId, req.user)),
);
individualRouter.post(
  '/practice',
  contentLimiter,
  validate({ body: practiceSchema }),
  async (req, res) => sendCreated(res, await generatePractice(req.body, req.user.id)),
);
individualRouter.get(
  '/practice/:id/paper',
  contentLimiter,
  validate({ params: idParamSchema }),
  async (req, res) => sendSuccess(res, await previewPractice(req.params.id, req.user.id)),
);
individualRouter.get(
  '/analytics',
  contentLimiter,
  requirePermissions(PERMISSIONS.RESULT_READ_OWN),
  validate({ query: individualPerformanceQuery }),
  async (req, res) => sendSuccess(res, await getIndividualPerformance(req.user.id, req.query)),
);
individualRouter.get(
  '/insights/me',
  contentLimiter,
  requirePermissions(PERMISSIONS.RESULT_READ_OWN),
  individualInsights,
);
individualRouter.use('/analytics', contentLimiter, learningRouter);
individualRouter.use('/profile', contentLimiter, profileRouter);
individualRouter.use('/notifications', contentLimiter, notificationRouter);
individualRouter.use('/bundles', contentLimiter, bundleLearner);
individualRouter.use('/attempts', attemptRouter);

globalBankRouter.use(authenticate, contentLimiter, requirePermissions(PERMISSIONS.QUESTION_READ));
globalBankRouter.get('/curriculum', async (_req, res) => {
  const { subjects, classes, boards, topics } = await withPlatformScope(getPlatformCurriculum);
  return sendSuccess(res, { subjects, classes, boards, topics });
});
globalBankRouter.get(
  '/questions',
  validate({ query: listQuestionsQuerySchema }),
  async (req, res) => {
    const { items, total } = await withPlatformScope(() =>
      listQuestions({ ...req.query, isActive: true, onlyMine: false }, { role: ROLES.ADMIN }),
    );
    return sendSuccess(res, items, {
      meta: paginationMeta({ page: req.query.page, limit: req.query.limit, total }),
    });
  },
);
globalBankRouter.get(
  '/library/questions/:id',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const question = await withPlatformScope(() =>
      getQuestion(
        req.params.id,
        { role: ROLES.ADMIN },
        {
          activeOnly: true,
          includeAnswer: roleHasPermission(req.user.role, PERMISSIONS.EXAM_MANAGE),
        },
      ),
    );
    return sendSuccess(res, question);
  },
);
globalBankRouter.get(
  '/questions/:id',
  requirePermissions(PERMISSIONS.EXAM_MANAGE),
  validate({ params: idParamSchema, query: z.object({ copyId: objectIdSchema.optional() }) }),
  async (req, res) => {
    if (req.query.copyId) {
      const copy = await PaperQuestionSnapshot.findOne({
        _id: req.query.copyId,
        sourceQuestionId: req.params.id,
      })
        .select('+correctAnswer +explanation')
        .lean();
      if (!copy) throw ApiError.notFound('Paper question not found');
      return sendSuccess(res, {
        ...copy.content,
        correctAnswer: copy.correctAnswer,
        explanation: copy.explanation,
      });
    }
    const question = await withPlatformScope(() =>
      getQuestion(req.params.id, { id: req.user.id, role: ROLES.ADMIN }),
    );
    return sendSuccess(res, question);
  },
);

individualAdminRouter.use((req, _res, next) => {
  req.user = {
    id: req.platformAdminId,
    role: ROLES.ADMIN,
    permissions: permissionsForRole(ROLES.ADMIN),
  };
  return withPlatformScope(next);
}, contentLimiter);

individualAdminRouter.use('/exam-categories', categoryAdmin);
individualAdminRouter.use('/bundles', bundleAdmin);
individualAdminRouter.use('/admin', curriculumMetricsRouter);
individualAdminRouter.use('/questions', questionRouter);
individualAdminRouter.use('/subjects', subjectRouter);
individualAdminRouter.use('/classes', classRouter);
individualAdminRouter.use('/boards', boardRouter);
individualAdminRouter.use('/topics', topicRouter);
individualAdminRouter.use('/media', mediaRouter);
individualAdminRouter.use('/settings', settingRouter);
individualAdminRouter.use('/recycle-bin', recycleBinRouter);
individualAdminRouter.use('/mock-exams', platformMockExamRouter);
individualAdminRouter.get('/curriculum', async (_req, res) =>
  sendSuccess(res, await getPlatformCurriculum()),
);
individualAdminRouter.get('/workspace-user', (req, res) =>
  sendSuccess(res, { ...req.user, fullName: 'Super Admin' }),
);
individualAdminRouter.get('/profile/subjects', async (_req, res) =>
  sendSuccess(res, (await getPlatformCurriculum()).subjects.map(rowWithId)),
);
individualAdminRouter.get('/profile/classes', async (_req, res) =>
  sendSuccess(res, (await getPlatformCurriculum()).classes.map(rowWithId)),
);

function rowWithId(row) {
  return { ...row, id: String(row._id) };
}

const individualPlan = { audience: 'individual' };
export const accountPlanInput = z.object({ planId: objectIdSchema.nullable() });
export const individualPlanInput = z.object({
  monthlyAiQuestionLimit: z.number().int().min(0).max(1_000_000),
  name: z.string().trim().min(2).max(80),
  available: z.boolean().optional(),
});
individualAdminRouter.get('/plans', async (_req, res) =>
  sendSuccess(
    res,
    await Plan.find(individualPlan)
      .select('name available monthlyAiQuestionLimit')
      .sort('name')
      .lean(),
  ),
);
individualAdminRouter.post('/plans', validate({ body: individualPlanInput }), async (req, res) =>
  sendCreated(
    res,
    await Plan.create({
      ...req.body,
      ...individualPlan,
      tier: 'custom',
      currency: 'INR',
      studentRate: 0,
      examRate: 0,
    }),
  ),
);
individualAdminRouter.patch(
  '/plans/:id',
  validate({ params: idParamSchema, body: individualPlanInput.partial() }),
  async (req, res) => {
    const plan = await Plan.findOneAndUpdate({ _id: req.params.id, ...individualPlan }, req.body, {
      new: true,
    });
    if (!plan) throw ApiError.notFound('Individual plan not found');
    return sendSuccess(res, plan);
  },
);
individualAdminRouter.get(
  '/accounts',
  validate({
    query: withDateRange(
      paginationQuerySchema.extend({
        search: z.string().trim().max(120).optional(),
        status: z.enum(['enabled', 'suspended']).optional(),
      }),
      DATE_FIELDS.accounts,
    ),
  }),
  async (req, res) => {
    const { page, limit, search, status } = req.query;
    const { skip } = toMongoPagination({ page, limit });
    const filter = {
      role: ROLES.INDIVIDUAL,
      ...(status && { status: status === 'enabled' ? USER_STATUS.ACTIVE : USER_STATUS.DISABLED }),
      ...dateMatch(req.query, DATE_FIELDS.accounts),
      ...(search && { fullName: { $regex: escapeRegex(search), $options: 'i' } }),
    };
    const [items, total] = await Promise.all([
      User.find(filter)
        .sort({ fullName: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .select(
          'fullName email status academicProfile.classId academicProfile.boardId individualPlanId aiQuotaId createdAt',
        )
        .lean(),
      User.countDocuments(filter),
    ]);
    return sendSuccess(res, items, { meta: paginationMeta({ page, limit, total }) });
  },
);
individualAdminRouter.patch(
  '/accounts/:id/status',
  validate({
    params: idParamSchema,
    body: z.strictObject({ status: z.enum(USER_STATUS) }),
  }),
  async (req, res) => {
    const user = await User.findOneAndUpdate(
      { _id: req.params.id, role: ROLES.INDIVIDUAL },
      { $set: { status: req.body.status } },
      { new: true },
    ).select('status');
    if (!user) throw ApiError.notFound('Individual account not found');
    if (user.status === USER_STATUS.DISABLED) await revokeAllSessions(user.id);
    return sendSuccess(res, { status: user.status });
  },
);
individualAdminRouter.delete(
  '/accounts/:id',
  validate({ params: idParamSchema }),
  async (req, res) => {
    await deleteUser(req.params.id, req.user, ROLES.INDIVIDUAL);
    return sendNoContent(res);
  },
);
individualAdminRouter.patch(
  ['/accounts/:id/plan', '/accounts/:id/ai-quota'],
  validate({ params: idParamSchema, body: accountPlanInput }),
  async (req, res) => {
    const { planId } = req.body;
    if (planId && !(await Plan.exists({ _id: planId, ...individualPlan, available: true }))) {
      throw ApiError.badRequest('Choose an available Individual plan');
    }
    const quotaOnly = /\/ai-quota\/?$/i.test(req.path);
    const update = quotaOnly
      ? { $set: { aiQuotaId: planId } }
      : planId
        ? { $set: { individualPlanId: planId } }
        : { $unset: { individualPlanId: 1 } };
    const user = await User.findOneAndUpdate(
      { _id: req.params.id, role: ROLES.INDIVIDUAL },
      update,
      { new: true },
    );
    if (!user) throw ApiError.notFound('Individual account not found');
    return sendSuccess(res, {
      planId: quotaOnly ? user.aiQuotaId : (user.individualPlanId ?? null),
    });
  },
);
