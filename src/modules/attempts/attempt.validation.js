import { z } from 'zod';

import { INTEGRITY_WARNING_TYPES } from '#config/constants.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid ObjectId');

export const idParamSchema = z.object({ id: objectId });
export const examIdParamSchema = z.object({ examId: objectId });
export const mockExamIdParamSchema = z.object({ mockExamId: objectId });

export const applyBodySchema = z.object({
  note: z.string().trim().max(500).optional(),
});

/** Answer value shape per question type (docs/03). */
const answerValueSchema = z.union([
  z.boolean(),
  z.string().trim().max(2000),
  z.array(z.string().trim().min(1).max(2000)).max(20),
  z.null(),
]);

/** Batch autosave payload (docs/05). Kept small to survive 20k concurrent saves. */
export const saveAnswersSchema = z
  .object({
    answers: z
      .array(
        z.object({
          questionId: objectId,
          value: answerValueSchema,
          savedAt: z.coerce.date().optional(),
        }),
      )
      .max(100),
    timing: z
      .array(z.object({ questionId: objectId, seconds: z.number().int().min(0).max(604800) }))
      .max(100)
      .optional(),
    clientSavedAt: z.coerce.date(),
  })
  .refine((data) => data.answers.length || data.timing?.length, 'Provide answers or active time');

export const submitSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const integrityWarningSchema = z.object({
  type: z
    .enum(Object.values(INTEGRITY_WARNING_TYPES))
    .default(INTEGRITY_WARNING_TYPES.FULLSCREEN_EXIT),
  detail: z.string().trim().max(200).optional(),
  userAgent: z.string().trim().max(300).optional(),
});
