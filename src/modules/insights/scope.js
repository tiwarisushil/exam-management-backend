import { ROLES } from '#config/constants.js';
import { Batch } from '#modules/batches/batch.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { DEFAULT_BANDS } from './stats.js';

/**
 * Who is asking and what they may see.
 * Admins see the whole organisation. Teachers see attempts made while a
 * student was in one of their batches, and curriculum rows for their subjects
 * (the same rule as the learning reports). Students see their own published results.
 */
export async function viewerFor(req) {
  const { role, id } = req.user;
  const thresholds = { ...DEFAULT_BANDS, ...pickDefined(req.organisation?.learningThresholds) };
  const base = {
    id: String(id),
    role,
    thresholds,
    defaultPassPercent: req.organisation?.defaultPassPercent ?? 40,
  };
  if (role === ROLES.ADMIN) return { ...base, admin: true };
  if (role === ROLES.TEACHER) {
    const account = await User.findById(id).select('teacherBatchIds subjects').lean();
    const batchIds = (account?.teacherBatchIds ?? []).map(String);
    const batches = batchIds.length
      ? await Batch.find({ _id: { $in: batchIds } }).select('name').lean()
      : [];
    return {
      ...base,
      teacher: true,
      batchIds,
      batchNames: batches.map((b) => b.name),
      subjectIds: (account?.subjects ?? []).map(String),
    };
  }
  if ([ROLES.STUDENT, ROLES.INDIVIDUAL].includes(role)) return { ...base, self: true };
  throw ApiError.forbidden('Analytics are not available for this account');
}

function pickDefined(object = {}) {
  return Object.fromEntries(Object.entries(object ?? {}).filter(([, v]) => v != null));
}

export function requireStaff(viewer) {
  if (!viewer.admin && !viewer.teacher) throw ApiError.forbidden('Analytics are for staff only');
}

/** Extra attempt filter for teachers: only attempts made inside their batches. */
export function attemptScope(viewer) {
  if (!viewer.teacher) return {};
  return { batchIds: { $in: viewer.batchIds } };
}

/** Subjects a teacher may see in topic breakdowns; undefined means all. */
export function subjectScope(viewer) {
  return viewer.teacher ? viewer.subjectIds : undefined;
}

export function since(days) {
  return days ? new Date(Date.now() - days * 86_400_000) : null;
}
