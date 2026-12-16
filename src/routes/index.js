import {learningRouter} from '#modules/learning/learning.routes.js';
import { insightsRouter } from '#modules/insights/insights.routes.js';
import {
  organisationRouter,
  publicSaasRouter,
  platformRouter,
  resolveOrganisation,
} from '#modules/organisations/routes.js';
import { Router } from 'express';

import { config } from '#config/index.js';
import { docsRouter } from '#docs/docs.routes.js';
import { authenticate } from '#middlewares/authenticate.js';
import { contentLimiter } from '#middlewares/rate-limiter.js';
import { adminRouter } from '#modules/admin/admin.routes.js';
import { attemptRouter } from '#modules/attempts/attempt.routes.js';
import { directAttemptRouter, directExamRouter } from '#modules/attempts/direct-exam.routes.js';
import { authRouter } from '#modules/auth/auth.routes.js';
import { batchRouter } from '#modules/batches/batch.routes.js';
import { boardRouter } from '#modules/boards/board.routes.js';
import { classRouter } from '#modules/classes/class.routes.js';
import { examRouter } from '#modules/exams/exam.routes.js';
import { healthRouter } from '#modules/health/health.routes.js';
import { mediaFiles } from '#modules/media/s3-storage.js';
import { mediaFilesRouter, mediaRouter } from '#modules/media/media.routes.js';
import { landingList as mockExamLandingList } from '#modules/mock-exams/mock-exam.controller.js';
import {
  globalBankRouter,
  individualAdminRouter,
  individualRouter,
} from '#modules/individuals/individual.routes.js';
import { mockExamRouter } from '#modules/mock-exams/mock-exam.routes.js';
import { notificationRouter } from '#modules/notifications/notification.routes.js';
import { profileRouter } from '#modules/profile/profile.routes.js';
import { questionRouter } from '#modules/questions/question.routes.js';
import { recycleBinRouter } from '#modules/recycle-bin/recycle-bin.routes.js';
import { settingRouter } from '#modules/settings/setting.routes.js';
import { subjectRouter } from '#modules/subjects/subject.routes.js';
import { topicRouter } from '#modules/topics/topic.routes.js';
import { userRouter } from '#modules/users/user.routes.js';

/**
 * Versioned API surface (planning-and-docs/05).
 * Content routes share one rate-limit budget; the exam runtime has its own.
 */
export const apiRouter = Router();

// Authenticate before limiting, so each signed-in user gets their own budget instead of
// everyone behind one office or school network address sharing one.
const content = [authenticate, contentLimiter];

apiRouter.use('/health', healthRouter);

// Swagger UI + /docs/openapi.json. Off in production unless DOCS_ENABLED=true.
if (config.docs.enabled) apiRouter.use(config.docs.path, docsRouter);

if (mediaFilesRouter) apiRouter.use('/media/files', mediaFilesRouter);
apiRouter.use(config.media.logos.route, mediaFiles('logos'));
apiRouter.use(config.media.thumbnails.route, mediaFiles('thumbnails'));
apiRouter.use('/saas', publicSaasRouter);
platformRouter.use('/learning', individualAdminRouter);
apiRouter.use('/platform', platformRouter);
apiRouter.use('/individual', individualRouter);
const tenant = Router();
apiRouter.use('/orgs/:slug', resolveOrganisation, tenant);
tenant.use('/', organisationRouter);
tenant.use('/auth', authRouter);

tenant.use('/profile', ...content, profileRouter);
tenant.use('/notifications', ...content, notificationRouter);
tenant.use('/users', ...content, userRouter);
tenant.use('/batches', ...content, batchRouter);
tenant.use('/subjects', ...content, subjectRouter);
tenant.use('/classes', ...content, classRouter);
tenant.use('/boards', ...content, boardRouter);
tenant.use('/topics', ...content, topicRouter);
tenant.use('/recycle-bin', ...content, recycleBinRouter);
tenant.use('/questions', ...content, questionRouter);
tenant.use('/global-bank', globalBankRouter);
tenant.use('/exams', ...content, examRouter);
// Public landing list stays unauthenticated; staff CRUD uses the shared content stack.
tenant.get('/mock-exams/landing', contentLimiter, mockExamLandingList);
tenant.use('/mock-exams', ...content, mockExamRouter);
tenant.use('/settings', ...content, settingRouter);
tenant.use('/media', ...content, mediaRouter);
tenant.use('/analytics', ...content,learningRouter);
tenant.use('/insights', ...content, insightsRouter);
tenant.use('/admin', ...content, adminRouter);

tenant.use('/attempts', attemptRouter);
tenant.use('/direct-exams', directExamRouter);
tenant.use('/direct-attempts', directAttemptRouter);
