import { MARKING_SCHEMES } from '#config/constants.js';
import { ApiError } from '#utils/api-error.js';
import { sectionQuestionLimits } from './section-question-limits.js';

/**
 * The one place that decides a question's marks inside a paper. Grading,
 * snapshots and totals all go through `resolveMarks`, so the marking schemes can
 * never be mixed within a paper.
 */
export function resolveMarks(scheme, section, entry, paper) {
  if (scheme === MARKING_SCHEMES.PAPER) {
    return { marks: paper.marksPerQuestion, negativeMarks: paper.negativeMarksPerQuestion ?? 0 };
  }
  if (scheme === MARKING_SCHEMES.QUESTION) {
    return { marks: entry.marks ?? 0, negativeMarks: entry.negativeMarks ?? 0 };
  }
  return {
    marks: section?.marksPerQuestion ?? 0,
    negativeMarks: section?.negativeMarksPerQuestion ?? 0,
  };
}

/**
 * Validates a paper payload against its scheme and returns the values to
 * store. Values that belong to the other scheme are dropped rather than kept
 * dormant, so switching schemes later cannot resurrect stale numbers.
 */
export function normalizePaperMarking(
  { markingScheme, sections, marksPerQuestion, negativeMarksPerQuestion = 0 },
  { existingSections = [], subjectQuestionTargets } = {},
) {
  const issues = [];
  const limitIssues = [];
  const limits = sectionQuestionLimits(sections, subjectQuestionTargets, existingSections);
  const bySection = markingScheme === MARKING_SCHEMES.SECTION;

  const whole = markingScheme === MARKING_SCHEMES.PAPER;
  if (whole && marksPerQuestion == null) {
    issues.push({ field: 'marksPerQuestion', message: 'Set marks per question' });
  } else if (whole && negativeMarksPerQuestion > marksPerQuestion) {
    issues.push({ field: 'negativeMarksPerQuestion', message: 'Penalty exceeds awarded marks' });
  }
  const normalized = sections.map((section, sectionIndex) => {
    const questionLimit = limits[sectionIndex];
    if (section.questions.length > questionLimit) {
      limitIssues.push({
        field: `sections.${sectionIndex}.questionLimit`,
        message: `This section can hold up to ${questionLimit} questions`,
      });
    }
    const base = {
      ...(section.id ? { id: section.id } : {}),
      title: section.title,
      instructions: section.instructions,
      questionLimit,
    };

    if (whole) {
      return {
        ...base,
        questions: section.questions.map(({ questionId, source }) => ({ questionId, source })),
      };
    }
    if (bySection) {
      const marks = section.marksPerQuestion;
      const negative = section.negativeMarksPerQuestion ?? 0;

      if (marks === undefined || marks === null) {
        issues.push({
          field: `sections.${sectionIndex}.marksPerQuestion`,
          message: 'Set marks per question',
        });
      } else if (negative > marks) {
        issues.push({
          field: `sections.${sectionIndex}.negativeMarksPerQuestion`,
          message: `Cannot exceed the ${marks} marks awarded`,
        });
      }

      return {
        ...base,
        marksPerQuestion: marks ?? 0,
        negativeMarksPerQuestion: negative,
        questions: section.questions.map(({ questionId, source }) => ({
          questionId,
          ...(source ? { source } : {}),
        })),
      };
    }

    return {
      ...base,
      questions: section.questions.map((entry, questionIndex) => {
        const field = `sections.${sectionIndex}.questions.${questionIndex}`;
        const negative = entry.negativeMarks ?? 0;

        if (entry.marks === undefined || entry.marks === null) {
          issues.push({ field: `${field}.marks`, message: 'Set marks for this question' });
        } else if (negative > entry.marks) {
          issues.push({
            field: `${field}.negativeMarks`,
            message: `Cannot exceed the ${entry.marks} marks awarded`,
          });
        }

        return {
          questionId: entry.questionId,
          ...(entry.source ? { source: entry.source } : {}),
          marks: entry.marks ?? 0,
          negativeMarks: negative,
        };
      }),
    };
  });

  if (limitIssues.length > 0) {
    throw ApiError.unprocessable('A section exceeds its question limit', {
      code: 'SECTION_QUESTION_LIMIT_REACHED',
      details: limitIssues,
    });
  }
  if (issues.length > 0) {
    throw ApiError.unprocessable('Some marks are missing or invalid', {
      code: 'INVALID_MARKING',
      details: issues,
    });
  }

  return normalized;
}

/** Sum of the marks every question in the paper can earn. */
export function totalMarksOf(scheme, sections, questions, paper) {
  const sectionById = new Map(sections.map((section) => [String(section._id), section]));
  return questions.reduce(
    (sum, entry) =>
      sum + resolveMarks(scheme, sectionById.get(String(entry.sectionId)), entry, paper).marks,
    0,
  );
}
