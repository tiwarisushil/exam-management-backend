import { connectMongo, disconnectMongo } from '#loaders/mongoose.js';
import { backfillGeneratedQuestions } from '#modules/questions/question-generation.receipt.js';
import { logger } from '#utils/logger.js';

await connectMongo();
try {
  const updated = await backfillGeneratedQuestions();
  logger.info({ updated }, 'Backfilled AI-generated questions');
} finally {
  await disconnectMongo();
}
