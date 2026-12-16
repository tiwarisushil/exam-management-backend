const percent = (a, b) => (b ? (100 * a) / b : null);
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
export const defaults = {
  strong: 85,
  proficient: 70,
  developing: 50,
  completion: 70,
  minQuestions: 10,
  minPapers: 2,
};
export function groups(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = String(key(row));
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  return map;
}
export function attempts(rows, mode = 'first') {
  if (mode === 'all') return rows;
  return [...groups(rows, (r) => [r.studentId, r.paperId]).values()].flatMap((list) => {
    const ordered = [...groups(list, (r) => r.attemptId).values()].sort(
      (a, b) =>
        +a[0].startAt - +b[0].startAt ||
        String(a[0].attemptId).localeCompare(String(b[0].attemptId)),
    );
    return ordered.at(mode === 'latest' ? -1 : 0);
  });
}
export function metrics(rows, config = defaults) {
  const eligible = rows.filter((r) => r.outcome !== 'excluded');
  const answered = eligible.filter((r) => ['correct', 'incorrect'].includes(r.outcome));
  const totalQuestions = eligible.length,
    attempted = answered.length,
    correct = answered.filter((r) => r.outcome === 'correct').length;
  const accuracy = percent(correct, attempted),
    attemptRate = percent(attempted, totalQuestions);
  const distinctQuestionsAttempted = new Set(
    answered.map((r) => String(r.sourceQuestionId ?? r.questionId)),
  ).size;
  const papersAssessed = new Set(answered.map((r) => String(r.paperId))).size;
  const n = distinctQuestionsAttempted;
  const classification =
    n < config.minQuestions || papersAssessed < config.minPapers
      ? 'insufficient_evidence'
      : accuracy >= config.strong
        ? 'strong'
        : accuracy >= config.proficient
          ? 'proficient'
          : accuracy >= config.developing
            ? 'developing'
            : 'needs_improvement';
  const sum = (key) => eligible.reduce((s, r) => s + r[key], 0);
  return {
    totalQuestions,
    attempted,
    correct,
    incorrect: attempted - correct,
    unanswered: totalQuestions - attempted,
    accuracy,
    attemptRate,
    correctResponseRate: percent(correct, totalQuestions),
    marksPercentage: percent(sum('awardedMarks'), sum('maximumMarks')),
    skipRate: percent(totalQuestions - attempted, totalQuestions),
    negativeMarksLost: eligible.reduce((s, r) => s + Math.max(0, -r.awardedMarks), 0),
    averageSeconds: mean(eligible.map((r) => r.timeSpentSeconds).filter(Number.isFinite)),
    distinctQuestionsAttempted,
    papersAssessed,
    classification,
    lowCompletion: attemptRate !== null && attemptRate < config.completion,
    evidenceLevel: n < 5 ? 'insufficient' : n < 10 ? 'preliminary' : n < 20 ? 'moderate' : 'higher',
  };
}

export function summary(rows, config = defaults) {
  const stats = metrics(rows, config);
  const students = [...groups(rows, (r) => r.studentId)].map(([studentId, list]) => ({
    studentId,
    ...metrics(list, config),
  }));
  const sufficient = students.filter((s) => s.classification !== 'insufficient_evidence');
  const needingHelp = sufficient.filter((s) => s.classification === 'needs_improvement').length;
  const helpRate = percent(needingHelp, sufficient.length);
  const progress = [
    ...groups(rows, (r) => (r.attemptId && students.length === 1 ? r.attemptId : r.paperId)),
  ]
    .map(([, list]) => ({
      paperId: list[0].paperId,
      attemptId: students.length === 1 ? list[0].attemptId : null,
      date: new Date(list.reduce((max, r) => Math.max(max, +r.submittedAt || 0), 0)),
      coverage: [...new Set(list.map((r) => [r.topicId, r.subtopicId, r.difficulty].join('/')))]
        .sort()
        .join('|'),
      ...metrics(list, config),
    }))
    .sort((a, b) => a.date - b.date);
  progress.forEach((p, i) => {
    p.coverageChanged = i > 0 && progress[i - 1].coverage !== p.coverage;
  });
  for (const p of progress) delete p.coverage;
  const [prev, last] = progress.slice(-2);
  return {
    ...stats,
    students,
    progress,
    improvementPercentagePoints:
      prev?.accuracy != null && last?.accuracy != null ? last.accuracy - prev.accuracy : null,
    meanAccuracy: mean(students.map((s) => s.accuracy).filter(Number.isFinite)),
    needingHelp,
    helpRate,
    insufficient: students.length - sufficient.length,
    priority:
      helpRate === null
        ? 'insufficient'
        : helpRate >= 40
          ? 'high'
          : helpRate >= 20
            ? 'medium'
            : 'low',
  };
}
function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}
export function report(rows, config = defaults) {
  const baselines = new Map(
    [...groups(rows, (r) => [r.subjectId, r.difficulty])].map(([key, list]) => [
      key,
      median(list.map((r) => r.timeSpentSeconds)),
    ]),
  );
  const curriculum = [];
  for (const level of ['subject', 'topic', 'subtopic']) {
    for (const list of groups(
      rows.filter((r) => r[level + 'Id']),
      (r) => r[level + 'Id'],
    ).values()) {
      const q = list.at(-1);
      curriculum.push({
        level,
        subjectId: q.subjectId,
        subjectName: q.subjectName,
        ...(level !== 'subject' && { topicId: q.topicId, topicName: q.topicName }),
        ...(level === 'subtopic' && { subtopicId: q.subtopicId, subtopicName: q.subtopicName }),
        ...summary(list, config),
        difficulty: [...groups(list, (r) => r.difficulty ?? 'unknown')].map(([difficulty, set]) => {
          const stats = metrics(set, config);
          const baseline = baselines.get(String([q.subjectId, difficulty]));
          const timed = set.filter((r) => Number.isFinite(r.timeSpentSeconds));
          const seconds = median(timed.map((r) => r.timeSpentSeconds));
          const fast = seconds <= baseline;
          const suggestion =
            timed.length < 10 ||
            baseline == null ||
            stats.classification === 'insufficient_evidence'
              ? null
              : stats.accuracy >= 70
                ? fast
                  ? 'Advanced practice'
                  : 'Timed practice'
                : fast
                  ? 'Review answer selection'
                  : 'Review concepts';
          return { difficulty, ...stats, medianSeconds: seconds, baseline, suggestion };
        }),
      });
    }
  }
  return { overview: summary(rows, config), curriculum };
}
export function allocate(items, count) {
  const total = items.reduce((s, r) => s + r.weight, 0);
  if (!total) return [];
  const rows = items
    .map((r) => {
      const exact = (count * r.weight) / total;
      return { ...r, questionCount: Math.floor(exact), remainder: exact % 1 };
    })
    .sort((a, b) => b.remainder - a.remainder);
  const left = count - rows.reduce((s, r) => s + r.questionCount, 0);
  for (let i = 0; i < left; i++) rows[i].questionCount++;
  return rows.filter((r) => r.questionCount);
}
export function recommend(curriculum, count, group) {
  const topics = curriculum.filter((r) => r.level === 'topic');
  const category = (r) =>
    ['strong', 'proficient'].includes(r.classification) ? 'revision' : r.classification;
  const weight = { needs_improvement: 50, developing: 30, revision: 10, insufficient_evidence: 10 };
  const targets = group
    ? allocate(
        topics.map((r) => ({ ...r, weight: r.helpRate ?? 0 })),
        count,
      )
    : allocate(
        [...groups(topics, category)].map(([key, list]) => ({ list, weight: weight[key] })),
        count,
      ).flatMap(({ list, questionCount }) =>
        allocate(
          list
            .sort((a, b) => a.accuracy - b.accuracy)
            .map((r) => ({ ...r, weight: 101 - (r.accuracy ?? 0) })),
          questionCount,
        ),
      );
  return targets.map(({ subjectId, topicId, topicName, questionCount }) => ({
    subjectId,
    topicId,
    topicName,
    questionCount,
  }));
}

// Compare only student, subtopic and difficulty strata represented on both sides.
export function compare(before, after) {
  const key = (r) => [r.studentId, r.topicId, r.subtopicId, r.difficulty];
  const first = groups(before, key),
    last = groups(after, key);
  const pairs = [];
  for (const [k, a] of first) {
    const b = last.get(k);
    if (!b) continue;
    const used = new Set(a.map((r) => String(r.sourceQuestionId)));
    const fresh = b.filter((r) => !used.has(String(r.sourceQuestionId)));
    const x = metrics(a),
      y = metrics(fresh.length ? fresh : b);
    if (x.accuracy != null && y.accuracy != null)
      pairs.push({
        before: x.accuracy,
        after: y.accuracy,
        count: y.attempted,
        studentId: a[0].studentId,
      });
  }
  if (!pairs.length) return null;
  const from = mean(pairs.map((p) => p.before)),
    to = mean(pairs.map((p) => p.after));
  return {
    before: from,
    after: to,
    change: to - from,
    questions: pairs.reduce((s, p) => s + p.count, 0),
    students: new Set(pairs.map((p) => String(p.studentId))).size,
  };
}
export function retention(rows) {
  const day = 86400000;
  const start = +rows[0]?.submittedAt;
  const first = rows.filter((r) => +r.submittedAt < start + day);
  return [7, 14, 30].flatMap((days) => {
    const later = rows.filter(
      (r) => +r.submittedAt >= start + days * day && +r.submittedAt < start + (days + 3) * day,
    );
    const change = compare(first, later);
    return change ? [{ days, ...change }] : [];
  });
}
export function alertsFor(topic, skip = 30) {
  const recent = topic.progress.filter((r) => r.accuracy != null && r.attempted >= 5).slice(-3);
  const last = recent.slice(-2);
  const alerts = [];
  if (last.length === 2 && last.every((r) => r.accuracy < 50)) alerts.push('Repeated low accuracy');
  if (
    recent.length === 3 &&
    !recent.some((p) => p.coverageChanged) &&
    recent[0].accuracy > recent[1].accuracy &&
    recent[1].accuracy > recent[2].accuracy
  )
    alerts.push('Declining accuracy');
  if (topic.progress.length >= 2 && topic.progress.slice(-2).every((r) => r.skipRate >= skip))
    alerts.push('Repeated high skip rate');
  if (
    topic.difficulty.some(
      (d) => d.difficulty === 'easy' && d.classification === 'needs_improvement',
    )
  )
    alerts.push('Review foundational questions');
  return alerts;
}
export function discrimination(rows) {
  const pairs = rows.filter((r) => Number.isFinite(r.otherScore));
  const x = mean(pairs.map((r) => Number(r.outcome === 'correct'))),
    y = mean(pairs.map((r) => r.otherScore));
  let xy = 0,
    xx = 0,
    yy = 0;
  for (const r of pairs) {
    const a = Number(r.outcome === 'correct') - x,
      b = r.otherScore - y;
    xy += a * b;
    xx += a * a;
    yy += b * b;
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : null;
}
export function batchComparison(rows, batches) {
  if (batches.length < 2) return [];
  const lists = batches.map((b) =>
    rows.filter((r) => r.batchIds.some((id) => String(id) === String(b.id))),
  );
  const version = (r) => [r.paperId, r.snapshotVersion].join('/');
  const sets = lists.map((list) => new Set(list.map(version)));
  const common = [...sets[0]].filter((k) => sets.every((s) => s.has(k)));
  return lists.map((list, index) => {
    const selected = list.filter((r) => common.includes(version(r)));
    return {
      ...batches[index],
      papers: common.length,
      accuracy: summary(selected).meanAccuracy,
      subjects: [...groups(selected, (r) => r.subjectId)].map(([, items]) => ({
        name: items[0].subjectName,
        accuracy: summary(items).meanAccuracy,
      })),
    };
  });
}
