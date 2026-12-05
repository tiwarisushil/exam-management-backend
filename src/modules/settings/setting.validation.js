import { z } from 'zod';

import { QUESTION_TYPE_VALUES } from '#config/constants.js';

export const updateQuestionTypesSchema = z.object({
  enabledTypes: z.array(z.enum(QUESTION_TYPE_VALUES)).min(1, 'Keep at least one type enabled'),
});
