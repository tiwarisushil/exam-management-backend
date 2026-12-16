import { Types } from 'mongoose';

import { organisationId } from '#modules/organisations/context.js';
import { PLATFORM_LEARNER_SCOPE } from '#modules/organisations/platform-scope.js';
import { Setting } from '#modules/settings/setting.model.js';
import { toMongoPagination } from '#utils/pagination.js';

async function receiptSources(items, scope) {
  const unlabelled = items.filter(({ source }) => !source);
  if (!unlabelled.length) return new Map();

  const globalScope = new Types.ObjectId(PLATFORM_LEARNER_SCOPE);
  const receipts = await Setting.collection
    .find(
      {
        organisationId: { $in: [scope, globalScope] },
        key: { $in: unlabelled.map(({ id }) => `question_generation:${id}`) },
      },
      { projection: { key: 1, organisationId: 1, 'value.mockExamId': 1 } },
    )
    .toArray();
  return new Map(
    receipts.flatMap((receipt) => {
      const id = receipt.key.split(':')[1];
      if (scope.equals(receipt.organisationId)) return [[id, 'question_bank']];
      return receipt.value.mockExamId ? [[id, 'mock_exam']] : [];
    }),
  );
}

export async function listOrganisationGenerationUsage(paging) {
  const scope = organisationId();
  const { skip, limit } = toMongoPagination(paging);
  const [result] = await Setting.collection
    .aggregate([
      {
        $match: {
          organisationId: scope,
          $or: [
            { key: /^question_quota:/, 'value.completed': true },
            {
              key: /^question_generation:/,
              'value.quotaMetered': { $ne: true },
              'value.questionIds.0': { $exists: true },
            },
          ],
        },
      },
      {
        $project: {
          _id: 0,
          id: { $arrayElemAt: [{ $split: ['$key', ':'] }, 1] },
          generatedAt: {
            $cond: [
              { $isArray: '$value.questionIds' },
              '$createdAt',
              { $ifNull: ['$value.completedAt', '$updatedAt'] },
            ],
          },
          questionCount: {
            $cond: [
              { $isArray: '$value.questionIds' },
              { $size: '$value.questionIds' },
              '$value.quantity',
            ],
          },
          source: { $cond: [{ $isArray: '$value.questionIds' }, 'question_bank', '$value.source'] },
        },
      },
      {
        $unionWith: {
          coll: 'questiongenerations',
          pipeline: [
            { $match: { organisationId: scope, 'questionIds.0': { $exists: true } } },
            {
              $lookup: {
                from: Setting.collection.name,
                let: { receiptKey: { $concat: ['question_generation:', { $toString: '$_id' }] } },
                pipeline: [
                  { $match: { organisationId: scope, $expr: { $eq: ['$key', '$$receiptKey'] } } },
                  { $project: { _id: 1 } },
                ],
                as: 'currentReceipt',
              },
            },
            { $match: { 'currentReceipt.0': { $exists: false } } },
            {
              $project: {
                _id: 0,
                id: { $toString: '$_id' },
                generatedAt: { $ifNull: ['$createdAt', null] },
                questionCount: { $size: '$questionIds' },
                source: { $literal: 'question_bank' },
              },
            },
          ],
        },
      },
      {
        $facet: {
          items: [{ $sort: { generatedAt: -1, id: -1 } }, { $skip: skip }, { $limit: limit }],
          total: [{ $count: 'count' }],
        },
      },
    ])
    .toArray();
  const sources = await receiptSources(result.items, scope);
  return {
    items: result.items.map((item) => ({
      ...item,
      generatedAt: item.generatedAt ?? null,
      source: item.source ?? sources.get(item.id) ?? 'unknown',
    })),
    total: result.total[0]?.count ?? 0,
  };
}
