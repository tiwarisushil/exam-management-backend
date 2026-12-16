import { subjectQuestionTargetCheck } from '#modules/exams/subject-question-targets.js';
import { resolveMarks, totalMarksOf } from '#modules/exams/marking.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { MockExamSnapshot } from '#modules/mock-exams/mock-exam-snapshot.model.js';
import {
  curriculumReadiness,
  publishedPaperForExport,
} from '#modules/exams/paper-questions.service.js';
import {
  authorMockFilter,
  paperQuestions,
  toMockExamAuthorView,
} from '#modules/mock-exams/mock-exam-rules.js';
import { ApiError } from '#utils/api-error.js';

/** Full mock exam with the paper expanded by section, for the builder screens. */
export async function getMockExam(id, { paperExport = false, user } = {}) {
  const mockExam = await MockExam.findOne({ _id: id, ...(await authorMockFilter(user)) })
    .populate('subjectIds', 'code name isActive')
    .populate('boardId', 'code name isActive')
    .populate('boardIds', 'code name isActive')
    .populate('classIds', 'code name isActive')
    .populate('createdBy', 'fullName')
    .populate('updatedBy', 'fullName');

  if (!mockExam) throw ApiError.notFound('Mock exam not found');
  if (paperExport) {
    const published = await publishedPaperForExport(mockExam, MockExamSnapshot, 'mockExamId');
    if (published) return published;
  }
  return toMockExamDetail(mockExam, user);
}

async function toMockExamDetail(mockExam, user) {
  const json = toMockExamAuthorView(mockExam, user);
  let questions = await paperQuestions(mockExam, { full: true });
  if (user?.role === 'teacher') {
    // A bank question can change subjects after it was added. Leave its slot removable.
    const subjects = new Set(mockExam.subjectIds.map((subject) => subject.id));
    questions = questions.filter((question) => subjects.has(question.subjectId?.id));
  }
  const byId = new Map(questions.map((question) => [question.id, question]));

  const sections = mockExam.sections.map((section) => {
    const entries = mockExam.questions
      .filter((entry) => String(entry.sectionId) === section.id)
      .sort((a, b) => a.order - b.order)
      .map((entry) => {
        const question = byId.get(String(entry.questionId));
        const effective = resolveMarks(mockExam.markingScheme, section, entry, mockExam);
        return {
          questionId: String(entry.globalQuestionId ?? entry.questionId),
          ...(entry.globalQuestionId ? { source: 'global' } : {}),
          order: entry.order,
          marks: entry.marks ?? null,
          negativeMarks: entry.negativeMarks ?? null,
          effectiveMarks: effective.marks,
          effectiveNegativeMarks: effective.negativeMarks,
          question: question ? question.toJSON() : null,
        };
      });

    return {
      id: section.id,
      title: section.title,
      instructions: section.instructions ?? '',
      ...(section.questionLimit != null && { questionLimit: section.questionLimit }),
      marksPerQuestion: section.marksPerQuestion,
      negativeMarksPerQuestion: section.negativeMarksPerQuestion,
      questionCount: entries.length,
      sectionMarks: entries.reduce((sum, entry) => sum + entry.effectiveMarks, 0),
      questions: entries,
    };
  });

  const { questions: _questions, sections: _sections, ...rest } = json;

  return {
    ...rest,
    questionCount: mockExam.questions.length,
    sections,
    paperSummary: summarizePaper(sections),
    readiness: await curriculumReadiness(
      mockExam,
      questions,
      await getPublishReadiness(mockExam, questions),
    ),
  };
}

function summarizePaper(sections) {
  const byType = {};
  const byDifficulty = {};
  let withImages = 0;

  for (const entry of sections.flatMap((section) => section.questions)) {
    const question = entry.question;
    if (!question) continue;
    byType[question.type] = (byType[question.type] ?? 0) + 1;
    byDifficulty[question.difficulty] = (byDifficulty[question.difficulty] ?? 0) + 1;
    if (question.media?.length || question.options?.some((option) => option.image)) withImages += 1;
  }

  return {
    byType,
    byDifficulty,
    withImages,
    totalMarks: sections.reduce((sum, section) => sum + section.sectionMarks, 0),
  };
}

/**
 * Paper completeness only — mock exams are practice papers students can start
 * any time after publish, so schedule window checks do not apply.
 */
export async function getPublishReadiness(mockExam, paper) {
  const questions = paper ?? (await paperQuestions(mockExam));
  const inactive = questions.filter((question) => !question.isActive).length;
  const missing = mockExam.questions.length - questions.length;
  const emptySections = mockExam.sections.filter(
    (section) => !mockExam.questions.some((entry) => String(entry.sectionId) === section.id),
  ).length;

  const checks = [
    ...(mockExam.subjectQuestionTargets?.length
      ? [subjectQuestionTargetCheck(mockExam.subjectQuestionTargets, questions)]
      : []),
    {
      code: 'HAS_QUESTIONS',
      label: 'The paper has at least one question',
      passed: mockExam.questions.length > 0,
    },
    {
      code: 'NO_EMPTY_SECTIONS',
      label: 'Every section has at least one question',
      passed: mockExam.sections.length > 0 && emptySections === 0,
    },
    {
      code: 'QUESTIONS_AVAILABLE',
      label: 'Every question in the paper is still active',
      passed: inactive === 0 && missing === 0,
    },
    {
      code: 'MARKS_POSITIVE',
      label: 'The paper is worth more than zero marks',
      passed:
        totalMarksOf(mockExam.markingScheme, mockExam.sections, mockExam.questions, mockExam) > 0,
    },
    {
      code: 'HAS_DURATION',
      label: 'The paper has a positive duration',
      passed: mockExam.durationMinutes > 0,
    },
  ];

  return { ready: checks.every((check) => check.passed), checks };
}
