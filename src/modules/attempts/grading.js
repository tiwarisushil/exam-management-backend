import { QUESTION_TYPES } from '#config/constants.js';

/**
 * Scores one student answer against the frozen snapshot answer key.
 * Multi-correct: exact set match (all-or-nothing) for v1.
 * Fill-blank: case-insensitive trim against any accepted string.
 */
export function scoreAnswer({ type, correctAnswer, value, marks, negativeMarks = 0 }) {
  if (value === null || value === undefined || value === '') {
    return { isCorrect: false, awardedMarks: 0, answered: false };
  }

  const correct = isCorrect({ type, correctAnswer, value });
  if (correct) return { isCorrect: true, awardedMarks: marks, answered: true };
  return {
    isCorrect: false,
    awardedMarks: negativeMarks > 0 ? -negativeMarks : 0,
    answered: true,
  };
}

function isCorrect({ type, correctAnswer, value }) {
  switch (type) {
    case QUESTION_TYPES.TRUE_FALSE:
      return value === correctAnswer;

    case QUESTION_TYPES.MCQ_SINGLE:
      return value === correctAnswer;

    case QUESTION_TYPES.MCQ_MULTI: {
      if (!Array.isArray(value) || !Array.isArray(correctAnswer)) return false;
      if (value.length !== correctAnswer.length) return false;
      const expected = new Set(correctAnswer.map(String));
      const given = new Set(value.map(String));
      if (expected.size !== given.size) return false;
      for (const key of expected) if (!given.has(key)) return false;
      return true;
    }

    case QUESTION_TYPES.FILL_BLANK: {
      const normalized = String(value).trim().toLowerCase();
      if (!normalized) return false;
      const accepted = Array.isArray(correctAnswer) ? correctAnswer : [correctAnswer];
      return accepted.some((entry) => String(entry).trim().toLowerCase() === normalized);
    }

    default:
      return false;
  }
}
