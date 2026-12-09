import { Router } from 'express';
import { z } from 'zod';

import { ROLES } from '#config/constants.js';
import { authenticate } from '#middlewares/authenticate.js';
import { authLimiter, contentLimiter } from '#middlewares/rate-limiter.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { PERMISSIONS, permissionsForRole } from '#config/permissions.js';
import { curriculumMetricsRouter } from '#modules/admin/admin.routes.js';
import { PaperQuestionSnapshot } from '#modules/exams/paper-question-snapshot.model.js';
import { attemptRouter } from '#modules/attempts/attempt.routes.js';
import * as auth from '#modules/auth/auth.controller.js';
import { authSessionRouter } from '#modules/auth/auth.routes.js';
import { boardRouter } from '#modules/boards/board.routes.js';
import { classRouter } from '#modules/classes/class.routes.js';
import {
  academicProfileFields,
  getPlatformCurriculum,
  validateAcademicOptions,
} from './individual-curriculum.js';
import {
  generatePractice,
  practiceSchema,
  previewPractice,
} from './individual-practice.service.js';
import { mediaRouter } from '#modules/media/media.routes.js';
import { platformMockExamRouter } from '#modules/mock-exams/mock-exam.routes.js';
import { notificationRouter } from '#modules/notifications/notification.routes.js';
import { Plan } from '#modules/organisations/models.js';
import { INDIVIDUAL_SLUG, withPlatformScope } from '#modules/organisations/platform-scope.js';
import { profileRouter } from '#modules/profile/profile.routes.js';
import { questionRouter } from '#modules/questions/question.routes.js';
import { getQuestion, listQuestions } from '#modules/questions/question.service.js';
import { listQuestionsQuerySchema } from '#modules/questions/question.validation.js';
import { recycleBinRouter } from '#modules/recycle-bin/recycle-bin.routes.js';
import { settingRouter } from '#modules/settings/setting.routes.js';
import { subjectRouter } from '#modules/subjects/subject.routes.js';
import { topicRouter } from '#modules/topics/topic.routes.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, sendCreated, sendSuccess } from '#utils/api-response.js';
import { toMongoPagination, paginationQuerySchema } from '#utils/pagination.js';
import { escapeRegex } from '#utils/search.js';
import { hashPassword } from '#utils/password.js';
import { emailSchema, idParamSchema, objectIdSchema, passwordSchema } from '#utils/validators.js';

export const individualRouter = Router();
export const individualAdminRouter = Router();
export const globalBankRouter = Router();

export const individualProfileSchema = z.strictObject(academicProfileFields);
export const registrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: emailSchema,
  password: passwordSchema,
  academicProfile: individualProfileSchema.default({}),
});

individualRouter.use((req, _res, next) => {
  req.organisation = { slug: INDIVIDUAL_SLUG };
  req.authPath = '/individual/auth';
  return withPlatformScope(next);
});
individualRouter.get('/branding', contentLimiter, (_req, res) =>
  sendSuccess(res, { name: 'Individual learning', themeColor: '#ff9b60' }),
);
individualRouter.get('/curriculum', contentLimiter, async (_req, res) => {
  const { classes, boards } = await getPlatformCurriculum();
  return sendSuccess(res, { classes, boards });
});
individualRouter.post(
  '/auth/register',
  authLimiter,
  validate({ body: registrationSchema }),
  async (req, res) => {
    const { password, academicProfile, ...fields } = req.body;
    await validateAcademicOptions(academicProfile);
    try {
      await User.create({
        ...fields,
        academicProfile,
        role: ROLES.INDIVIDUAL,
        passwordHash: await hashPassword(password),
      });
    } catch (error) {
      if (error.code === 11000) throw ApiError.conflict('This email is already registered');
      throw error;
    }
    return auth.login(req, res);
  },
);
individualRouter.use('/auth', authSessionRouter);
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
  const { topics, subjects } = await getPlatformCurriculum();
  return sendSuccess(res, { topics, subjects });
});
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
individualRouter.use('/profile', contentLimiter, profileRouter);
individualRouter.use('/notifications', contentLimiter, notificationRouter);
individualRouter.use('/attempts', attemptRouter);

globalBankRouter.use(
  authenticate,
  contentLimiter,
  requirePermissions(PERMISSIONS.QUESTION_READ),
  requirePermissions(PERMISSIONS.EXAM_MANAGE),
);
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
  '/questions/:id',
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
  name: z.string().trim().min(2).max(80),
  available: z.boolean().default(true),
});
individualAdminRouter.get('/plans', async (_req, res) =>
  sendSuccess(res, await Plan.find(individualPlan).select('name available').sort('name').lean()),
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
    query: paginationQuerySchema.extend({ search: z.string().trim().max(120).optional() }),
  }),
  async (req, res) => {
    const { page, limit, search } = req.query;
    const { skip } = toMongoPagination({ page, limit });
    const filter = {
      role: ROLES.INDIVIDUAL,
      ...(search && { fullName: { $regex: escapeRegex(search), $options: 'i' } }),
    };
    const [items, total] = await Promise.all([
      User.find(filter)
        .sort({ fullName: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .select(
          'fullName email academicProfile.classId academicProfile.boardId individualPlanId createdAt',
        )
        .lean(),
      User.countDocuments(filter),
    ]);
    return sendSuccess(res, items, { meta: paginationMeta({ page, limit, total }) });
  },
);
individualAdminRouter.patch(
  '/accounts/:id/plan',
  validate({ params: idParamSchema, body: accountPlanInput }),
  async (req, res) => {
    const { planId } = req.body;
    if (planId && !(await Plan.exists({ _id: planId, ...individualPlan, available: true }))) {
      throw ApiError.badRequest('Choose an available Individual plan');
    }
    const update = planId
      ? { $set: { individualPlanId: planId } }
      : { $unset: { individualPlanId: 1 } };
    const user = await User.findOneAndUpdate(
      { _id: req.params.id, role: ROLES.INDIVIDUAL },
      update,
      { new: true },
    );
    if (!user) throw ApiError.notFound('Individual account not found');
    return sendSuccess(res, { planId: user.individualPlanId ?? null });
  },
);
