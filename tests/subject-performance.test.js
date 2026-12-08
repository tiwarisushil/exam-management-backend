import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  combineSubjectPerformance,
  subjectPerformanceForPaper,
} from '#modules/reports/subject-performance.js';

describe('subject performance', () => {
  it('sums earned and possible marks by frozen subject and keeps penalties visible', () => {
    const result = subjectPerformanceForPaper(
      [
        {
          questionId: 'q1',
          subjectId: 'math',
          subjectName: 'Mathematics',
          subjectCode: 'MATH',
          marks: 2,
        },
        {
          questionId: 'q2',
          subjectId: 'math',
          subjectName: 'Mathematics',
          subjectCode: 'MATH',
          marks: 2,
        },
        {
          questionId: 'q3',
          subjectId: 'english',
          subjectName: 'English',
          subjectCode: 'ENG',
          marks: 1,
        },
      ],
      [
        { questionId: 'q1', awardedMarks: 2 },
        { questionId: 'q2', awardedMarks: -1 },
        { questionId: 'q3', awardedMarks: 0 },
      ],
    );

    assert.deepEqual(result, [
      {
        subjectId: 'english',
        code: 'ENG',
        name: 'English',
        earnedMarks: 0,
        possibleMarks: 1,
        proficiencyPercent: 0,
      },
      {
        subjectId: 'math',
        code: 'MATH',
        name: 'Mathematics',
        earnedMarks: 1,
        possibleMarks: 4,
        proficiencyPercent: 25,
      },
    ]);
  });

  it('weights cumulative proficiency by possible marks and caps it at 100%', () => {
    const result = combineSubjectPerformance([
      {
        subjectPerformance: [
          { subjectId: 'math', code: 'MATH', name: 'Math', earnedMarks: 2, possibleMarks: 4 },
        ],
      },
      {
        subjectPerformance: [
          {
            subjectId: 'math',
            code: 'MATH',
            name: 'Mathematics',
            earnedMarks: 6,
            possibleMarks: 4,
          },
        ],
      },
    ]);

    assert.deepEqual(result, [
      {
        subjectId: 'math',
        code: 'MATH',
        name: 'Math',
        earnedMarks: 8,
        possibleMarks: 8,
        attempts: 2,
        proficiencyPercent: 100,
      },
    ]);
  });

  it('ignores older snapshots that do not contain a subject', () => {
    assert.deepEqual(
      subjectPerformanceForPaper(
        [{ questionId: 'old', marks: 2 }],
        [{ questionId: 'old', awardedMarks: 1 }],
      ),
      [],
    );
  });
});
