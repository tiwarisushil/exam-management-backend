import { Router } from 'express';
import { z } from 'zod';
import { validate } from '#middlewares/validate.js';
import { ApiError } from '#utils/api-error.js';
import { sendCreated, sendSuccess } from '#utils/api-response.js';
import { transaction } from '#utils/transaction.js';
import { idParamSchema, objectIdSchema } from '#utils/validators.js';
import { ExamCategory, MockTestBundle } from './bundle.models.js';

export const categoryAdmin = Router();
const input = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .transform((s) => s.replace(/\s+/g, ' ')),
  subtitle: z.string().trim().max(80).optional(),
  icon: z
    .enum([
      'exam',
      'engineering',
      'medical',
      'government',
      'bank',
      'civil',
      'school',
      'railway',
      'law',
      'teaching',
    ])
    .optional(),
  position: z.number().int().min(0).max(9999).optional(),
  active: z.boolean().optional(),
  bundleIds: z.array(objectIdSchema.toLowerCase()).optional(),
});

async function save(req, res) {
  const { bundleIds, ...fields } = req.body;
  const editing = !!req.params.id;
  try {
    const row = await transaction(async () => {
      const category = editing
        ? await ExamCategory.findByIdAndUpdate(req.params.id, { $set: fields }, { new: true })
        : await ExamCategory.create(fields);
      if (!category) throw ApiError.notFound('Exam category not found');
      if (bundleIds) {
        const ids = [...new Set(bundleIds)];
        if ((await MockTestBundle.countDocuments({ _id: { $in: ids } })) !== ids.length)
          throw ApiError.badRequest('Select existing bundles');
        await MockTestBundle.updateMany(
          { categoryIds: category._id, _id: { $nin: ids } },
          { $pull: { categoryIds: category._id } },
        );
        if (ids.length)
          await MockTestBundle.updateMany(
            { _id: { $in: ids }, categoryIds: { $ne: category._id } },
            { $addToSet: { categoryIds: category._id } },
          );
      }
      return category;
    });
    return editing ? sendSuccess(res, row) : sendCreated(res, row);
  } catch (e) {
    if (e.code === 11000) throw ApiError.conflict('An exam category with this name already exists');
    throw e;
  }
}
export { input as categoryInput };
categoryAdmin.post('/', validate({ body: input }), save);
categoryAdmin.patch(
  '/:id',
  validate({
    params: idParamSchema,
    body: input.partial().refine((v) => Object.keys(v).length > 0),
  }),
  save,
);
