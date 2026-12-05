import { Exam } from '#modules/exams/exam.model.js';
import { notifyExamResultsPublished } from '#modules/notifications/notification.service.js';
import { Result } from '#modules/reports/result.model.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('jobs:result-publish');

const BATCH_SIZE = 500;

/**
 * Flips results to published for a whole exam in batches (docs/05).
 *
 * @param {import('bullmq').Job<{ examId: string, publishedBy?: string }>} job
 */
export async function resultPublishProcessor(job) {
  const { examId } = job.data;
  const publishedAt = new Date();
  let updated = 0;

  for (;;) {
    const pending = await Result.find({ examId, isPublished: false })
      .select('_id')
      .limit(BATCH_SIZE)
      .lean();
    if (pending.length === 0) break;

    const result = await Result.updateMany(
      { _id: { $in: pending.map((row) => row._id) } },
      { $set: { isPublished: true, publishedAt } },
    );
    updated += result.modifiedCount;
  }

  const exam = await Exam.findByIdAndUpdate(
    examId,
    { $set: { resultsPublishedAt: publishedAt } },
    { new: true },
  );

  if (exam) {
    await notifyExamResultsPublished(examId, exam.title).catch((error) => {
      log.warn({ examId, err: error }, 'Could not create result notifications');
    });
  }

  log.info({ examId, updated }, 'Results published');
  return { updated, publishedAt };
}
