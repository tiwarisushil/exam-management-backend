import { Notification, NOTIFICATION_TYPES } from '#modules/notifications/notification.model.js';
import { Result } from '#modules/reports/result.model.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('notifications');

export async function listForUser(userId, { page = 1, limit = 30, unreadOnly = false } = {}) {
  const filter = { userId };
  if (unreadOnly) filter.readAt = null;

  const { skip } = toMongoPagination({ page, limit });
  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Notification.countDocuments(filter),
    Notification.countDocuments({ userId, readAt: null }),
  ]);

  return {
    items: items.map((item) => item.toJSON()),
    total,
    unreadCount,
  };
}

export async function unreadCount(userId) {
  return Notification.countDocuments({ userId, readAt: null });
}

export async function markRead(userId, notificationId) {
  const item = await Notification.findOneAndUpdate(
    { _id: notificationId, userId },
    { $set: { readAt: new Date() } },
    { new: true },
  );
  if (!item) throw ApiError.notFound('Notification not found');
  return item.toJSON();
}

export async function markAllRead(userId) {
  const result = await Notification.updateMany(
    { userId, readAt: null },
    { $set: { readAt: new Date() } },
  );
  return { updated: result.modifiedCount };
}

export async function createNotification({ userId, type, title, body, link = '', meta = {} }) {
  const doc = await Notification.create({ userId, type, title, body, link, meta });
  return doc.toJSON();
}

/** After results are published for an exam, ping each student who has a result. */
export async function notifyExamResultsPublished(examId, examTitle) {
  const results = await Result.find({ examId, isPublished: true }).select('studentId').lean();
  if (results.length === 0) return { created: 0 };

  const seen = new Set();
  const docs = [];
  for (const row of results) {
    const studentId = String(row.studentId);
    if (seen.has(studentId)) continue;
    seen.add(studentId);
    docs.push({
      userId: row.studentId,
      type: NOTIFICATION_TYPES.RESULTS_PUBLISHED,
      title: 'Results published',
      body: `Scores for “${examTitle}” are now available.`,
      link: '/exam/results',
      meta: { examId: String(examId) },
    });
  }

  if (docs.length === 0) return { created: 0 };
  const inserted = await Notification.insertMany(docs, { ordered: false });
  log.info({ examId, created: inserted.length }, 'Result notifications created');
  return { created: inserted.length };
}
