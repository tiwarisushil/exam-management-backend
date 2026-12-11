import { z } from 'zod';
import { Batch } from '#modules/batches/batch.model.js';
import { reserveCustomBatches } from '#modules/batches/batch-catalog.js';
import { listBatches } from '#modules/batches/batch.service.js';
import { legacyClassesByBatch } from '#modules/classes/student-placement.js';
import { MockExamEnrolment } from '#modules/mock-exams/mock-exam-enrolment.model.js';
import { managedMockFilter, MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { Question } from '#modules/questions/question.model.js';
import { Result } from '#modules/reports/result.model.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { paginationQuerySchema, toMongoPagination } from '#utils/pagination.js';
import { toPlainText } from '#utils/rich-text.js';
import { transaction } from '#utils/transaction.js';

export const peopleQuery = paginationQuerySchema.extend({ role: z.enum(['teacher', 'student']) });
export const recordsQuery = paginationQuerySchema.extend({
  kind: z.enum(['questions', 'mocks', 'enrolments']),
});
export const teacherBatchesBody = z.strictObject({
  names: z.array(z.string().trim().min(1).max(50)).max(500),
});

async function countsByPerson(model, field, people, filter = {}) {
  const rows = await model.aggregate([
    { $match: { ...filter, [field]: { $in: people.map((person) => person._id) } } },
    { $group: { _id: '$' + field, count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}

export async function listPeople({ role, page, limit }) {
  const teachers = role === 'teacher';
  const query = User.find({ role })
    .sort('fullName _id')
    .skip((page - 1) * limit)
    .limit(limit);
  if (teachers)
    query
      .select('fullName subjects teacherBatchIds')
      .populate('subjects', 'name')
      .populate('teacherBatchIds', 'name');
  else query.select('fullName classes batch').populate('classes', 'name');
  const [people, total] = await Promise.all([query.lean(), User.countDocuments({ role })]);
  if (teachers) {
    const [questions, mocks] = await Promise.all([
      countsByPerson(Question, 'createdBy', people),
      countsByPerson(MockExam, 'createdBy', people, managedMockFilter),
    ]);
    return {
      total,
      items: people.map((person) => ({
        id: String(person._id),
        name: person.fullName,
        subjects: (person.subjects ?? []).map((subject) => subject.name),
        batches: (person.teacherBatchIds ?? []).map((b) => b.name),
        questions: questions.get(String(person._id)) ?? 0,
        mocks: mocks.get(String(person._id)) ?? 0,
      })),
    };
  }
  const [legacy, enrolments] = await Promise.all([
    legacyClassesByBatch(people.map((p) => p.batch)),
    countsByPerson(MockExamEnrolment, 'studentId', people),
  ]);
  return {
    total,
    items: people.map((person) => {
      const oldClass = legacy.get(person.batch);
      return {
        id: String(person._id),
        name: person.fullName,
        classes: [
          ...new Set([
            ...(person.classes ?? []).map((course) => course.name),
            ...(oldClass ? [oldClass.name] : []),
          ]),
        ],
        batch: oldClass ? null : person.batch,
        enrolments: enrolments.get(String(person._id)) ?? 0,
      };
    }),
  };
}

export async function personRecords(id, { kind, page, limit }) {
  const enrolled = kind === 'enrolments';
  const role = enrolled ? 'student' : 'teacher';
  const person = await User.findOne({ _id: id, role }).select('_id').lean();
  if (!person) throw ApiError.notFound('Account not found');
  const { skip } = toMongoPagination({ page, limit });
  let model, filter, query;
  if (enrolled) {
    model = MockExamEnrolment;
    filter = { studentId: person._id };
    query = model.find(filter).select('mockExamId enrolledAt').sort('-enrolledAt _id');
  } else if (kind === 'questions') {
    model = Question;
    filter = { createdBy: person._id };
    query = model.find(filter).select('stemText stem createdAt').sort('-createdAt _id');
  } else {
    model = MockExam;
    filter = { ...managedMockFilter, createdBy: person._id };
    query = model.find(filter).select('title thumbnailUrl status createdAt').sort('-createdAt _id');
  }
  const [rows, total] = await Promise.all([
    query.skip(skip).limit(limit).lean(),
    model.countDocuments(filter),
  ]);
  if (!enrolled)
    return {
      total,
      items: rows.map((r) => ({
        id: String(r._id),
        title:
          kind === 'questions'
            ? r.stemText || toPlainText(r.stem ?? '') || 'Image question'
            : r.title,
        status: r.status,
        thumbnailUrl: r.thumbnailUrl,
        date: r.createdAt,
      })),
    };
  const ids = rows.map((r) => r.mockExamId);
  const [papers, grades] = await Promise.all([
    MockExam.find({ _id: { $in: ids } })
      .setOptions({ includeDeleted: true })
      .select('title thumbnailUrl')
      .lean(),
    Result.aggregate([
      { $match: { studentId: person._id, mockExamId: { $in: ids } } },
      { $sort: { gradedAt: -1, _id: -1 } },
      {
        $group: {
          _id: '$mockExamId',
          score: { $first: '$score' },
          maxScore: { $first: '$maxScore' },
        },
      },
    ]),
  ]);
  const byId = new Map(papers.map((paper) => [String(paper._id), paper]));
  const scores = new Map(grades.map((g) => [String(g._id), g]));
  return {
    total,
    items: rows.map((r) => {
      const key = String(r.mockExamId);
      const grade = scores.get(key);
      const paper = byId.get(key);
      return {
        id: key,
        title: paper?.title ?? 'Unavailable mock',
        thumbnailUrl: paper?.thumbnailUrl,
        date: r.enrolledAt,
        score: grade?.score ?? null,
        maxScore: grade?.maxScore ?? null,
      };
    }),
  };
}

export function assignTeacherBatches(id, names) {
  return transaction(async () => {
    const teacher = await User.findOne({ _id: id, role: 'teacher' }).select('teacherBatchIds');
    if (!teacher) throw ApiError.notFound('Teacher not found');
    const unique = [...new Set(names)];
    const available = new Set((await listBatches()).map((b) => b.name));
    if (unique.some((n) => !available.has(n)))
      throw ApiError.badRequest('Choose a batch from this organisation');
    await reserveCustomBatches(unique);
    teacher.teacherBatchIds = await Batch.distinct('_id', { name: { $in: unique } });
    await teacher.save();
    return { batches: unique };
  });
}
