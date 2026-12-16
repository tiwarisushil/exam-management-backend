import { Types } from 'mongoose';
import { EXAM_STATUS, ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Batch } from '#modules/batches/batch.model.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { MockExam, managedMockFilter } from '#modules/mock-exams/mock-exam.model.js';
import { Organisation } from '#modules/organisations/models.js';
import { User } from '#modules/users/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { anyFieldContains } from '#utils/search.js';
import { requireStaff } from './scope.js';

export async function listStudents(viewer, { search, page, limit }) {
  requireStaff(viewer);
  const filter = {
    role: ROLES.STUDENT,
    ...(viewer.teacher && { batch: { $in: viewer.batchNames } }),
    ...(search && { $or: anyFieldContains(['fullName', 'registrationNumber', 'email'], search) }),
  };
  const [items, total] = await Promise.all([
    User.find(filter)
      .select('fullName batch registrationNumber')
      .sort({ fullName: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);
  return {
    items: items.map((u) => ({
      id: String(u._id),
      name: u.fullName,
      batch: u.batch ?? null,
      registrationNumber: u.registrationNumber ?? null,
    })),
    total,
  };
}

export async function listGroups(viewer) {
  requireStaff(viewer);
  const batches = await Batch.find(viewer.teacher ? { _id: { $in: viewer.batchIds } } : {})
    .select('name')
    .sort({ name: 1 })
    .lean();
  const studentScope = {
    role: ROLES.STUDENT,
    deletedAt: null,
    ...(viewer.teacher && { batch: { $in: viewer.batchNames } }),
  };
  const [batchCounts, classCounts, classes] = await Promise.all([
    User.aggregate([{ $match: studentScope }, { $group: { _id: '$batch', count: { $sum: 1 } } }]),
    User.aggregate([
      { $match: studentScope },
      { $unwind: '$classes' },
      { $group: { _id: '$classes', count: { $sum: 1 } } },
    ]),
    SchoolClass.find({ isActive: true }).select('name order').sort({ order: 1, name: 1 }).lean(),
  ]);
  const byBatch = new Map(batchCounts.map((r) => [r._id, r.count]));
  const byClass = new Map(classCounts.map((r) => [String(r._id), r.count]));
  return {
    batches: batches.map((b) => ({ id: String(b._id), name: b.name, students: byBatch.get(b.name) ?? 0 })),
    classes: classes
      .map((c) => ({ id: String(c._id), name: c.name, students: byClass.get(String(c._id)) ?? 0 }))
      .filter((c) => !viewer.teacher || c.students > 0),
  };
}

export async function listPapers(viewer, { kind, search, page, limit }) {
  requireStaff(viewer);
  const mock = kind === 'mock';
  const Model = mock ? MockExam : Exam;
  const key = mock ? 'mockExamId' : 'examId';
  const filter = {
    status: { $in: [EXAM_STATUS.PUBLISHED, EXAM_STATUS.ARCHIVED] },
    ...(mock && managedMockFilter),
    ...(search && { $or: anyFieldContains(['title'], search) }),
  };
  if (viewer.teacher) {
    filter._id = {
      $in: await ExamAttempt.distinct(key, {
        [key]: { $type: 'objectId' },
        batchIds: { $in: viewer.batchIds },
      }),
    };
  }
  const [papers, total] = await Promise.all([
    Model.find(filter)
      .select(mock ? 'title status publishedAt totalMarks' : 'title status scheduleStart totalMarks')
      .sort(mock ? { publishedAt: -1, _id: -1 } : { scheduleStart: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Model.countDocuments(filter),
  ]);
  const counts = papers.length
    ? await ExamAttempt.aggregate([
        {
          $match: {
            [key]: { $in: papers.map((p) => p._id) },
            ...(viewer.teacher && { batchIds: { $in: viewer.batchIds.map((b) => new Types.ObjectId(b)) } }),
          },
        },
        { $group: { _id: { paper: '$' + key, student: '$studentId' } } },
        { $group: { _id: '$_id.paper', students: { $sum: 1 } } },
      ])
    : [];
  const byPaper = new Map(counts.map((c) => [String(c._id), c.students]));
  return {
    items: papers.map((p) => ({
      id: String(p._id),
      kind: mock ? 'mock' : 'exam',
      title: p.title,
      status: p.status,
      date: mock ? (p.publishedAt ?? null) : p.scheduleStart,
      totalMarks: p.totalMarks,
      participants: byPaper.get(String(p._id)) ?? 0,
    })),
    total,
  };
}

export async function getSettings(viewer, organisationId) {
  requireStaff(viewer);
  const org = await Organisation.findById(organisationId).select('defaultPassPercent').lean();
  return { defaultPassPercent: org?.defaultPassPercent ?? 40 };
}

export async function updateSettings(viewer, organisationId, { defaultPassPercent }) {
  if (!viewer.admin) throw ApiError.forbidden('Only administrators can change analytics settings');
  const org = await Organisation.findByIdAndUpdate(
    organisationId,
    { $set: { defaultPassPercent } },
    { new: true, runValidators: true },
  )
    .select('defaultPassPercent')
    .lean();
  return { defaultPassPercent: org.defaultPassPercent };
}
