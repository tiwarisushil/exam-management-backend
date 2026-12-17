import '#modules/learning/performance.js';
import '#modules/learning/review.js';
import '#modules/organisations/models.js';
import '#modules/notifications/notification.model.js';
import process from 'node:process';

import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { mongoose } from '#loaders/mongoose.js';
import { logger } from '#utils/logger.js';

// Importing a model file registers it with Mongoose, so it is included below.
import '#modules/attempts/attempt-answer.model.js';
import '#modules/attempts/exam-attempt.model.js';
import '#modules/batches/batch.model.js';
import '#modules/boards/board.model.js';
import '#modules/classes/class.model.js';
import '#modules/exams/exam-assignment.model.js';
import '#modules/exams/exam-snapshot.model.js';
import '#modules/exams/exam.model.js';
import '#modules/exams/paper-question-snapshot.model.js';
import '#modules/individuals/individual-curriculum.js';
import '#modules/individuals/bundle.models.js';
import '#modules/mock-exams/mock-exam-enrolment.model.js';
import '#modules/mock-exams/mock-exam-snapshot.model.js';
import '#modules/mock-exams/mock-exam.model.js';
import '#modules/questions/question.model.js';
import '#modules/reports/result.model.js';
import '#modules/settings/setting.model.js';
import '#modules/subjects/subject.model.js';
import '#modules/topics/topic.model.js';
import '#modules/users/user.model.js';

/**
 * Makes every collection's indexes match the models: creates missing ones and
 * drops ones no model declares any more. In production the API does not build
 * indexes on startup (see config.mongo.options.autoIndex), so run this after a
 * deploy that changes an index.
 *
 * Usage: npm run db:indexes
 */
async function syncIndexes() {
  await initInfrastructure();

  for (const model of Object.values(mongoose.models)) {
    const dropped = await model.syncIndexes();
    logger.info({ model: model.modelName, dropped }, 'Indexes in sync');
  }
}

syncIndexes()
  .then(async () => {
    await closeInfrastructure();
    process.exit(0);
  })
  .catch(async (error) => {
    logger.error({ err: error }, 'Index sync failed');
    await closeInfrastructure();
    process.exit(1);
  });
