import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { studentTopicPerformance } from '#modules/insights/stats.js';
import {
  combineTopicPerformance,
  topicPerformanceForPaper,
} from '#modules/reports/subject-performance.js';

const paper = [
  { questionId: 'q1', subjectId: 'm', subjectName: 'Maths', topicId: 'alg', topicName: 'Algebra', subtopicId: 'lin', subtopicName: 'Linear', marks: 2 },
  { questionId: 'q2', subjectId: 'm', subjectName: 'Maths', topicId: 'alg', topicName: 'Algebra', subtopicId: 'quad', subtopicName: 'Quadratic', marks: 2 },
  { questionId: 'q3', subjectId: 'm', subjectName: 'Maths', topicId: 'geo', topicName: 'Geometry', marks: 4 },
  { questionId: 'q4', subjectId: 'm', subjectName: 'Maths', marks: 1 },
];

describe('topic performance', () => {
  it('sums marks per topic and subtopic, skips unclassified questions and keeps penalties', () => {
    const result = topicPerformanceForPaper(paper, [
      { questionId: 'q1', awardedMarks: 2 },
      { questionId: 'q2', awardedMarks: -0.5 },
      { questionId: 'q3', awardedMarks: 1 },
      { questionId: 'q4', awardedMarks: 1 },
    ]);
    assert.deepEqual(
      result.map(({ topicId, earnedMarks, possibleMarks, proficiencyPercent, questions }) => ({
        topicId,
        earnedMarks,
        possibleMarks,
        proficiencyPercent,
        questions,
      })),
      [
        { topicId: 'alg', earnedMarks: 1.5, possibleMarks: 4, proficiencyPercent: 37.5, questions: 2 },
        { topicId: 'geo', earnedMarks: 1, possibleMarks: 4, proficiencyPercent: 25, questions: 1 },
      ],
    );
    assert.deepEqual(
      result[0].subtopics.map((s) => [s.subtopicId, s.earnedMarks, s.proficiencyPercent]),
      [
        ['lin', 2, 100],
        ['quad', -0.5, 0],
      ],
    );
    assert.deepEqual(result[1].subtopics, []);
  });

  it('combines attempts and counts the papers that tested each topic and subtopic', () => {
    const first = topicPerformanceForPaper(paper, [{ questionId: 'q1', awardedMarks: 2 }]);
    const second = topicPerformanceForPaper(paper.slice(0, 1), [{ questionId: 'q1', awardedMarks: 0 }]);
    const [algebra, geometry] = combineTopicPerformance([
      { topicPerformance: first },
      { topicPerformance: second },
    ]);
    assert.equal(algebra.attempts, 2);
    assert.equal(algebra.earnedMarks, 2);
    assert.equal(algebra.possibleMarks, 6);
    assert.equal(algebra.subtopics.find((s) => s.subtopicId === 'lin').attempts, 2);
    assert.equal(algebra.subtopics.find((s) => s.subtopicId === 'quad').attempts, 1);
    assert.equal(geometry.attempts, 1);
  });

  it('builds a student by topic matrix with levels for teachers', () => {
    const row = (studentId, paperId, topicId, subtopicId, awardedMarks) => ({
      studentId,
      paperId,
      topicId,
      topicName: topicId,
      subjectName: 'Maths',
      subtopicId,
      subtopicName: subtopicId,
      awardedMarks,
      maximumMarks: 1,
      outcome: awardedMarks > 0 ? 'correct' : 'incorrect',
    });
    const rows = [
      ...[1, 1, 1, 1].map((m) => row('a', 'p1', 'alg', 'lin', m)),
      ...[0, 0, 1].map((m, i) => row('b', 'p' + i, 'alg', 'quad', m)),
    ];
    const { topics, students } = studentTopicPerformance(rows, new Map([['a', 'Asha'], ['b', 'Bilal']]));
    assert.deepEqual(topics[0].subtopics.map((s) => s.subtopicId), ['lin', 'quad']);
    const [asha, bilal] = students;
    assert.equal(asha.topics.alg.band, 'strong');
    assert.equal(asha.topics.alg.papers, 1);
    assert.equal(bilal.topics.alg.proficiencyPercent, 33.33);
    assert.equal(bilal.topics.alg.band, 'needs_help');
    assert.equal(bilal.topics.alg.papers, 3);
    assert.equal(bilal.subtopics.lin, undefined);
  });
});
