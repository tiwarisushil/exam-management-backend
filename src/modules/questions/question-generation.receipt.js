import { organisationId, withOrganisation } from '#modules/organisations/context.js';
import { questionBankForScope } from '#modules/questions/question.model.js';
import { Setting } from '#modules/settings/setting.model.js';

const receiptKey = (id) => `question_generation:${id}`;

export async function findGenerationReceipt(id, session) {
  const record = await Setting.findOne({ key: receiptKey(id) })
    .select('value')
    .lean();
  if (record) return record.value;

  // Read prior completions during rollout without creating the old collection.
  return Setting.db
    .collection('questiongenerations')
    .findOne(
      { _id: id, organisationId: organisationId() },
      { projection: { requestHash: 1, questionIds: 1 }, session },
    );
}

export function saveGenerationReceipt(
  id,
  requestHash,
  questionIds,
  mockExamId,
  diagramCount,
  quotaMetered,
  textFallbackCount = 0,
) {
  return Setting.create({
    key: receiptKey(id),
    value: {
      requestHash,
      questionIds,
      ...(mockExamId && { mockExamId }),
      diagramCount,
      quotaMetered,
      ...(textFallbackCount && { textFallbackCount }),
    },
  });
}

export async function backfillGeneratedQuestions() {
  let updated = 0;
  const current = Setting.collection.find(
    { key: /^question_generation:/ },
    { projection: { organisationId: 1, 'value.questionIds': 1 } },
  );
  for await (const { organisationId: scope, value } of current) {
    updated += await markReceiptQuestions(scope, value?.questionIds);
  }

  const legacy = Setting.db
    .collection('questiongenerations')
    .find({}, { projection: { organisationId: 1, questionIds: 1 } });
  for await (const { organisationId: scope, questionIds } of legacy) {
    updated += await markReceiptQuestions(scope, questionIds);
  }
  return updated;
}

async function markReceiptQuestions(scope, questionIds) {
  if (!scope || !questionIds?.length) return 0;
  const { modifiedCount } = await withOrganisation(scope, () =>
    questionBankForScope()
      .updateMany(
        { _id: { $in: questionIds }, aiGenerated: { $ne: true } },
        { $set: { aiGenerated: true } },
        { timestamps: false },
      )
      .exec(),
  );
  return modifiedCount;
}
