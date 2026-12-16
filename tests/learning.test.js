import {
  compare,
  retention,
  discrimination,
  alertsFor,
  batchComparison,
} from '#modules/learning/metrics.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { metrics, summary, attempts, recommend, report } from '#modules/learning/metrics.js';
import { drawBlueprint, coverage, assertCoverage } from '#modules/exams/blueprint.js';
import { resolvePath } from '#modules/questions/curriculum.js';
const catalog = new Map(
  ['a', 'b', 'c', 'd'].map((key, i) => [
    key,
    { subjectId: 'math', isActive: true, parentId: i > 1 ? 'a' : null },
  ]),
);
test('one path or explicit primary, with secondary tags preserved', () => {
  const resolve = (topicIds, extra) =>
    resolvePath({ subjectId: 'math', topicIds, ...extra }, catalog);
  assert.deepEqual(resolve(['c']), {
    primaryTopicId: 'a',
    primarySubtopicId: 'c',
    topicIds: ['c', 'a'],
  });
  assert.equal(resolve(['a']).primarySubtopicId, null);
  assert.throws(() => resolve([]));
  assert.throws(() => resolve(['a', 'b']));
  assert.throws(() => resolve(['c', 'd']));
  assert.throws(() => resolve(['b', 'c'], { primaryTopicId: 'b', primarySubtopicId: 'c' }));
  assert.equal(resolve(['a', 'b'], { primaryTopicId: 'a' }).topicIds.length, 2);
});
const base = { topicId: 'a', subjectId: 'math' };
test('child draws reserve capacity inside exact parent difficulty quotas', () => {
  const targets = [
    {
      ...base,
      questionCount: 3,
      difficultyTargets: [
        { difficulty: 'easy', count: 1 },
        { difficulty: 'hard', count: 2 },
      ],
    },
    { ...base, subtopicId: 'c', questionCount: 1 },
  ];
  const pool = ['easy', 'hard', 'easy', 'hard'].map((difficulty, i) => ({
    ...base,
    difficulty,
    subtopicId: i < 2 ? 'c' : null,
    questionId: i,
  }));
  const rows = drawBlueprint(targets, pool);
  assert.equal(rows.length, 3);
  assertCoverage({ curriculumTargets: targets }, rows);
  assert.equal(coverage(targets, rows)[1].actual, 1);
  assert.throws(() => drawBlueprint(targets, pool.slice(0, 3)));
  assert.throws(() => assertCoverage({}, [rows[0], rows[0]]));
});
const rows = Array.from({ length: 10 }, (_, i) => ({
  ...base,
  studentId: 's',
  questionId: i,
  sourceQuestionId: i,
  paperId: i % 2,
  maximumMarks: 1,
  awardedMarks: i < 4 ? 1 : -0.5,
  outcome: i < 4 ? 'correct' : 'incorrect',
}));
test('skips and exclusions do not count as incorrect or add evidence', () => {
  const m = metrics([
    ...rows,
    { outcome: 'unanswered', awardedMarks: 0, maximumMarks: 1 },
    { outcome: 'excluded' },
  ]);
  assert.equal(m.accuracy, 40);
  assert.equal(m.classification, 'needs_improvement');
  assert.equal(m.negativeMarksLost, 3);
  assert.equal(m.totalQuestions, 11);
  assert.equal(metrics([]).accuracy, null);
  assert.equal(metrics(rows.slice(0, 9)).classification, 'insufficient_evidence');
  assert.equal(
    metrics(rows.map((r) => ({ ...r, paperId: 1 }))).classification,
    'insufficient_evidence',
  );
  assert.equal(
    metrics(rows.map((r) => ({ ...r, sourceQuestionId: 1 }))).classification,
    'insufficient_evidence',
  );
});
test('retake filters and student weighting', () => {
  const retakes = [...rows, ...rows].map((r, i) => ({
    ...r,
    startAt: i < 10 ? 1 : 2,
    attemptId: i < 10 ? 'a' : 'b',
  }));
  assert.equal(attempts(retakes).length, 10);
  assert.equal(attempts(retakes, 'latest')[0].attemptId, 'b');
  assert.equal(attempts(retakes, 'all').length, 20);
  const group = summary([...rows, { ...rows[0], studentId: 'b' }]);
  assert.equal(group.meanAccuracy, 70);
  assert.equal(group.helpRate, 100);
  assert.equal(group.insufficient, 1);
});
test('recommendations preserve totals and redistribute empty categories', () => {
  const list = report(rows).curriculum;
  for (const group of [true, false]) assert.equal(recommend(list, 17, group)[0].questionCount, 17);
  const result = recommend(
    ['needs_improvement', 'developing', 'strong', 'insufficient_evidence'].map(
      (classification, i) => ({ level: 'topic', topicId: i, classification, accuracy: 50 }),
    ),
    20,
    false,
  );
  assert.deepEqual(
    result.map((t) => t.questionCount),
    [10, 6, 2, 2],
  );
});

test('matches students and difficulty for retention and intervention comparisons', () => {
  const start = new Date('2026-01-01');
  const initial = { ...rows[0], submittedAt: start, difficulty: 'medium' };
  const late = { ...initial, outcome: 'incorrect', submittedAt: new Date('2026-01-08') };
  assert.equal(compare([initial], [{ ...late, studentId: 'someone else' }]), null);
  assert.equal(compare([initial], [{ ...late, difficulty: 'easy' }]), null);
  assert.equal(retention([initial, late])[0].change, -100);
  assert.equal(
    discrimination([
      { ...initial, otherScore: 1 },
      { ...late, otherScore: 0 },
    ]),
    1,
  );
  const topic = {
    difficulty: [],
    progress: [60, 40, 30].map((accuracy) => ({ accuracy, attempted: 6, skipRate: 35 })),
  };
  assert.equal(alertsFor(topic).length, 3);
});
test('compares only common paper versions and keeps students distinct', () => {
  const pairs = [
    { ...rows[0], batchIds: ['A'], snapshotVersion: 1 },
    { ...rows[1], paperId: rows[0].paperId, batchIds: ['B'], snapshotVersion: 2 },
  ];
  assert.equal(batchComparison(pairs, [{ id: 'A' }, { id: 'B' }])[0].papers, 0);
  pairs[1].snapshotVersion = 1;
  assert.equal(batchComparison(pairs, [{ id: 'A' }, { id: 'B' }])[0].papers, 1);
});
