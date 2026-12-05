import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { QUESTION_TYPES } from '#config/constants.js';
import { scoreAnswer } from '#modules/attempts/grading.js';

describe('scoreAnswer', () => {
  it('scores true/false', () => {
    assert.deepEqual(
      scoreAnswer({
        type: QUESTION_TYPES.TRUE_FALSE,
        correctAnswer: true,
        value: true,
        marks: 2,
        negativeMarks: 1,
      }),
      { isCorrect: true, awardedMarks: 2, answered: true },
    );
    assert.deepEqual(
      scoreAnswer({
        type: QUESTION_TYPES.TRUE_FALSE,
        correctAnswer: true,
        value: false,
        marks: 2,
        negativeMarks: 1,
      }),
      { isCorrect: false, awardedMarks: -1, answered: true },
    );
  });

  it('scores multi-correct as exact set match', () => {
    const base = {
      type: QUESTION_TYPES.MCQ_MULTI,
      correctAnswer: ['a', 'c'],
      marks: 4,
      negativeMarks: 0,
    };
    assert.equal(scoreAnswer({ ...base, value: ['c', 'a'] }).isCorrect, true);
    assert.equal(scoreAnswer({ ...base, value: ['a'] }).isCorrect, false);
    assert.equal(scoreAnswer({ ...base, value: ['a', 'b', 'c'] }).isCorrect, false);
  });

  it('normalizes fill-blank answers', () => {
    const result = scoreAnswer({
      type: QUESTION_TYPES.FILL_BLANK,
      correctAnswer: ['photosynthesis', 'photo synthesis'],
      value: '  Photosynthesis ',
      marks: 1,
      negativeMarks: 0,
    });
    assert.equal(result.isCorrect, true);
    assert.equal(result.awardedMarks, 1);
  });

  it('treats empty as unanswered with zero marks', () => {
    assert.deepEqual(
      scoreAnswer({
        type: QUESTION_TYPES.MCQ_SINGLE,
        correctAnswer: 'a',
        value: null,
        marks: 3,
        negativeMarks: 1,
      }),
      { isCorrect: false, awardedMarks: 0, answered: false },
    );
  });
});
