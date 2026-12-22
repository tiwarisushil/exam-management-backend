import {
  field as f,
  number as n,
  object as obj,
  list,
  id,
  nullable,
  date,
  attemptId,
  questionId,
  subjectId,
  topicId,
  subtopicId,
  mockExamId,
  bundleId,
  paperTitle,
  thumbnailUrl,
  durationMinutes,
  totalMarks,
  status,
  startAt,
  serverEndAt,
  submittedAt,
  gradedAt,
  saved,
  token,
  amountMinor,
  percent,
} from './fields.js';
const schedule = {
  scheduleStart: date('Scheduled exam opening time.'),
  scheduleEnd: date('Scheduled exam closing time.', '2026-09-12T10:00:00.000Z'),
};
const examId = id('exam', 'Assigned scheduled exam ID.');
const score = nullable(n('Awarded marks. Null when unavailable.', 8));
const maxScore = nullable(n('Maximum marks for this attempt.', 10));
const publishedAt = nullable(
  date('Result release time. Null while unpublished.', '2026-09-12T09:26:00.000Z'),
);
const isPublished = f('Whether the result is visible to the learner.', true);
const warnings = {
  integrityWarningCount: n('Warnings recorded for this attempt.', 1),
  integrityWarningLimit: n('Threshold for automatic submission.', 3),
};
const submitReason = nullable(
  f(
    'Human-readable integrity summary when warnings occurred.',
    '1 integrity warning (fullscreen / tab)',
  ),
);
const logs = list(
  'Integrity events in recording order.',
  obj('One browser event.', {
    type: f('Event type.', 'tab_switch'),
    warningNumber: n('One-based warning sequence.', 1),
    at: date('Server event time.', saved),
    detail: nullable(f('Optional client explanation.', 'Exam tab lost visibility')),
  }),
);
const image = obj('Image attached to an option or question.', {
  url: f('Use as the image source.', 'https://example.com/graph.png'),
  fileId: f('Storage identifier.', 'graph.png'),
  filePath: f('Storage path.', '/questions/graph.png'),
  width: n('Width in pixels.', 640),
  height: n('Height in pixels.', 480),
  alt: f('Accessible image description.', 'Graph of a straight line'),
});
const option = obj('Answer choice.', {
  key: f('Submit this key instead of the display text.', 'a'),
  text: f('Choice label.', '4'),
  image: nullable(image),
});
const question = {
  questionId,
  order: n('Zero-based position in the published snapshot.'),
  type: {
    ...f('Controls the answer input.', 'mcq_single'),
    enum: ['true_false', 'mcq_single', 'mcq_multi', 'fill_blank'],
  },
  stem: f('Question prompt.', 'Solve 2x = 8.'),
  media: list('Images accompanying the prompt.', image),
  optionsInImage: f('When true, use the labels in the image and preserve their order.', false),
  options: {
    ...list('Choices for multiple-choice questions.', option),
    example: [
      { key: 'a', text: '4' },
      { key: 'b', text: '6' },
    ],
  },
  marks: n('Marks for a correct answer.', 1),
};
const sectionId = id('section', 'Links this question to sections[].sectionId.');
const value = {
  description: 'Option key, multiple keys, true/false, blank text or null for no answer.',
  example: 'a',
  anyOf: [
    { type: 'string', nullable: true },
    { type: 'boolean' },
    { type: 'array', items: { type: 'string' } },
  ],
};
const marks = {
  earnedMarks: n('Marks awarded after penalties.', 8),
  possibleMarks: n('Maximum available marks.', 10),
  proficiencyPercent: percent(
    'Earned marks divided by possible marks, clamped to the scoring range.',
  ),
};
const subjectName = f('Subject label at publication.', 'Mathematics');
const topicName = f('Topic label.', 'Algebra');
const questions = n('Questions assessed.', 10);
const attempts = n('Papers contributing to this cumulative score.', 2);
export const subjects = list(
  'Marks grouped by subject.',
  obj('Subject score.', {
    subjectId,
    name: subjectName,
    code: f('Subject code.', 'MATH'),
    ...marks,
  }),
);
export const topics = list(
  'Marks grouped by topic.',
  obj('Topic score.', {
    topicId,
    subjectId,
    subjectName,
    name: topicName,
    questions,
    ...marks,
    subtopics: list(
      'Breakdown within this topic.',
      obj('Subtopic score.', {
        subtopicId,
        name: f('Subtopic label.', 'Linear equations'),
        questions,
        ...marks,
      }),
    ),
  }),
);
export const cumulativeSubjects = list(
  'Combined subject scores.',
  obj('Subject total.', { ...subjects.items.properties, attempts }),
);
export const cumulativeTopics = list(
  'Combined topic scores.',
  obj('Topic total.', {
    ...topics.items.properties,
    attempts,
    subtopics: list(
      'Combined subtopic scores.',
      obj('Subtopic total.', { ...topics.items.properties.subtopics.items.properties, attempts }),
    ),
  }),
);
const counts = {
  score,
  maxScore,
  correctCount: n('Correct answers.', 8),
  wrongCount: n('Incorrect answers.', 1),
  unansweredCount: n('Unanswered questions.', 1),
  isPublished,
  gradedAt,
  publishedAt,
};
const source = (mock) => ({
  sourceType: f('Identifies the paper that owns this attempt.', mock ? 'mock_exam' : 'exam'),
  examId: { ...nullable(examId), ...(mock && { example: null }) },
  mockExamId: { ...nullable(mockExamId), ...(!mock && { example: null }) },
});
const completed = f('Attempt state at the time of the response.', 'graded');
export const history = list(
  'Attempts newest first. Scores and counts can be null until published.',
  obj('Attempt history row.', {
    id: attemptId,
    attemptId,
    ...source(true),
    title: paperTitle,
    scheduleStart: nullable(schedule.scheduleStart),
    status: completed,
    startAt,
    submittedAt,
    ...counts,
    correctCount: nullable(counts.correctCount),
    wrongCount: nullable(counts.wrongCount),
    unansweredCount: nullable(counts.unansweredCount),
    percent: percent('Published score.'),
    subjectPerformance: subjects,
    topicPerformance: topics,
    integrityWarningCount: warnings.integrityWarningCount,
    submitReason,
  }),
);
const mockCard = {
  id: mockExamId,
  title: paperTitle,
  thumbnailUrl,
  description: f('Short paper summary.', 'Solve linear equations.'),
  subjectIds: list(
    'Subjects included in the mock.',
    obj('Subject reference.', {
      id: subjectId,
      code: f('Subject code.', 'MATH'),
      name: subjectName,
    }),
  ),
  classIds: list(
    'Class references.',
    obj('Class.', {
      id: id('class', 'Class ID.'),
      code: f('Class code.', 'G10'),
      name: f('Class name.', 'Grade 10'),
    }),
  ),
  durationMinutes,
  totalMarks,
};
const price = nullable(
  obj('Listed price, if applicable.', { amountMinor, currency: f('ISO currency code.', 'INR') }),
);
const locked = f('Block entry when true.', false);
const listedOnLanding = f('Whether publicly featured.', true);
const mockKind = f('Paper type. Scheduled exams use exam.', 'mock_exam');
const startResponse = (mock) =>
  obj('New or resumed attempt.', {
    id: attemptId,
    ...source(mock),
    status,
    snapshotVersion: n('Frozen paper version used throughout this attempt.', 1),
    startAt,
    serverEndAt,
    durationMinutes,
    totalMarks,
    title: paperTitle,
  });
export function attemptResponses(individual, direct = false) {
  const common = { attemptId, ...source(!direct), startAt, serverEndAt, ...warnings };
  return {
    '/mock-exams/landing': list(
      'Featured mocks ordered for the landing page.',
      obj('Featured mock.', {
        ...mockCard,
        landingOrder: n('Lower values appear first.', 1),
        publishedAt: date('Publication time.'),
      }),
    ),
    '/direct-exams/{token}/verify': obj('Direct exam session.', {
      accessToken: f('Bearer token valid only for this exam’s direct-attempts routes.', token),
      exam: obj('Verified candidate’s exam.', {
        id: examId,
        title: paperTitle,
        ...schedule,
        durationMinutes,
      }),
    }),
    '/attempts/catalog': obj('Mock enrolment choices.', {
      mocks: list(
        'Mocks available to this learner.',
        obj('Mock card.', {
          ...mockCard,
          locked,
          kind: mockKind,
          listedOnLanding,
          enrolled: f('Already enrolled.', false),
          canEnrol: f('Enable enrolment only when true.', true),
          ...(individual && {
            personal: f('Private learner-created practice.', false),
            trial: f('Trial access applies.', true),
            bundleId,
            price,
          }),
        }),
      ),
    }),
    '/attempts/mine': obj('Assigned or enrolled papers.', {
      items: list(
        'One entry per paper.',
        obj('Paper and latest attempt.', {
          id: mockExamId,
          kind: mockKind,
          title: paperTitle,
          thumbnailUrl,
          description: mockCard.description,
          ...(!individual && schedule),
          durationMinutes,
          totalMarks,
          resultsPublishedAt: publishedAt,
          listedOnLanding,
          attemptCount: n('Attempts on this paper.', 1),
          canRetake: f('Whether another attempt is allowed.', true),
          locked,
          ...(individual && {
            price,
            canPreview: f('Can view a completed private practice paper.', false),
          }),
          attempt: nullable(
            obj('Latest attempt, null before starting.', {
              attemptId,
              status: completed,
              startAt,
              serverEndAt,
              submittedAt,
              gradedAt,
              score,
              maxScore,
            }),
          ),
        }),
      ),
    }),
    '/attempts/mock/{mockExamId}/enrol': obj('Enrolment receipt.', {
      id: f('Enrolment record ID. Use mockExamId to start.', '64b7f1a2c3d4e5f6a7b8c924'),
      mockExamId,
      enrolledAt: date('When enrolment took effect.'),
      already: f('True if previously enrolled.', false),
    }),
    '/attempts/mock/{mockExamId}/start': startResponse(true),
    '/attempts/{examId}/start': startResponse(false),
    '/practice/{id}/paper': obj('Completed practice preview without answers.', {
      title: paperTitle,
      durationMinutes,
      questions: list('Paper in display order.', obj('Question preview.', question)),
    }),
    '/attempts/{id}/paper': obj('Live paper without answer keys.', {
      ...common,
      version: n('Matches snapshotVersion on start.', 1),
      title: paperTitle,
      instructions: f('Paper instructions.', 'Answer every question.'),
      durationMinutes,
      ...(!individual && schedule),
      status,
      settings: obj('Rules for this attempt.', {
        cameraEnabled: f('Show the local camera preview.', false),
        shuffleQuestions: f('Server has randomised the question order.', true),
        shuffleOptions: f('Server has randomised answer options.', false),
        allowReview: f('Review is allowed.', true),
        ...(!individual && { graceSeconds: n('Configured grace period for scheduled exams.', 30) }),
      }),
      totalMarks,
      sections: list(
        'Section headers.',
        obj('Section.', {
          sectionId,
          order: n('Zero-based section position.'),
          title: f('Section heading.', 'Part A'),
          instructions: f('Section guidance.', 'Select one answer.'),
          questionCount: n('Questions in this section.', 10),
        }),
      ),
      questions: list(
        'Render in the order received.',
        obj('Live question.', { ...question, sectionId }),
      ),
      savedAnswers: list(
        'Restore selections and timing by question ID.',
        obj('Latest saved state.', {
          questionId,
          value,
          savedAt: nullable(date('Last saved change. Null for timing only.', saved)),
          timeSpentSeconds: n('Active seconds already recorded.', 45),
        }),
      ),
    }),

    '/attempts/{id}/answers': obj('Autosave receipt.', {
      attemptId,
      accepted: n('Number of answer entries accepted, excluding timing rows.', 1),
      savedAt: date('Batch save timestamp.', saved),
      status,
    }),
    '/attempts/{id}/submit': obj('Submission receipt.', {
      status: f('submitted or graded for a repeat request.', 'submitted'),
      grading: f('Poll status while in_progress. Stops at done.', 'in_progress'),
      submittedAt,
    }),
    '/attempts/{id}/integrity-warnings': obj('Warning outcome.', {
      attemptId,
      warningCount: warnings.integrityWarningCount,
      warningLimit: warnings.integrityWarningLimit,
      shouldSubmit: f('The automatic submission threshold was reached.', false),
      submitted: f('Stop accepting changes when true.', false),
      status,
      logs,
    }),
    '/attempts/{id}/status': obj(
      'Current attempt. Score fields may be absent before publication.',
      {
        ...common,
        ...(individual && { trialBundleId: bundleId }),
        examTitle: nullable(paperTitle),
        status: completed,
        submittedAt,
        gradedAt,
        submitReason,
        integrityLogs: logs,
        score,
        maxScore,
        isPublished,
      },
    ),
    '/attempts/{id}/result': obj('Published result with answer review.', {
      id: id('result', 'Result record ID, distinct from the attempt.'),
      attemptId,
      ...source(!direct),
      ...counts,
      student: nullable(
        obj('Learner details when populated.', {
          id: id('student', 'Account ID.'),
          fullName: f('Learner name.', 'Asha Rao'),
          email: f('Sign-in email.', 'asha@example.com'),
          batch: nullable(f('Assigned batch.', '10-A')),
          status: f('Account status.', 'active'),
        }),
      ),
      title: paperTitle,
      attemptStatus: completed,
      submittedAt,
      startAt,
      subjectPerformance: subjects,
      topicPerformance: topics,
      items: list(
        'Graded questions.',
        obj('Answer review.', {
          ...question,
          subjectId: nullable(subjectId),
          subjectName: nullable(subjectName),
          subjectCode: nullable(f('Short subject code.', 'MATH')),
          negativeMarks: n('Penalty for a wrong answer.'),
          yourAnswer: { ...value, description: 'Submitted answer or null when skipped.' },
          correctAnswer: { ...value, description: 'Answer key from the published version.' },
          explanation: obj('Optional solution supplied with the answer key.', {
            text: f('Plain text solution.', 'Divide both sides by two.'),
            html: f('Formatted solution when supplied.', '<p>Divide both sides by two.</p>'),
            media: list('Images accompanying the solution.', image),
          }),
          isCorrect: nullable(f('Null for unanswered questions.', true)),
          awardedMarks: n('Net marks including any penalty.', 1),
          status: f('correct, wrong or unanswered.', 'correct'),
        }),
      ),
    }),
    '/attempts/results/mine': obj('Results and cumulative marks.', {
      items: history,
      summary: obj('Totals across the history.', {
        total: n('All attempts started.', 3),
        averagePercent: percent('Mean published score.'),
        bestPercent: percent('Highest published score.', 90),
        exams: n('Scheduled attempts.', individual ? 0 : 1),
        mocks: n('Mock attempts.', individual ? 3 : 2),
        subjectPerformance: cumulativeSubjects,
        topicPerformance: cumulativeTopics,
      }),
    }),
  };
}
