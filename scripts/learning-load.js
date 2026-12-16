// Disposable localhost replica set only. No shared test database or external credentials.
import mongoose, { Types } from 'mongoose';
import { createRequire } from 'node:module';
import { withOrganisation } from '#modules/organisations/context.js';
import {
  Performance,
  LearningAttempt,
  pack,
  dashboardRows,
} from '#modules/learning/performance.js';
import { report } from '#modules/learning/metrics.js';
const { MongoMemoryReplSet } = createRequire(import.meta.url)('mongodb-memory-server');
const server = await MongoMemoryReplSet.create({
  replSet: { count: 1 },
  instanceOpts: [{ args: ['--wiredTigerCacheSizeGB', '0.4'] }],
});
const id = () => new Types.ObjectId();
const organisationId = id();
try {
  await mongoose.connect(server.getUri('learning_load_test'));
  await withOrganisation(organisationId, async () => {
    await Performance.init();
    await LearningAttempt.init();
    const students = Array.from({ length: 1000 }, id);
    const batches = Array.from({ length: 25 }, id);
    const topics = Array.from({ length: 10 }, id);
    const subjectId = id(),
      classId = id();
    for (let p = 0; p < 10; p++) {
      const paperId = id(),
        submittedAt = new Date(Date.now() - (10 - p) * 86400000);
      const questions = Array.from({ length: 100 }, id);
      for (let i = 0; i < 1000; i += 50) {
        const docs = students.slice(i, i + 50).flatMap((studentId, index) => {
          const attemptId = id();
          return questions.map((questionId, k) => ({
            organisationId,
            attemptId,
            studentId,
            batchIds: [batches[(i + index) % 25]],
            classIds: [classId],
            questionId,
            sourceQuestionId: questionId,
            paperId,
            paperKind: 'exam',
            snapshotVersion: 1,
            subjectId,
            topicId: topics[k % 10],
            topicName: 'Topic ' + (k % 10),
            subjectName: 'Mathematics',
            difficulty: 'medium',
            outcome: k % 3 ? 'correct' : 'incorrect',
            awardedMarks: k % 3 ? 1 : 0,
            maximumMarks: 1,
            submittedAt,
            startAt: submittedAt,
            gradedAt: submittedAt,
          }));
        });
        await Performance.collection.insertMany(docs);
        const summaries = [];
        for (let j = 0; j < docs.length; j += 100)
          summaries.push({ organisationId, ...pack(docs.slice(j, j + 100)) });
        await LearningAttempt.collection.insertMany(summaries);
      }
      console.log('Seeded', (p + 1) * 100000);
    }
    for (const [field, ids] of [
      ['studentId', students],
      ['batchIds', batches],
    ]) {
      const times = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        const rows = await dashboardRows(
          {
            paperKind: 'exam',
            [field]: ids[i],
            submittedAt: { $gte: new Date(Date.now() - 90 * 86400000) },
          },
          'first',
        );
        const output = report(rows);
        if (output.overview.totalQuestions !== (field === 'studentId' ? 1000 : 40000))
          throw Error('Totals mismatch');
        JSON.stringify(output);
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      console.log(field, JSON.stringify({ p50: times[9], p95: times[18], max: times[19] }));
    }
  });
} finally {
  await mongoose.disconnect();
  await server.stop();
}
