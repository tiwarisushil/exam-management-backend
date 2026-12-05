import { ref, successResponse } from '#docs/components/responses.js';

const TAG = 'Health';

export const healthPaths = {
  '/health/live': {
    get: {
      tags: [TAG],
      summary: 'Liveness probe',
      description:
        'Confirms the process is up without touching MongoDB or Redis. Excluded from access logs and used by the load balancer.',
      security: [],
      responses: {
        200: successResponse('Process is alive.', ref('HealthLive')),
      },
    },
  },

  '/health/ready': {
    get: {
      tags: [TAG],
      summary: 'Readiness probe',
      description:
        'Pings both dependencies. Answers `503` with the same body shape when either is unreachable, so the balancer can drain this instance.',
      security: [],
      responses: {
        200: successResponse('Dependencies reachable.', ref('HealthReady')),
        503: successResponse('One or more dependencies are unreachable.', ref('HealthReady')),
      },
    },
  },

  '/health/info': {
    get: {
      tags: [TAG],
      summary: 'Service metadata',
      security: [],
      responses: {
        200: successResponse('Service name, environment and API prefix.', ref('HealthInfo')),
      },
    },
  },
};
