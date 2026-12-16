import { MAX_SECTION_QUESTIONS } from '#config/constants.js';
import { ApiError } from '#utils/api-error.js';

export function sectionQuestionLimits(sections, targets, existingSections = []) {
  const saved = new Map(existingSections.map((section) => [section.id, section.questionLimit]));
  const limits = sections.map((section) => section.questionLimit ?? saved.get(section.id));
  if (
    sections.some((section) => section.questionLimit != null) &&
    limits.some((limit) => limit == null)
  ) {
    throw ApiError.unprocessable('Set a question limit for every section', {
      code: 'SECTION_QUESTION_LIMIT_REQUIRED',
      details: limits.flatMap((limit, index) =>
        limit == null
          ? [{ field: `sections.${index}.questionLimit`, message: 'Enter a question limit' }]
          : [],
      ),
    });
  }
  const subjectTotal = targets?.length
    ? targets.reduce((total, { count }) => total + count, 0)
    : null;
  const minimums = sections.map(
    (section, index) => limits[index] ?? Math.max(1, section.questions?.length ?? 0),
  );
  const required = minimums.reduce((total, limit) => total + limit, 0);
  if (subjectTotal != null && required > subjectTotal) {
    throw ApiError.unprocessable(
      `The section limits total ${required} questions, but the subject counts allow ${subjectTotal}.`,
      {
        code: 'SECTION_QUESTION_TOTAL_EXCEEDED',
        details: [
          {
            field: 'sectionQuestionLimits',
            message: `Section limits must total at most ${subjectTotal} questions.`,
          },
        ],
      },
    );
  }

  // Older clients and drafts can omit limits. Allocate their unused subject capacity across those sections.
  let unallocated = (subjectTotal ?? sections.length * MAX_SECTION_QUESTIONS) - required;
  let remaining = limits.filter((limit) => limit == null).length;
  return minimums.map((minimum, index) => {
    if (limits[index] != null) return limits[index];
    const extra = Math.min(MAX_SECTION_QUESTIONS - minimum, Math.floor(unallocated / remaining));
    unallocated -= extra;
    remaining -= 1;
    return minimum + extra;
  });
}
