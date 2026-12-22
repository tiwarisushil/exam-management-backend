import {
  field as f,
  number as n,
  object as obj,
  list,
  id,
  nullable,
  date,
  attemptId,
  subjectId,
  topicId,
  subtopicId,
  questionId,
  paperTitle,
  durationMinutes,
  difficulty,
  submitted,
  startAt,
  percent,
} from './fields.js';
import { history, cumulativeSubjects, cumulativeTopics } from './attempts.js';
const paperId = id(
  'mock',
  'Paper ID. Use the matching kind to distinguish mocks from scheduled exams.',
);
const subjectName = f('Subject name.', 'Mathematics'),
  topicName = f('Topic name.', 'Algebra'),
  subtopicName = f('Subtopic name.', 'Linear equations');
const questions = n('Questions included in the breakdown.', 10);
const correct = n('Correct answers.', 8),
  wrong = n('Incorrect answers.', 1),
  skipped = n('Questions left blank.', 1);
const accuracy = percent('Correct among answered questions.', 88.89),
  correctPercent = percent('Correct among all eligible questions.'),
  answeredPercent = percent('Answered among all eligible questions.', 90),
  marksPercent = percent('Net marks divided by possible marks.');
const penalties = n('Marks lost to deductions.'),
  averageSeconds = nullable(n('Mean active seconds per timed question.', 45));
const average = percent('Mean score across graded attempts.'),
  best = percent('Highest score.', 90),
  latest = percent('Most recent score.', 90),
  attempts = n('Number of scored attempts.', 2);
const first = percent('Score on the first attempt.', 70);
const dateOfAttempt = date('Submission time or start time for an unfinished paper.', submitted);
const retake = { title: paperTitle, attempts, first, best, latest };
const performance = obj(
  'The page controls items only. Summary and charts cover the entire selected window.',
  {
    summary: obj('Filtered attempt totals.', {
      started: n('Attempts started, including unfinished papers.', 3),
      completed: n('Submitted or graded attempts.', 2),
      scored: n('Published attempts with positive maximum marks.', 2),
      average,
      best,
      correct,
      wrong,
      unanswered: skipped,
    }),
    trendLimit: n('Maximum number of recent scored attempts in trend.', 20),
    retakeLimit: n('Maximum number of repeated mocks.', 10),
    trend: list(
      'Recent scores ordered oldest first.',
      obj('Score point.', {
        _id: attemptId,
        startAt,
        percentage: percent('Published marks as a share of maximum marks.'),
      }),
    ),
    distribution: list(
      'Nonempty score bands.',
      obj('Histogram bin.', {
        _id: {
          description: 'Lower edge of the 20-point band or Other for outliers.',
          example: 80,
          oneOf: [{ type: 'number' }, { type: 'string', enum: ['Other'] }],
        },
        count: n('Scores in this band.', 1),
      }),
    ),
    retakes: list(
      'Mocks with more than one scored attempt.',
      obj('Retake comparison.', {
        ...retake,
        _id: paperId,
        latestAt: date('Latest attempt start.'),
        latestAttemptId: attemptId,
      }),
    ),
    subjects: cumulativeSubjects,
    topics: cumulativeTopics,
    items: history,
  },
);
const metrics = {
  totalQuestions: questions,
  attempted: n('Questions answered.', 9),
  correct,
  incorrect: wrong,
  unanswered: skipped,
  accuracy,
  attemptRate: answeredPercent,
  correctResponseRate: correctPercent,
  marksPercentage: marksPercent,
  skipRate: percent('Questions left blank.', 10),
  negativeMarksLost: penalties,
  averageSeconds,
  distinctQuestionsAttempted: n('Unique source questions answered.', 9),
  papersAssessed: n('Distinct papers with answers.', 1),
  classification: f(
    'Proficiency label. Wait for enough evidence before interpreting it.',
    'insufficient_evidence',
  ),
  lowCompletion: f('Attempt rate below the configured threshold.', false),
  evidenceLevel: f('Evidence strength based on distinct questions answered.', 'preliminary'),
};
const summary = {
  ...metrics,
  students: list(
    'Metrics for this learner.',
    obj('Learner measurements.', { studentId: id('student', 'Signed-in learner.'), ...metrics }),
  ),
  progress: list(
    'Measurements ordered by submission time.',
    obj('Attempt measurements.', {
      paperId,
      attemptId,
      date: dateOfAttempt,
      ...metrics,
      coverageChanged: f('Curriculum or difficulty mix differs from the previous attempt.', false),
    }),
  ),
  improvementPercentagePoints: nullable(
    n('Most recent accuracy minus previous accuracy in percentage points.', 5),
  ),
  meanAccuracy: accuracy,
  needingHelp: n('Learners classified as needing improvement.'),
  helpRate: percent('Share needing help among learners with sufficient evidence.', 0),
  insufficient: n('Learners without enough evidence.', 1),
  priority: f('Review priority derived from help rate.', 'insufficient'),
};
const empty = (description) => ({
  type: 'array',
  description,
  items: {},
  maxItems: 0,
  example: [],
});
const learning = obj('Learning measurements for published personal attempts.', {
  overview: obj('Combined learning measures.', summary),
  curriculum: list(
    'One row per subject, topic or subtopic.',
    obj('Curriculum measurements.', {
      level: f('Depth of this row. Parent rows omit child IDs.', 'subtopic'),
      subjectId,
      subjectName,
      topicId,
      topicName,
      subtopicId,
      subtopicName,
      ...summary,
      alerts: list(
        'Topic warnings when learning release 3 or later is enabled.',
        f('Warning to display.', 'Repeated low accuracy'),
      ),
      retention: list(
        'Topic comparisons where both assessment windows have matching questions by difficulty and topic.',
        obj('Follow-up measurement.', {
          days: n('Days after the initial assessment, 7, 14 or 30.', 7),
          before: percent('Baseline accuracy.', 70),
          after: percent('Follow-up accuracy.', 80),
          change: n('Difference in percentage points.', 10),
          questions: n('Follow-up answers compared.', 10),
          students: n('Learners in the comparison.', 1),
        }),
      ),
      interventions: empty('Staff intervention records are excluded from learner reports.'),
      difficulty: list(
        'Performance by question difficulty.',
        obj('Difficulty metrics.', {
          difficulty,
          ...metrics,
          medianSeconds: nullable(n('Median active time in seconds.', 42)),
          baseline: nullable(n('Median seconds for this subject and difficulty.', 48)),
          suggestion: nullable(
            f('Practice suggestion if there is sufficient evidence.', 'Timed practice'),
          ),
        }),
      ),
    }),
  ),
  coverage: list(
    'Evidence available for each topic.',
    obj('Coverage row.', {
      topicId,
      topicName,
      assessed: metrics.totalQuestions,
      status: f('limited or assessed depending on the configured evidence threshold.', 'limited'),
    }),
  ),
  release: n('Enabled learning feature level.', 3),
  group: f('False for personal reports.', false),
  comparison: empty('No batch comparison for personal reports.'),
  targets: empty('No staff blueprint suggestions for learners.'),
  students: empty('No student directory in personal reports.'),
  batches: empty('No batch directory in personal reports.'),
  classes: empty('No class directory in personal reports.'),
  papers: list(
    'Paper labels used by progress rows.',
    obj('Paper reference.', { id: paperId, name: paperTitle }),
  ),
  history: list(
    'Question outcomes for the learner.',
    obj('Question history.', {
      questionId,
      paperId,
      topicName,
      subtopicName,
      difficulty,
      outcome: f('Outcome recorded for this question.', 'correct'),
      date: dateOfAttempt,
    }),
  ),
});

const tally = {
  questions,
  correct,
  wrong,
  skipped,
  correctPercent,
  answeredPercent,
  accuracy,
  marksPercent,
  penalties,
  averageSeconds,
};
const band = f('Performance category based on the configured thresholds and evidence.', 'good');
const marks = {
  earnedMarks: n('Net marks earned.', 8),
  possibleMarks: n('Available marks.', 10),
  proficiencyPercent: percent('Marks-based proficiency.'),
  questions,
  papers: n('Distinct papers assessed.', 2),
  attempts: n('Distinct papers contributing to this topic.', 2),
  band,
};
const topic = obj('Marks-based topic performance.', {
  topicId,
  name: topicName,
  subjectName,
  ...marks,
  subtopics: list(
    'Component subtopics.',
    obj('Subtopic marks.', { subtopicId, name: subtopicName, ...marks }),
  ),
});
const rank = {
  rank: n('Position among first attempts, starting at 1.', 2),
  of: n('Number of learners compared.', 10),
  percentile: percent('Relative position among other scores.', 88.89),
};
const warnings = n('Integrity warnings recorded.', 1);
const point = {
  attemptId,
  date: dateOfAttempt,
  title: paperTitle,
  kind: f('Paper type, exam or mock.', 'mock'),
  percent: percent('Learner score.'),
  paperAverage: percent('Mean across compared scores on this paper.', 72),
};
const insights = obj('Personal assessment dashboard.', {
  student: obj('Account being analysed.', {
    id: id('student', 'Learner account ID.'),
    name: f('Display name.', 'Asha Rao'),
    batch: nullable(f('School batch.', '10-A')),
    classes: list('School class names.', f('Class label.', 'Grade 10')),
    registrationNumber: nullable(f('School registration number.', 'STU-2026-014')),
  }),
  self: f('True for the signed-in learner.', true),
  summary: obj('Statistics for graded attempts in this window.', {
    attempts,
    papers: n('Distinct papers.', 2),
    average,
    best,
    latest,
    change: nullable(n('Latest score minus previous score in percentage points.', 20)),
    passed: n('Attempts that met the pass threshold.', 2),
    passRate: percent('Passed attempts among graded attempts.', 100),
    aboveAverage: n('Attempts above the paper mean.', 1),
    spread: nullable(n('Standard deviation of score percentages.', 10)),
    latestRank: nullable(obj('Latest comparable first attempt.', { ...rank, title: paperTitle })),
    averagePercentile: percent('Mean percentile for ranked attempts.'),
    warnings,
  }),
  papers: list(
    'Newest first. Score and ranking fields are conditional on grading and available comparisons.',
    obj('Attempt on a paper.', {
      ...point,
      paperId,
      practice: f('True for privately generated papers.', false),
      attemptNumber: n('Sequence on this paper starting at 1.', 1),
      status: f('in_progress, pending or graded.', 'graded'),
      passPercent: percent('Minimum passing score.', 40),
      warnings,
      minutes: nullable(n('Elapsed minutes.', 24)),
      durationMinutes: nullable(durationMinutes),
      finish: nullable(f('Submission reason, time_up, integrity or submitted.', 'submitted')),
      score: n('Net awarded marks.', 8),
      maxScore: n('Maximum marks.', 10),
      passed: f('Whether the score reached the threshold.', true),
      correct,
      wrong,
      skipped,
      participants: n('Distinct learners in the comparison.', 10),
      ...rank,
    }),
  ),
  trend: list('Graded scores oldest first.', obj('Chart point.', point)),
  subjects: list(
    'Accuracy by subject.',
    obj('Subject measurements.', { subjectId, name: subjectName, ...tally, band }),
  ),
  topics: list(
    'Accuracy by topic.',
    obj('Topic measurements.', {
      topicId,
      subjectId,
      subjectName,
      name: topicName,
      ...tally,
      band,
      subtopics: list(
        'Accuracy by subtopic.',
        obj('Subtopic measurements.', { subtopicId, name: subtopicName, ...tally, band }),
      ),
    }),
  ),
  topicPerformance: list('Proficiency by marks.', topic),
  difficulty: list(
    'Question outcomes per level.',
    obj('Difficulty measurements.', { difficulty, ...tally }),
  ),
  strengths: list('Up to three strongest topics.', topic),
  weaknesses: list('Up to three topics needing practice.', topic),
  answering: obj('Question-level totals.', tally),
  time: obj('Time management.', {
    averageSecondsPerQuestion: averageSeconds,
    averageTimeUsedPercent: percent('Mean share of allotted time used.'),
    ranOutOfTime: n('Attempts that reached the time limit.'),
  }),
  missed: list(
    'Assigned school exams that closed without an attempt. Empty for individuals.',
    obj('Missed paper.', {
      examId: id('exam', 'Missed exam ID.'),
      title: paperTitle,
      date: date('Scheduled start.'),
    }),
  ),
  retakes: list('Repeated mocks.', obj('Mock comparison.', { paperId, ...retake })),
  hasQuestionData: f('Show question breakdowns when true.', true),
  insights: list(
    'Display suggestions generated from the report.',
    obj('Feedback message.', {
      tone: f('Visual emphasis for this message.', 'info'),
      text: f('Feedback for the learner.', 'Review your topic performance.'),
    }),
  ),
});
export const reportResponses = {
  '/analytics': performance,
  '/attempts/analytics/mine': performance,
  '/analytics/me/learning': learning,
  '/insights/me': insights,
};
