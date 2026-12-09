import { ATTEMPT_STATUS } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { enqueueAttemptGrading, markAttemptSubmitted } from '#modules/attempts/attempt.service.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { Organisation } from '#modules/organisations/models.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('jobs:attempt-recovery');
const RECOVERY_INTERVAL_MS = 15_000;

export async function recoverAttempts() {
  const now = new Date();
  const retryBefore = new Date(now.getTime() - RECOVERY_INTERVAL_MS * 2);
  await recoverScope({ _id: PLATFORM_LEARNER_SCOPE }, now, retryBefore);
  for await (const org of Organisation.find().select('_id').lean().cursor()) {
    await recoverScope(org, now, retryBefore);
  }
}

async function recoverScope(org, now, retryBefore) {
  await withOrganisation(org._id, async () => {
    const expired = await ExamAttempt.find({
      status: ATTEMPT_STATUS.IN_PROGRESS,
      serverEndAt: { $lte: now },
    })
      .sort('serverEndAt')
      .limit(100)
      .select('_id');
    for (const attempt of expired) await markAttemptSubmitted(attempt.id);

    const pending = await ExamAttempt.find({
      status: ATTEMPT_STATUS.SUBMITTED,
      updatedAt: { $lte: retryBefore },
    })
      .sort('updatedAt')
      .limit(100)
      .select('_id');
    for (const attempt of pending) {
      // Claim this recovery window so multiple workers do not retry the same batch.
      const claimed = await ExamAttempt.updateOne(
        { _id: attempt.id, status: ATTEMPT_STATUS.SUBMITTED, updatedAt: { $lte: retryBefore } },
        { $set: { updatedAt: new Date() } },
      );
      if (claimed.modifiedCount) await enqueueAttemptGrading(attempt);
    }
  }).catch((err) => log.error({ err, organisationId: org._id }, 'Attempt recovery failed'));
}

export function startAttemptRecovery() {
  let running;
  function run() {
    running ??= recoverAttempts()
      .catch((err) => log.error({ err }, 'Attempt recovery sweep failed'))
      .finally(() => {
        running = null;
      });
  }

  run();
  const timer = setInterval(run, RECOVERY_INTERVAL_MS);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
