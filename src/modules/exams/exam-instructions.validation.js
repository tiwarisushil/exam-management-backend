import { z } from 'zod';
import { sanitizeRichText } from '#utils/rich-text.js';

export const examInstructionsSchema = z
  .string()
  .max(20_000)
  .transform((value) => sanitizeRichText(value))
  .refine(({ text }) => text.length <= 2000, 'Instructions must be at most 2,000 characters')
  .transform(({ html, text }) => (text ? html : ''))
  .pipe(z.string().max(20_000));
