import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';

import { config } from '#config/index.js';
import { buildOpenApiDocument } from '#docs/openapi.js';
import { learnerDocument } from '#docs/learner-documents.js';

export const docsRouter = Router();

const document = buildOpenApiDocument();
function reference(spec) {
  const router = Router();
  const options = {
    customSiteTitle: spec.info.title,
    swaggerOptions: {
      displayRequestDuration: true,
      docExpansion: 'none',
      filter: true,
      tryItOutEnabled: true,
      deepLinking: true,
    },
  };
  router.get('/openapi.json', (_req, res) => res.json(spec));
  router.use(swaggerUi.serveFiles(spec, options), swaggerUi.setup(spec, options));
  return router;
}

// Swagger UI needs inline styles. Mount specific references before the full UI fallback.
docsRouter.use((_req, res, next) => {
  res.removeHeader('Content-Security-Policy');
  next();
});
docsRouter.use('/individual', reference(learnerDocument(document, 'individual')));
docsRouter.use('/students', reference(learnerDocument(document, 'students')));
docsRouter.use('/', reference(document));

export const docsPath = config.server.apiPrefix + config.docs.path;
