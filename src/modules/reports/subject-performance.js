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

/**
 * Topic summaries, each with its subtopics, from the curriculum path frozen
 * into the paper snapshot. Questions without a topic are left out.
 */
export function topicPerformanceForPaper(paper = [], answerRows = []) {
  const answers = new Map(answerRows.map((row) => [String(row.questionId), row]));
  const topics = new Map();

  for (const question of paper) {
    if (!question.topicId) continue;
    const id = String(question.topicId);
    const topic = topics.get(id) ?? {
      topicId: id,
      subjectId: question.subjectId ? String(question.subjectId) : null,
      subjectName: question.subjectName ?? question.subjectCode ?? 'Subject',
      name: question.topicName ?? 'Topic',
      earnedMarks: 0,
      possibleMarks: 0,
      questions: 0,
      subtopics: new Map(),
    };
    const possible = Number(question.marks) || 0;
    const earned = Number(answers.get(String(question.questionId))?.awardedMarks) || 0;
    topic.possibleMarks += possible;
    topic.earnedMarks += earned;
    topic.questions += 1;
    if (question.subtopicId) {
      const subId = String(question.subtopicId);
      const subtopic = topic.subtopics.get(subId) ?? {
        subtopicId: subId,
        name: question.subtopicName ?? 'Subtopic',
        earnedMarks: 0,
        possibleMarks: 0,
        questions: 0,
      };
      subtopic.possibleMarks += possible;
      subtopic.earnedMarks += earned;
      subtopic.questions += 1;
      topic.subtopics.set(subId, subtopic);
    }
    topics.set(id, topic);
  }

  return [...topics.values()].map((topic) => ({
    ...finalizeSubject(topic),
    subtopics: [...topic.subtopics.values()].map(finalizeSubject).sort(byName),
  })).sort(byTopic);
}

/** Lifetime topic and subtopic totals; `attempts` counts papers that tested each one. */
export function combineTopicPerformance(attempts = []) {
  const topics = new Map();
  for (const attempt of attempts) {
    for (const entry of attempt.topicPerformance ?? []) {
      const topic = topics.get(entry.topicId) ?? {
        topicId: entry.topicId,
        subjectId: entry.subjectId,
        subjectName: entry.subjectName,
        name: entry.name,
        earnedMarks: 0,
        possibleMarks: 0,
        questions: 0,
        attempts: 0,
        subtopics: new Map(),
      };
      topic.earnedMarks += Number(entry.earnedMarks) || 0;
      topic.possibleMarks += Number(entry.possibleMarks) || 0;
      topic.questions += entry.questions ?? 0;
      topic.attempts += 1;
      for (const sub of entry.subtopics ?? []) {
        const subtopic = topic.subtopics.get(sub.subtopicId) ?? {
          subtopicId: sub.subtopicId,
          name: sub.name,
          earnedMarks: 0,
          possibleMarks: 0,
          questions: 0,
          attempts: 0,
        };
        subtopic.earnedMarks += Number(sub.earnedMarks) || 0;
        subtopic.possibleMarks += Number(sub.possibleMarks) || 0;
        subtopic.questions += sub.questions ?? 0;
        subtopic.attempts += 1;
        topic.subtopics.set(sub.subtopicId, subtopic);
      }
      topics.set(entry.topicId, topic);
    }
  }
  return [...topics.values()].map((topic) => ({
    ...finalizeSubject(topic),
    subtopics: [...topic.subtopics.values()].map(finalizeSubject).sort(byName),
  })).sort(byTopic);
}

const byName = (left, right) => left.name.localeCompare(right.name);
const byTopic = (left, right) =>
  (left.subjectName ?? '').localeCompare(right.subjectName ?? '') || byName(left, right);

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
