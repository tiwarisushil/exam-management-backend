import { logger } from '#utils/logger.js';
import { connectMongo, disconnectMongo } from '#loaders/mongoose.js';
import { withOrganisation } from '#modules/organisations/context.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { validatedPath } from '#modules/questions/curriculum.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { rebuild } from '#modules/learning/performance.js';

const [, , tenant, mode, flag] = process.argv;
if (!/^[a-f0-9]{24}$/i.test(tenant) || !['questions', 'attempts'].includes(mode))
  throw Error('Provide organisation ID and questions or attempts, optionally --apply');
const dry = flag !== '--apply';
const report = { dry, processed: 0, unknown: 0, errors: 0 };
await connectMongo();
try {
  await withOrganisation(tenant, async () => {
    const bank = questionBankForScope();
    const cursor = (
      mode === 'questions'
        ? bank.find({ primaryTopicId: null })
        : ExamAttempt.find({ status: 'graded' })
    )
      .lean()
      .cursor({ batchSize: 100 });
    for await (const row of cursor) {
      try {
        if (mode === 'questions') {
          const path = await validatedPath(row);
          if (!dry)
            await bank.updateOne(
              { _id: row._id, primaryTopicId: null, updatedAt: row.updatedAt },
              { $set: path },
            );
        } else report.unknown += (await rebuild(row, dry)).unknown;
        report.processed++;
      } catch (error) {
        report.errors++;
        logger.warn({ id: row._id }, error.message);
      }
    }
  });
  logger.info(report, 'Learning migration summary');
  if (report.errors) process.exitCode = 1;
} finally {
  await disconnectMongo();
}
