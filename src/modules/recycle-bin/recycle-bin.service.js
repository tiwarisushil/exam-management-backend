import { dateBounds } from '#utils/date-range.js';
import { transaction } from '#utils/transaction.js';
import { isSeat, recordUsage } from '#modules/organisations/billing.js';
import { Organisation } from '#modules/organisations/models.js';
import { inPlatformScope } from '#modules/organisations/platform-scope.js';
import { purgeBoard } from '#modules/boards/board.service.js';
import { Board } from '#modules/boards/board.model.js';
import { purgeClass } from '#modules/classes/class.service.js';
import { SchoolClass } from '#modules/classes/class.model.js';
import { Exam } from '#modules/exams/exam.model.js';
import { purgeExam } from '#modules/exams/exam.service.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { purgeMockExam } from '#modules/mock-exams/mock-exam.service.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { purgeQuestion } from '#modules/questions/question.service.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { purgeSubject } from '#modules/subjects/subject.service.js';
import { Topic } from '#modules/topics/topic.model.js';
import { purgeTopic } from '#modules/topics/topic.service.js';
import { User } from '#modules/users/user.model.js';
import { purgeUser } from '#modules/users/user.service.js';
import { ApiError } from '#utils/api-error.js';
import { toMongoPagination } from '#utils/pagination.js';
import { takeFromBin } from '#utils/soft-delete.js';

/**
 * The recycle bin: records that were deleted but can still be restored. Deleting hides a
 * record (see utils/soft-delete.js); this module lists those records, brings them back, or
 * removes them for good.
 *
 * One entry per kind of record:
 *  - `describe`        how it appears in the bin list;
 *  - `ensureCanRestore` (optional) what must be true before it can come back;
 *  - `purge`           the "delete forever" routine, which checks that nothing still needs it.
 */
const BIN_TYPES = {
  organisation: {
    Model: Organisation,
    describe: (item) => ({ title: item.name, subtitle: item.slug }),
    purge: () => {
      throw ApiError.forbidden('Organisations can only be restored.');
    },
  },
  question: {
    get Model() {
      return questionBankForScope();
    },
    populate: [{ path: 'subjectId', select: 'code' }],
    describe: (item) => ({
      title: item.stemText || 'Question with an image',
      subtitle: `${item.subjectId?.code ?? 'Unknown subject'} · ${item.type.replace('_', ' ')}`,
    }),
    // A question needs its subject: restoring it into a deleted subject would orphan it.
    ensureCanRestore: (item) => assertSubjectsExist([item.subjectId], 'question'),
    purge: (item) => purgeQuestion(item),
  },

  exam: {
    Model: Exam,
    describe: (item) => ({ title: item.title, subtitle: `${item.durationMinutes} minutes` }),
    ensureCanRestore: (item) => assertSubjectsExist(item.subjectIds, 'exam'),
    purge: (item) => purgeExam(item),
  },

  mock_exam: {
    Model: MockExam,
    describe: (item) => ({
      title: item.title,
      subtitle: `Mock · ${item.durationMinutes} minutes`,
    }),
    ensureCanRestore: (item) => assertSubjectsExist(item.subjectIds, 'mock exam'),
    purge: (item) => purgeMockExam(item),
  },

  user: {
    Model: User,
    describe: (item) => ({
      title: item.fullName,
      subtitle: `${capitalize(item.role)} · ${item.email}`,
    }),
    purge: (item, actor) => purgeUser(item, actor),
  },

  subject: {
    Model: Subject,
    describe: (item) => ({ title: `${item.code} · ${item.name}`, subtitle: 'Subject' }),
    purge: (item) => purgeSubject(item),
  },

  board: {
    Model: Board,
    describe: (item) => ({ title: `${item.code} · ${item.name}`, subtitle: 'Board' }),
    purge: (item) => purgeBoard(item),
  },

  topic: {
    Model: Topic,
    populate: [{ path: 'subjectId', select: 'code' }],
    describe: (item) => ({
      title: item.name,
      subtitle: `Topic · ${item.subjectId?.code ?? 'Unknown subject'}`,
    }),
    ensureCanRestore: async (item) => {
      await assertSubjectsExist([item.subjectId], 'topic');
      if (
        item.parentId &&
        !(await Topic.exists({
          _id: item.parentId,
          subjectId: item.subjectId,
          isActive: true,
          parentId: null,
        }))
      )
        throw ApiError.conflict('Restore the parent topic first');
    },
    purge: (item) => purgeTopic(item),
  },

  class: {
    Model: SchoolClass,
    describe: (item) => ({ title: `${item.code} · ${item.name}`, subtitle: 'Class' }),
    purge: (item) => purgeClass(item),
  },
};

export const BIN_TYPE_NAMES = Object.keys(BIN_TYPES);

function scopedType(type) {
  if (type === 'organisation' && !inPlatformScope()) throw ApiError.forbidden();
  return BIN_TYPES[type];
}

/** How many records of each kind are in the bin. */
export async function getBinSummary() {
  const types = BIN_TYPE_NAMES.filter((type) => type !== 'organisation' || inPlatformScope());
  const counts = await Promise.all(
    types.map((type) =>
      BIN_TYPES[type].Model.countDocuments({ deletedAt: { $ne: null } }).setOptions({
        includeDeleted: true,
      }),
    ),
  );
  return Object.fromEntries(types.map((type, index) => [type, counts[index]]));
}

/** One page of a kind of record in the bin, most recently deleted first. */
export async function listBinItems(type, query) {
  const { page, limit } = query;
  const { Model, populate = [] } = scopedType(type);
  const filter = { deletedAt: { $ne: null, ...dateBounds(query) } };
  const { skip } = toMongoPagination({ page, limit });

  const [items, total] = await Promise.all([
    Model.find(filter)
      .setOptions({ includeDeleted: true })
      .sort('-deletedAt')
      .skip(skip)
      .limit(limit)
      .populate([
        ...populate,
        { path: 'deletedBy', select: type === 'organisation' ? 'email' : 'fullName' },
      ]),
    Model.countDocuments(filter).setOptions({ includeDeleted: true }),
  ]);

  return { items: items.map((item) => toBinItem(type, item)), total };
}

export async function restoreItem(type, id) {
  return transaction(async () => {
    const item = await findBinItem(type, id);

    await BIN_TYPES[type].ensureCanRestore?.(item);
    await takeFromBin(BIN_TYPES[type].Model, item._id);

    if (type === 'user' && isSeat({ role: item.role, status: item.status })) await recordUsage(1);
    const { title } = BIN_TYPES[type].describe(item);
    return { id: item.id, type, title };
  });
}

/** Removes a record for good. Only records already in the bin can be removed. */
export async function purgeItem(type, id, actor) {
  const item = await findBinItem(type, id);
  await BIN_TYPES[type].purge(item, actor);
}

async function findBinItem(type, id) {
  const { Model } = scopedType(type);
  const item = await Model.findOne({ _id: id, deletedAt: { $ne: null } }).setOptions({
    includeDeleted: true,
  });

  if (!item) throw ApiError.notFound('That item is not in the recycle bin');
  return item;
}

/** Fails if any of the subjects is missing or in the bin. */
async function assertSubjectsExist(subjectIds, what) {
  const unique = [...new Set(subjectIds.map(String))];
  const found = await Subject.countDocuments({ _id: { $in: unique } });

  if (found !== unique.length) {
    throw ApiError.conflict(`Restore the ${what}'s subject first, then restore the ${what}.`, {
      code: 'PARENT_IN_BIN',
    });
  }
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function toBinItem(type, item) {
  const { title, subtitle } = BIN_TYPES[type].describe(item);

  return {
    id: item.id,
    type,
    title,
    subtitle,
    deletedAt: item.deletedAt,
    deletedBy: item.deletedBy
      ? { id: item.deletedBy.id, fullName: item.deletedBy.fullName ?? item.deletedBy.email }
      : null,
  };
}
