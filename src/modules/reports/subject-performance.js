/** Subject summaries are derived from the marks frozen into a published paper. */
export function subjectPerformanceForPaper(paper = [], answerRows = []) {
  const answers = new Map(answerRows.map((row) => [String(row.questionId), row]));
  const subjects = new Map();

  for (const question of paper) {
    if (!question.subjectId) continue;
    const id = String(question.subjectId);
    const subject = subjects.get(id) ?? {
      subjectId: id,
      code: question.subjectCode ?? '',
      name: question.subjectName ?? question.subjectCode ?? 'Subject',
      earnedMarks: 0,
      possibleMarks: 0,
    };
    subject.possibleMarks += Number(question.marks) || 0;
    subject.earnedMarks += Number(answers.get(String(question.questionId))?.awardedMarks) || 0;
    subjects.set(id, subject);
  }

  return [...subjects.values()]
    .map(finalizeSubject)
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function combineSubjectPerformance(attempts = []) {
  const subjects = new Map();
  for (const attempt of attempts) {
    for (const entry of attempt.subjectPerformance ?? []) {
      const subject = subjects.get(entry.subjectId) ?? {
        subjectId: entry.subjectId,
        code: entry.code ?? '',
        name: entry.name ?? entry.code ?? 'Subject',
        earnedMarks: 0,
        possibleMarks: 0,
        attempts: 0,
      };
      subject.earnedMarks += Number(entry.earnedMarks) || 0;
      subject.possibleMarks += Number(entry.possibleMarks) || 0;
      subject.attempts += 1;
      // Input histories are newest first, so retain the latest frozen label.
      if (subject.attempts === 1) {
        subject.code = entry.code ?? '';
        subject.name = entry.name ?? entry.code ?? 'Subject';
      }
      subjects.set(entry.subjectId, subject);
    }
  }

  return [...subjects.values()]
    .map(finalizeSubject)
    .sort((left, right) => left.name.localeCompare(right.name));
}

function finalizeSubject(subject) {
  const earnedMarks = round(subject.earnedMarks);
  const possibleMarks = round(subject.possibleMarks);
  const proficiencyPercent =
    possibleMarks > 0 ? round(Math.max(0, Math.min(100, (earnedMarks / possibleMarks) * 100))) : 0;
  return { ...subject, earnedMarks, possibleMarks, proficiencyPercent };
}

function round(value) {
  return Number(value.toFixed(2));
}
