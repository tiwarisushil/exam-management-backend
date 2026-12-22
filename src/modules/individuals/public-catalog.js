import { EXAM_STATUS } from '#config/constants.js';
import { freeIndividualBundles } from './bundle-policy.js';
import { MockExam, managedMockFilter } from '#modules/mock-exams/mock-exam.model.js';
import { ExamCategory, MockTestBundle } from './bundle.models.js';
import { getPlatformCurriculum } from './individual-curriculum.js';

// Only public listing metadata. Enrolment and paper access still require the learner checks.
export async function publicCatalog() {
  const [bundles, { subjects, topics }, categories, protectedIds] = await Promise.all([
    MockTestBundle.find({ status: 'published' })
      .select('name description amountMinor thumbnailUrl tests categoryIds')
      .sort({ createdAt: -1 })
      .lean(),
    getPlatformCurriculum(),
    ExamCategory.find({ active: true })
      .select('name subtitle icon')
      .sort({ position: 1, name: 1 })
      .lean(),
    MockTestBundle.distinct('protectedIds'),
  ]);
  const ids = bundles.flatMap((b) => b.tests.map((t) => t.mockId));
  const rows = await MockExam.find({
    ...managedMockFilter,
    status: EXAM_STATUS.PUBLISHED,
    $or: [
      { _id: { $in: ids } },
      { _id: { $nin: protectedIds }, bundleOnly: { $ne: true }, 'planIds.0': { $exists: false } },
    ],
  })
    .select('title thumbnailUrl durationMinutes totalMarks subjectIds')
    .lean();
  const papers = new Map(rows.map((p) => [String(p._id), p]));
  const reserved = new Set([...ids, ...protectedIds].map(String));
  const counts = new Map();
  for (const topic of topics) {
    const id = String(topic.subjectId);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const active = new Set(categories.map((c) => String(c._id)));
  return {
    categories: categories.map((c) => ({
      id: c._id,
      name: c.name,
      subtitle: c.subtitle,
      icon: c.icon,
    })),
    subjects: subjects
      .filter((s) => counts.has(String(s._id)))
      .map((s) => ({ id: s._id, name: s.name, topics: counts.get(String(s._id)) })),
    standalone: rows
      .filter((p) => !reserved.has(String(p._id)))
      .map((p) => ({
        id: p._id,
        title: p.title,
        thumbnailUrl: p.thumbnailUrl,
        duration: p.durationMinutes,
        marks: p.totalMarks,
        subjectIds: p.subjectIds,
      })),
    series: bundles
      .filter((b) => b.tests.length && b.tests.every((t) => papers.has(String(t.mockId))))
      .map((b) => ({
        id: b._id,
        name: b.name,
        description: b.description,
        categoryIds: (b.categoryIds ?? []).filter((id) => active.has(String(id))),
        amountMinor: freeIndividualBundles() ? 0 : b.amountMinor,
        thumbnailUrl: b.thumbnailUrl,
        tests: b.tests.map(({ mockId, trial }) => {
          const p = papers.get(String(mockId));
          return {
            id: mockId,
            title: p.title,
            thumbnailUrl: p.thumbnailUrl,
            trial: !freeIndividualBundles() && trial,
            duration: p.durationMinutes,
            marks: p.totalMarks,
            subjectIds: p.subjectIds,
          };
        }),
      })),
  };
}
