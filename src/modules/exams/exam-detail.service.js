import { subjectQuestionTargetCheck } from '#modules/exams/subject-question-targets.js';
import { Exam } from '#modules/exams/exam.model.js';
import { ExamSnapshot } from '#modules/exams/exam-snapshot.model.js';
import {
  curriculumReadiness,
  publishedPaperForExport,
} from '#modules/exams/paper-questions.service.js';
import { countReachableStudents } from '#modules/exams/exam-assignment.service.js';
import { paperQuestions } from '#modules/exams/exam-rules.js';
import { resolveMarks, totalMarksOf } from '#modules/exams/marking.js';
import { ApiError } from '#utils/api-error.js';
import { decryptDirectLinkToken } from '#modules/exams/direct-link.js';

/** The full exam as the builder screens show it: paper by section, totals and the publish checklist. */

/** Full exam with the paper expanded by section, for the builder screens. */
export async function getExam(id, { paperExport = false } = {}) {
  const exam = await Exam.findById(id)
    .select('+directLinkTokenHash +directLinkTokenCiphertext')
    .populate('subjectIds', 'code name isActive')
    .populate('boardId', 'code name isActive')
    .populate('boardIds', 'code name isActive')
    .populate('classIds', 'code name isActive')
    .populate('createdBy', 'fullName')
    .populate('updatedBy', 'fullName');

  if (!exam) throw ApiError.notFound('Exam not found');
  if (paperExport) {
    const published = await publishedPaperForExport(exam, ExamSnapshot, 'examId');
    if (published) return published;
  }
  return toExamDetail(exam);
}

async function toExamDetail(exam) {
  const json = exam.toJSON();
  const questions = await paperQuestions(exam, { full: true });
  const byId = new Map(questions.map((question) => [question.id, question]));

  const sections = exam.sections.map((section) => {
    const entries = exam.questions
      .filter((entry) => String(entry.sectionId) === section.id)
      .sort((a, b) => a.order - b.order)
      .map((entry) => {
        const question = byId.get(String(entry.questionId));
        const effective = resolveMarks(exam.markingScheme, section, entry, exam);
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
    ...(exam.accessMode === 'direct_link' &&
    exam.scheduleEnd > new Date() &&
    exam.directLinkTokenCiphertext
      ? { directLinkToken: decryptDirectLinkToken(exam.directLinkTokenCiphertext) }
      : {}),
    questionCount: exam.questions.length,
    sections,
    paperSummary: summarizePaper(sections),
    readiness: await curriculumReadiness(
      exam,
      questions,
      await getPublishReadiness(exam, questions),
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

/** Each check is reported individually so the UI can show a publish checklist. */
export async function getPublishReadiness(exam, paper, { groupAudience = false } = {}) {
  const now = new Date();
  const questions = paper ?? (await paperQuestions(exam));
  const inactive = questions.filter((question) => !question.isActive).length;
  const missing = exam.questions.length - questions.length;
  const reachable = await countReachableStudents(exam._id, exam.excludedStudentIds);
  const windowMinutes = (exam.scheduleEnd - exam.scheduleStart) / 60_000;
  const emptySections = exam.sections.filter(
    (section) => !exam.questions.some((entry) => String(entry.sectionId) === section.id),
  ).length;

  const checks = [
    ...(exam.subjectQuestionTargets?.length
      ? [subjectQuestionTargetCheck(exam.subjectQuestionTargets, questions)]
      : []),
    {
      code: 'HAS_QUESTIONS',
      label: 'The paper has at least one question',
      passed: exam.questions.length > 0,
    },
    {
      code: 'NO_EMPTY_SECTIONS',
      label: 'Every section has at least one question',
      passed: exam.sections.length > 0 && emptySections === 0,
    },
    {
      code: 'QUESTIONS_AVAILABLE',
      label: 'Every question in the paper is still active',
      passed: inactive === 0 && missing === 0,
    },
    {
      code: 'MARKS_POSITIVE',
      label: 'The paper is worth more than zero marks',
      passed: totalMarksOf(exam.markingScheme, exam.sections, exam.questions, exam) > 0,
    },
    {
      code: 'HAS_STUDENTS',
      label: 'At least one student is assigned',
      passed: groupAudience || reachable > 0,
    },
    {
      code: 'STARTS_IN_FUTURE',
      label: 'The start time is in the future',
      passed: exam.scheduleStart > now,
    },
    {
      code: 'DURATION_FITS',
      label: 'The duration fits inside the exam window',
      passed: exam.durationMinutes <= windowMinutes,
    },
  ];

  return { ready: checks.every((check) => check.passed), checks, reachableStudents: reachable };
}
