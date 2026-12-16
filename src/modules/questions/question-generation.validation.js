import { z } from 'zod';

import { QUESTION_TYPE_VALUES } from '#config/constants.js';
import { objectIdSchema } from '#utils/validators.js';

export const MAX_TEXT_QUESTIONS = 10;
export const MAX_DIAGRAM_QUESTIONS = 3;

export const requestIdSchema = z.uuid().toLowerCase();

export const generationParamsSchema = z.object({ jobId: requestIdSchema });

export const questionGenerationGroupSchema = z.object({
  subjectId: objectIdSchema,
  topicId: objectIdSchema,
  type: z.enum(QUESTION_TYPE_VALUES),
  quantity: z.number().int().min(1).max(MAX_TEXT_QUESTIONS),
  includeDiagram: z.boolean().default(false),
});

export const diagramQuantityFits = ({ includeDiagram, quantity }) =>
  !includeDiagram || quantity <= MAX_DIAGRAM_QUESTIONS;

const { subjectId, topicId, type, quantity, includeDiagram } = questionGenerationGroupSchema.shape;

export const generateQuestionsSchema = z
  .object({
    classId: objectIdSchema,
    subjectId,
    topicId,
    boardId: objectIdSchema,
    type,
    quantity,
    includeDiagram,
    requestId: requestIdSchema,
  })
  .refine(diagramQuantityFits, {
    path: ['quantity'],
    message: `Generate up to ${MAX_DIAGRAM_QUESTIONS} questions with diagrams at a time`,
  });
