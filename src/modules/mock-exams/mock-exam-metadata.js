import { z } from 'zod';

import { assertClassesUsable } from '#modules/classes/class.service.js';
import { reserveCustomBatches, unknownAssignableBatches } from '#modules/batches/batch-catalog.js';

import {
  academicTargetFields,
  validateAcademicOptions,
} from '#modules/individuals/individual-curriculum.js';
import { loadMockExam } from '#modules/mock-exams/mock-exam-rules.js';
import { Plan } from '#modules/organisations/models.js';
import { ApiError } from '#utils/api-error.js';
import { transaction } from '#utils/transaction.js';
import { objectIdSchema } from '#utils/validators.js';

export const platformMockMetadataSchema = z
  .strictObject({
    bundleOnly: z.boolean().optional(),
    planIds: z.array(objectIdSchema).max(100).optional(),
    price: z
      .object({
        amountMinor: z.number().int().min(0).max(100_000_000),
        currency: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{3}$/),
      })
      .nullable()
      .optional(),
    eligibility: z.strictObject(academicTargetFields).optional(),
  })
  .refine((fields) => Object.keys(fields).length > 0, 'Provide at least one field to update');

export async function updatePlatformMockMetadata(id, input, user) {
  const mock = await loadMockExam(id);
  const { planIds, price, eligibility } = input;
  if (input.bundleOnly !== undefined) mock.bundleOnly = input.bundleOnly;
  if (eligibility) {
    const newTargets = Object.fromEntries(
      Object.entries(eligibility).map(([field, ids]) => [
        field,
        ids.filter((id) => !mock.eligibility?.[field]?.some((previous) => String(previous) === id)),
      ]),
    );
    await validateAcademicOptions(newTargets, true);
    mock.eligibility = eligibility;
  }
  if (price !== undefined) mock.price = price;
  if (planIds) {
    const unique = [...new Set(planIds)];
    if (
      (await Plan.countDocuments({ _id: { $in: unique }, audience: 'individual' })) !==
      unique.length
    ) {
      throw ApiError.badRequest('Choose plans for this mock audience');
    }
    mock.planIds = unique;
  }
  mock.updatedBy = user.id;
  await mock.save();
  return {
    bundleOnly: mock.bundleOnly,
    planIds: mock.planIds,
    price: mock.price,
    eligibility: mock.toJSON().eligibility,
  };
}

export const organisationMockAudienceSchema = z
  .strictObject({
    batches: z.array(z.string().trim().min(1).max(50)).max(100).optional(),
    classIds: z.array(objectIdSchema).max(100).optional(),
  })
  .refine((fields) => Object.keys(fields).length > 0, 'Provide batches or classes');

export async function updateOrganisationMockAudience(id, input, user) {
  return transaction(async () => {
    const mock = await loadMockExam(id);
    const current = mock.organisationAudience;
    const { batches, classIds } = input;

    if (batches) {
      const unique = [...new Set(batches)];
      const added = unique.filter((batch) => !current.batches.includes(batch));
      if ((await unknownAssignableBatches(added)).length) {
        throw ApiError.badRequest('Choose batches from this organisation', {
          code: 'UNKNOWN_BATCH',
        });
      }
      await reserveCustomBatches(unique);
      current.batches = unique;
    }

    if (classIds) {
      const unique = [...new Set(classIds.map((classId) => classId.toLowerCase()))];
      const saved = new Set(current.classIds.map(String));
      await assertClassesUsable(unique.filter((classId) => !saved.has(classId)));
      current.classIds = unique;
    }

    mock.updatedBy = user.id;
    await mock.save();
    return { organisationAudience: current };
  });
}
