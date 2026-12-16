/**
 * Pure helpers for the analytics pages. Every function here works on plain
 * numbers or rows so it can be unit tested without a database.
 */

export const round = (value, digits = 1) =>
  value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));

export const percent = (part, whole) => (whole ? (100 * part) / whole : null);

export function mean(values) {
  const list = values.filter(Number.isFinite);
  return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** Population standard deviation; null for fewer than two values. */
export function stdDev(values) {
  const list = values.filter(Number.isFinite);
  if (list.length < 2) return null;
  const avg = mean(list);
  return Math.sqrt(mean(list.map((value) => (value - avg) ** 2)));
}

/** Linear-interpolated percentile (0-100) of a list. */
export function quantile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const position = ((sorted.length - 1) * p) / 100;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/** Ten score bands: 0-9, 10-19, ... 90-100. */
export function scoreBands(percents) {
  const bands = Array.from({ length: 10 }, (_, index) => ({
    from: index * 10,
    to: index === 9 ? 100 : index * 10 + 9,
    label: index === 9 ? '90–100' : `${index * 10}–${index * 10 + 9}`,
    count: 0,
  }));
  for (const value of percents) {
    if (!Number.isFinite(value)) continue;
    bands[Math.min(9, Math.max(0, Math.floor(value / 10)))].count++;
  }
  return bands;
}

/**
 * Competition ranking ("1, 2, 2, 4"). Percentile is the share of other
 * participants who scored lower, counting ties as half.
 */
export function rankAll(entries, value = (entry) => entry.percent) {
  const scores = entries.map(value);
  return entries.map((entry, index) => {
    const mine = scores[index];
    let above = 0;
    let below = 0;
    let tied = 0;
    scores.forEach((other, otherIndex) => {
      if (otherIndex === index) return;
      if (other > mine) above++;
      else if (other < mine) below++;
      else tied++;
    });
    const others = scores.length - 1;
    return {
      ...entry,
      rank: above + 1,
      of: scores.length,
      percentile: others ? round((100 * (below + tied / 2)) / others) : 100,
    };
  });
}

/** Rank one score against a list of other participants' scores. */
export function rankAgainst(score, others) {
  const above = others.filter((other) => other > score).length;
  const below = others.filter((other) => other < score).length;
  const tied = others.length - above - below;
  return {
    rank: above + 1,
    of: others.length + 1,
    percentile: others.length ? round((100 * (below + tied / 2)) / others.length) : 100,
  };
}

export const DEFAULT_BANDS = { strong: 85, proficient: 70, developing: 50 };
export const MIN_EVIDENCE = 3;

/**
 * Plain-language performance band from a correct percentage.
 * Fewer than MIN_EVIDENCE questions returns "limited" so one lucky answer
 * never labels a topic as strong.
 */
export function band(correctPercent, questions, thresholds = DEFAULT_BANDS) {
  if (correctPercent == null || questions < MIN_EVIDENCE) return 'limited';
  if (correctPercent >= thresholds.strong) return 'strong';
  if (correctPercent >= thresholds.proficient) return 'good';
  if (correctPercent >= thresholds.developing) return 'fair';
  return 'needs_help';
}

/** Totals for a set of question rows from the learning projection. */
export function tally(rows) {
  let total = 0;
  let correct = 0;
  let incorrect = 0;
  let awarded = 0;
  let available = 0;
  let penalties = 0;
  const seconds = [];
  for (const row of rows) {
    if (row.outcome === 'excluded') continue;
    total++;
    if (row.outcome === 'correct') correct++;
    else if (row.outcome === 'incorrect') incorrect++;
    awarded += row.awardedMarks ?? 0;
    available += row.maximumMarks ?? 0;
    if (row.awardedMarks < 0) penalties -= row.awardedMarks;
    if (Number.isFinite(row.timeSpentSeconds) && row.timeSpentSeconds > 0)
      seconds.push(row.timeSpentSeconds);
  }
  const answered = correct + incorrect;
  return {
    questions: total,
    correct,
    wrong: incorrect,
    skipped: total - answered,
    correctPercent: round(percent(correct, total)),
    answeredPercent: round(percent(answered, total)),
    accuracy: round(percent(correct, answered)),
    marksPercent: round(percent(awarded, available)),
    penalties: round(penalties, 2),
    averageSeconds: round(mean(seconds)),
  };
}

export function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = key(row);
    if (k == null) continue;
    const id = String(k);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(row);
  }
  return map;
}

/** Subject → topic → subtopic breakdown with bands. */
export function curriculum(rows, thresholds) {
  const subjects = [...groupBy(rows, (r) => r.subjectId)].map(([subjectId, list]) => {
    const stats = tally(list);
    return {
      subjectId,
      name: list[0].subjectName ?? 'Subject',
      ...stats,
      band: band(stats.correctPercent, stats.questions, thresholds),
    };
  });
  const topics = [...groupBy(rows, (r) => r.topicId)].map(([topicId, list]) => {
    const stats = tally(list);
    return {
      topicId,
      subjectId: list[0].subjectId,
      subjectName: list[0].subjectName ?? 'Subject',
      name: list[0].topicName ?? 'Topic',
      ...stats,
      band: band(stats.correctPercent, stats.questions, thresholds),
      subtopics: [...groupBy(list, (r) => r.subtopicId)].map(([subtopicId, items]) => {
        const sub = tally(items);
        return {
          subtopicId,
          name: items[0].subtopicName ?? 'Subtopic',
          ...sub,
          band: band(sub.correctPercent, sub.questions, thresholds),
        };
      }),
    };
  });
  const difficulty = ['easy', 'medium', 'hard']
    .map((level) => ({ difficulty: level, ...tally(rows.filter((r) => r.difficulty === level)) }))
    .filter((row) => row.questions);
  return {
    subjects: subjects.sort((a, b) => a.name.localeCompare(b.name)),
    topics: topics.sort((a, b) => (a.correctPercent ?? 101) - (b.correctPercent ?? 101)),
    difficulty,
  };
}

function marksCell(rows, thresholds) {
  let earned = 0;
  let possible = 0;
  let questions = 0;
  const papers = new Set();
  for (const row of rows) {
    if (row.outcome === 'excluded') continue;
    earned += row.awardedMarks ?? 0;
    possible += row.maximumMarks ?? 0;
    questions++;
    if (row.paperId) papers.add(String(row.paperId));
  }
  const proficiency = possible > 0 ? Math.max(0, Math.min(100, (100 * earned) / possible)) : null;
  return {
    earnedMarks: round(earned, 2),
    possibleMarks: round(possible, 2),
    proficiencyPercent: round(proficiency, 2),
    questions,
    papers: papers.size,
    band: band(proficiency, questions, thresholds),
  };
}

/**
 * Marks-based proficiency of every student on every topic and subtopic,
 * the same measure as subject performance (earned / possible marks).
 * names: Map(studentId -> display name)
 */
export function studentTopicPerformance(rows, names, thresholds) {
  const topicMeta = new Map();
  for (const row of rows) {
    if (!row.topicId) continue;
    const topicId = String(row.topicId);
    const meta = topicMeta.get(topicId) ?? {
      topicId,
      name: row.topicName ?? 'Topic',
      subjectName: row.subjectName ?? 'Subject',
      subtopics: new Map(),
    };
    if (row.subtopicId)
      meta.subtopics.set(String(row.subtopicId), {
        subtopicId: String(row.subtopicId),
        name: row.subtopicName ?? 'Subtopic',
      });
    topicMeta.set(topicId, meta);
  }
  const students = [...groupBy(rows, (r) => r.studentId)].map(([studentId, list]) => ({
    studentId,
    name: names.get(studentId) ?? 'Student',
    topics: Object.fromEntries(
      [...groupBy(list, (r) => r.topicId)].map(([id, items]) => [id, marksCell(items, thresholds)]),
    ),
    subtopics: Object.fromEntries(
      [...groupBy(list, (r) => r.subtopicId)].map(([id, items]) => [id, marksCell(items, thresholds)]),
    ),
  }));
  const topics = [...topicMeta.values()]
    .map((t) => ({
      ...t,
      subtopics: [...t.subtopics.values()].sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.subjectName.localeCompare(b.subjectName) || a.name.localeCompare(b.name));
  return { topics, students: students.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Observed difficulty from the share of students who answered correctly. */
export function observedDifficulty(correctPercent) {
  if (correctPercent == null) return null;
  if (correctPercent >= 70) return 'easy';
  if (correctPercent >= 40) return 'medium';
  return 'hard';
}

/** Point-biserial correlation between getting this question right and the rest of the paper. */
export function discrimination(pairs) {
  const usable = pairs.filter((p) => Number.isFinite(p.rest));
  if (usable.length < 5) return null;
  const x = mean(usable.map((p) => (p.correct ? 1 : 0)));
  const y = mean(usable.map((p) => p.rest));
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (const p of usable) {
    const a = (p.correct ? 1 : 0) - x;
    const b = p.rest - y;
    xy += a * b;
    xx += a * a;
    yy += b * b;
  }
  return xx && yy ? round(xy / Math.sqrt(xx * yy), 2) : null;
}

/** Flags shown next to a question in the paper analysis. */
export function questionFlags(q, participants) {
  const flags = [];
  if (participants < 5) return flags;
  if (q.correctPercent != null && q.correctPercent < 20) flags.push('very_hard');
  if (q.correctPercent != null && q.correctPercent > 90) flags.push('very_easy');
  if (q.discrimination != null && q.discrimination < 0) flags.push('check_key');
  if (q.skippedPercent != null && q.skippedPercent >= 40) flags.push('often_skipped');
  if (
    q.difficulty &&
    q.observedDifficulty &&
    q.difficulty !== q.observedDifficulty &&
    Math.abs(['easy', 'medium', 'hard'].indexOf(q.difficulty) -
      ['easy', 'medium', 'hard'].indexOf(q.observedDifficulty)) === 2
  )
    flags.push('difficulty_mismatch');
  return flags;
}

/** Group attempts by student and keep the earliest attempt (used for fair ranking of mocks). */
export function firstAttempts(attempts) {
  const byStudent = new Map();
  for (const attempt of attempts) {
    const key = String(attempt.studentId) + ':' + String(attempt.paperId ?? '');
    const current = byStudent.get(key);
    if (!current || +new Date(attempt.startAt) < +new Date(current.startAt))
      byStudent.set(key, attempt);
  }
  return [...byStudent.values()];
}

/** Minutes used, capped at the server time limit. */
export function minutesUsed(attempt) {
  if (!attempt.startAt) return null;
  const end = Math.min(
    +new Date(attempt.submittedAt ?? attempt.serverEndAt),
    +new Date(attempt.serverEndAt ?? attempt.submittedAt),
  );
  const minutes = (end - +new Date(attempt.startAt)) / 60000;
  return Number.isFinite(minutes) && minutes >= 0 ? round(minutes) : null;
}

/** How the attempt ended: on time-out, after integrity warnings, or by the student. */
export function finishReason(attempt, warningLimit = 3) {
  if ((attempt.integrityWarningCount ?? 0) >= warningLimit) return 'integrity';
  if (!attempt.submittedAt) return 'time_up';
  return +new Date(attempt.submittedAt) >= +new Date(attempt.serverEndAt) - 5000
    ? 'time_up'
    : 'submitted';
}

/** Unpack learning_attempts.items into question rows. */
export function unpack(docs, { subjectIds } = {}) {
  const allowed = subjectIds ? new Set(subjectIds.map(String)) : null;
  const rows = [];
  for (const doc of docs) {
    let items;
    try {
      items = JSON.parse(doc.items);
    } catch {
      continue;
    }
    for (const item of items) {
      if (item.outcome === 'excluded') continue;
      if (allowed && !allowed.has(String(item.subjectId))) continue;
      rows.push({
        ...item,
        attemptId: String(doc.attemptId),
        studentId: String(doc.studentId),
        paperId: String(doc.paperId),
        submittedAt: doc.submittedAt,
      });
    }
  }
  return rows;
}
