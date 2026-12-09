import { AttemptAnswer } from '#modules/attempts/attempt-answer.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import { Subject } from '#modules/subjects/subject.model.js';

export async function subjectResults(
  paperFilter,
  attemptFilter,
  { page, limit, mock, enrolledSince },
) {
  const [pagination] = await ExamAttempt.aggregate([
    { $match: { ...paperFilter, ...attemptFilter } },
    { $sort: { startAt: -1, _id: -1 } },
    { $group: { _id: '$studentId', latest: { $first: '$$ROOT' } } },
    ...(enrolledSince
      ? [
          {
            $lookup: {
              from: MockExamEnrolment.collection.name,
              localField: '_id',
              foreignField: 'studentId',
              let: { started: '$latest.startAt' },
              pipeline: [
                {
                  $match: {
                    mockExamId: paperFilter.mockExamId,
                    enrolledAt: { $gte: enrolledSince },
                    $expr: { $lte: ['$enrolledAt', '$$started'] },
                  },
                },
                { $project: { _id: 1 } },
              ],
              as: 'enrolment',
            },
          },
          { $match: { 'enrolment.0': { $exists: true } } },
        ]
      : []),
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        pipeline: [{ $project: { fullName: 1 } }],
        as: 'student',
      },
    },
    { $set: { name: { $ifNull: [{ $first: '$student.fullName' }, 'Unknown student'] } } },
    { $sort: { name: 1, _id: 1 } },
    {
      $facet: {
        items: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          {
            $project: {
              _id: '$latest._id',
              studentId: '$_id',
              name: 1,
              snapshotVersion: '$latest.snapshotVersion',
              status: '$latest.status',
              startAt: '$latest.startAt',
            },
          },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ]).collation({ locale: 'en' });
  const { items } = pagination;
  const Snapshot = mock ? MockExamSnapshot : ExamSnapshot;
  const versions = items.map((row) => row.snapshotVersion);
  const [snapshots, latest, answers] = await Promise.all([
    Snapshot.find({ ...paperFilter, version: { $in: versions } })
      .select('version paper.questionId paper.subjectId paper.subjectName')
      .lean(),
    Snapshot.findOne(paperFilter)
      .sort('-version')
      .select('paper.questionId paper.subjectId paper.subjectName')
      .lean(),
    AttemptAnswer.find({
      attemptId: { $in: items.filter((row) => row.status === 'graded').map((row) => row._id) },
    })
      .select('attemptId questionId isCorrect')
      .lean(),
  ]);
  const papers = new Map(snapshots.map((snapshot) => [snapshot.version, snapshot.paper]));
  const columns = new Map();
  for (const snapshot of [...(latest ? [latest] : []), ...snapshots]) {
    for (const question of snapshot.paper) {
      const key = subjectKey(question);
      if (!columns.has(key) || !columns.get(key)) columns.set(key, question.subjectName);
    }
  }
  const missingNames = [...columns]
    .filter(([id, name]) => id !== 'unclassified' && !name)
    .map(([id]) => id);
  for (const subject of await Subject.find({ _id: { $in: missingNames } })
    .select('name')
    .lean()) {
    columns.set(String(subject._id), subject.name);
  }
  const marks = new Map(
    answers.map((answer) => [answer.attemptId + ':' + answer.questionId, answer.isCorrect]),
  );
  return {
    subjects: [...columns].map(([id, name]) => ({
      id,
      name: name ?? (id === 'unclassified' ? 'Unclassified' : 'Subject unavailable'),
    })),
    items: items.map((row) => ({
      ...row,
      bySubject: countSubjectResults(
        papers.get(row.snapshotVersion),
        row.status === 'graded',
        (questionId) => marks.get(row._id + ':' + questionId),
      ),
    })),
    total: pagination.total[0]?.count ?? 0,
  };
}

function subjectKey(question) {
  return question.subjectId ? String(question.subjectId) : 'unclassified';
}

export function countSubjectResults(paper = [], graded, answerFor) {
  const counts = {};
  for (const question of paper) {
    const id = subjectKey(question);
    const count = (counts[id] ??= { right: graded ? 0 : null, wrong: graded ? 0 : null, total: 0 });
    count.total++;
    if (!graded) continue;
    const correct = answerFor(String(question.questionId));
    if (correct === true) count.right++;
    if (correct === false) count.wrong++;
  }
  return counts;
}
