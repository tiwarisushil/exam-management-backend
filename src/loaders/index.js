import { Organisation } from '#modules/organisations/models.js';
import { INDIVIDUAL_SLUG, PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { connectMongo, disconnectMongo } from '#loaders/mongoose.js';
import { connectRedis, disconnectRedis } from '#loaders/redis.js';
import { closeQueues } from '#jobs/queues.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('loaders');

/** Connects every infrastructure dependency before the server starts listening. */
export async function initInfrastructure() {
  await Promise.all([connectMongo(), connectRedis()]);
  const conflict = await Organisation.exists({
    $or: [{ slug: INDIVIDUAL_SLUG }, { _id: PLATFORM_LEARNER_SCOPE }],
  });
  if (conflict)
    throw new Error('An organisation already uses the reserved Individual route or scope');
  log.info('Infrastructure ready');
}

/** Closes dependencies in reverse order during graceful shutdown. */
export async function closeInfrastructure() {
  await closeQueues();
  const results = await Promise.allSettled([disconnectRedis(), disconnectMongo()]);
  for (const result of results) {
    if (result.status === 'rejected') {
      log.error({ err: result.reason }, 'Failed to close a dependency');
    }
  }
}
