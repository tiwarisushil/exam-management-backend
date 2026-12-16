import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';
import { ApiError } from '#utils/api-error.js';
import { z } from 'zod';
import { alertsFor, compare, groups, retention } from './metrics.js';

const id = Schema.Types.ObjectId;
const Review = tenantModel(
  'LearningReview',
  new Schema(
    {
      teacherId: id,
      studentId: id,
      topicId: id,
      batchId: id,
      classId: id,
      paperKind: String,
      action: String,
      date: Date,
    },
    { timestamps: true },
  ),
);
const action = z.object({
  action: z.enum(['acknowledged', 'resolved', 'reviewing', 'intervention']),
  date: z.coerce.date().max(new Date('2100-01-01')).optional(),
});
export async function reviews({ req, rows, match, topics, self }) {
  const scope = {
    teacherId: req.user.id,
    studentId: match.studentId ?? null,
    batchId: match.batchIds ?? null,
    classId: match.classIds ?? null,
    paperKind: match.paperKind,
  };
  if (req.path === '/review') {
    const parsed = action.safeParse(req.body);
    if (
      !parsed.success ||
      !match.topicId ||
      !rows.length ||
      self ||
      (!scope.studentId && !scope.batchId && !scope.classId)
    )
      throw ApiError.badRequest('Choose an assessed topic and group or student.');
    await Review.create({
      ...scope,
      topicId: match.topicId,
      action: parsed.data.action,
      date: parsed.data.date ?? new Date(),
    });
  }
  const records = self
    ? []
    : await Review.find({ ...scope, topicId: { $in: topics.map((t) => t.topicId) } })
        .sort({ createdAt: -1 })
        .lean();
  const byTopic = groups(rows, (r) => r.topicId);
  for (const topic of topics) {
    const list = byTopic.get(String(topic.topicId)) ?? [];
    const events = records.filter((r) => String(r.topicId) === String(topic.topicId));
    topic.alerts = alertsFor(topic, req.organisation?.learningSkipThreshold ?? 30);
    topic.review = events.find((e) => e.action !== 'intervention')?.action;
    if (match.studentId) topic.retention = retention(list);
    topic.interventions = events
      .filter((e) => e.action === 'intervention')
      .map((e) => ({
        date: e.date,
        comparison: compare(
          list.filter((r) => r.submittedAt < e.date),
          list.filter((r) => r.submittedAt >= e.date),
        ),
      }));
    if (topic.interventions[0]?.comparison?.change <= 0)
      topic.alerts.push('No observed improvement after revision');
  }
}
