import { Router } from 'express';
import { z } from 'zod';

import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { objectIdSchema } from '#utils/validators.js';
import { getSettings, listGroups, listPapers, listStudents, updateSettings } from './directory.service.js';
import { groupAnalytics } from './group.service.js';
import { paperAnalytics, setPassMark } from './paper.service.js';
import { viewerFor } from './scope.js';
import { studentAnalytics } from './student.service.js';

/**
 * Analytics pages for students, batches/classes and papers.
 * Mounted at /insights; authentication runs before this router.
 */
export const insightsRouter = Router();

const period = z.object({
  kind: z.enum(['all', 'exam', 'mock']).default('all'),
  days: z.coerce.number().int().min(0).max(3650).default(90),
});
const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const kindParam = z.enum(['exam', 'mock']);
export { period, listQuery };

async function loadViewer(req, _res, next) {
  req.viewer = await viewerFor(req);
  next();
}

insightsRouter.use(loadViewer);

insightsRouter.get('/settings', async (req, res) =>
  sendSuccess(res, await getSettings(req.viewer, req.organisation._id)),
);
insightsRouter.patch(
  '/settings',
  validate({ body: z.strictObject({ defaultPassPercent: z.number().min(0).max(100) }) }),
  async (req, res) => sendSuccess(res, await updateSettings(req.viewer, req.organisation._id, req.body)),
);

const myAnalytics = [
  validate({ query: period }),
  async (req, res) => sendSuccess(res, await studentAnalytics(req.viewer, req.viewer.id, req.query)),
];
insightsRouter.get('/me', myAnalytics);
export const individualInsights = [loadViewer, ...myAnalytics];

insightsRouter.get('/students', validate({ query: listQuery }), async (req, res) =>
  sendSuccess(res, await listStudents(req.viewer, req.query)),
);
insightsRouter.get(
  '/students/:id',
  validate({ params: z.object({ id: objectIdSchema }), query: period }),
  async (req, res) => sendSuccess(res, await studentAnalytics(req.viewer, req.params.id, req.query)),
);

insightsRouter.get('/groups', async (req, res) => sendSuccess(res, await listGroups(req.viewer)));
insightsRouter.get(
  '/groups/:type/:id',
  validate({
    params: z.object({ type: z.enum(['batch', 'class']), id: objectIdSchema }),
    query: period,
  }),
  async (req, res) =>
    sendSuccess(res, await groupAnalytics(req.viewer, req.params.type, req.params.id, req.query)),
);

insightsRouter.get(
  '/papers',
  validate({ query: listQuery.extend({ kind: kindParam.default('exam') }) }),
  async (req, res) => sendSuccess(res, await listPapers(req.viewer, req.query)),
);
insightsRouter.get(
  '/papers/:kind/:id',
  validate({
    params: z.object({ kind: kindParam, id: objectIdSchema }),
    query: z.object({
      batchId: objectIdSchema.optional(),
      attempt: z.enum(['first', 'latest', 'best', 'all']).optional(),
    }),
  }),
  async (req, res) =>
    sendSuccess(res, await paperAnalytics(req.viewer, req.params.kind, req.params.id, req.query)),
);
insightsRouter.patch(
  '/papers/:kind/:id/pass-mark',
  validate({
    params: z.object({ kind: kindParam, id: objectIdSchema }),
    body: z.strictObject({ passPercent: z.number().min(0).max(100).nullable() }),
  }),
  async (req, res) =>
    sendSuccess(
      res,
      await setPassMark(req.viewer, req.params.kind, req.params.id, req.body.passPercent),
    ),
);
