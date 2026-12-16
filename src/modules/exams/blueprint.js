import { z } from 'zod';
import { objectIdSchema } from '#utils/validators.js';
import { ApiError } from '#utils/api-error.js';
import { Schema } from 'mongoose';

export const curriculumTargetsInput = z
  .array(
    z.object({
      subjectId: objectIdSchema,
      topicId: objectIdSchema,
      subtopicId: objectIdSchema.nullish(),
      questionCount: z.number().int().positive().max(10000),
      difficultyTargets: z
        .array(
          z.object({
            difficulty: z.enum(['easy', 'medium', 'hard']),
            count: z.number().int().nonnegative(),
          }),
        )
        .max(3)
        .default([]),
    }),
  )
  .max(1000)
  .optional();
const id = Schema.Types.ObjectId;
export const curriculumTargetsField = [
  {
    _id: false,
    subjectId: id,
    topicId: id,
    subtopicId: id,
    questionCount: Number,
    difficultyTargets: [{ _id: false, difficulty: String, count: Number }],
  },
];

export function coverage(targets, questions) {
  const seen = new Set();
  return targets.map((t) => {
    const key = [t.subjectId, t.topicId, t.subtopicId || ''].join('/');
    const levels = t.difficultyTargets ?? [];
    if (
      seen.has(key) ||
      new Set(levels.map((d) => d.difficulty)).size !== levels.length ||
      (levels.length && levels.reduce((s, d) => s + d.count, 0) !== t.questionCount)
    )
      throw ApiError.unprocessable(
        'Use unique targets and match difficulty totals to the target count.',
      );
    seen.add(key);
    const rows = questions.filter(
      (q) =>
        String(q.subjectId?._id ?? q.subjectId) === String(t.subjectId) &&
        String(q.topicId) === String(t.topicId) &&
        (!t.subtopicId || String(t.subtopicId) === String(q.subtopicId)),
    );
    const gaps = levels
      .map((d) => ({
        difficulty: d.difficulty,
        missing: d.count - rows.filter((q) => q.difficulty === d.difficulty).length,
      }))
      .filter((d) => d.missing);
    return {
      topicId: t.topicId,
      subtopicId: t.subtopicId,
      actual: rows.length,
      missing: t.questionCount - rows.length,
      gaps,
    };
  });
}
export function assertCoverage(paper, questions) {
  const ids = questions.map((q) => String(q.sourceQuestionId ?? q.questionId));
  if (new Set(ids).size !== ids.length) throw ApiError.unprocessable('Duplicate source question.');
  const details = coverage(paper.curriculumTargets ?? [], questions).filter(
    (r) => r.missing || r.gaps.length,
  );
  if (details.length)
    throw ApiError.unprocessable(
      'Review curriculum counts and difficulty targets before publishing.',
      { code: 'BLUEPRINT_MISMATCH', details },
    );
}

// Explicit child quotas reserve their own questions. A parent quota includes them.
export function drawBlueprint(targets, rows) {
  coverage(targets, []);
  const picked = [];
  for (const topicId of new Set(targets.map((t) => String(t.topicId)))) {
    const list = targets.filter((t) => String(t.topicId) === topicId);
    const root = list.find((t) => !t.subtopicId);
    const children = list.filter((t) => t.subtopicId);
    const pool = rows.filter(
      (r) => String(r.topicId) === topicId && String(r.subjectId) === String(list[0].subjectId),
    );
    const slots = [];
    const reserve = (target, n) => {
      if (n < 0) throw ApiError.unprocessable('Subtopic counts exceed their parent target.');
      const levels =
        target.subtopicId && target.difficultyTargets?.length
          ? target.difficultyTargets
          : [{ count: n }];
      for (const d of levels)
        for (let i = 0; i < d.count; i++) slots.push({ target, difficulty: d.difficulty });
    };
    for (const t of children) reserve(t, t.questionCount);
    if (root) reserve(root, root.questionCount - children.reduce((s, t) => s + t.questionCount, 0));
    const capacity = new Map(
      root?.difficultyTargets?.length
        ? root.difficultyTargets.map((d) => [d.difficulty, d.count])
        : ['easy', 'medium', 'hard'].map((k) => [k, slots.length]),
    );
    const buckets = new Map();
    for (const r of pool) {
      const child = children.find((t) => String(t.subtopicId) === String(r.subtopicId));
      const key = [child?.subtopicId, r.difficulty].join('/');
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(r);
    }
    const assigned = new Map(),
      missing = [];
    function put(slot, visited) {
      for (const [level, limit] of capacity) {
        if (!limit || visited.has(level) || (slot.difficulty && slot.difficulty !== level))
          continue;
        const bucket = buckets.get([slot.target.subtopicId, level].join('/'));
        if (!bucket?.length) continue;
        const occupied = assigned.get(level) ?? [];
        assigned.set(level, occupied);
        visited.add(level);
        if (occupied.length === limit) {
          const index = occupied.findIndex((old) => put(old, visited));
          if (index === -1) continue;
          const [old] = occupied.splice(index, 1);
          old.bucket.push(old.row);
        }
        occupied.push({ ...slot, bucket, row: bucket.pop() });
        return true;
      }
      return false;
    }
    for (const slot of slots) if (!put(slot, new Set())) missing.push(slot);
    if (missing.length)
      throw ApiError.unprocessable(
        'Short by ' +
          missing.length +
          ' questions for topic ' +
          topicId +
          '. Review the difficulty and subtopic inventory.',
      );
    for (const values of assigned.values()) picked.push(...values.map((a) => a.row));
  }
  if (coverage(targets, picked).some((r) => r.missing || r.gaps.length))
    throw ApiError.unprocessable('Inconsistent blueprint targets.');
  return picked;
}
