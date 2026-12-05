import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';

import { config } from '#config/index.js';
import { buildOpenApiDocument } from '#docs/openapi.js';

export const docsRouter = Router();

const document = buildOpenApiDocument();

/** Machine-readable spec: feed it to client generators, Postman or CI contract checks. */
docsRouter.get('/openapi.json', (_req, res) => res.json(document));

docsRouter.use(
  '/',
  // Swagger UI loads its own assets and inline styles, which the app-wide
  // Helmet CSP would otherwise block.
  (_req, res, next) => {
    res.removeHeader('Content-Security-Policy');
    next();
  },
  swaggerUi.serveFiles(document, {}),
  swaggerUi.setup(document, {
    customSiteTitle: 'Exam Management System API',
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      docExpansion: 'none',
      filter: true,
      tryItOutEnabled: true,
    },
  }),
);

export const docsPath = `${config.server.apiPrefix}/docs`;
