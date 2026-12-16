import { Schema } from 'mongoose';
import { z } from 'zod';

import { sanitizeRichText } from '#utils/rich-text.js';

/**
 * Header printed at the top of the offline paper PDF. Staff fill it in the first
 * time they export a paper. It is print-only, so it stays editable after publishing.
 */
export const printHeaderField = {
  type: new Schema(
    {
      title: { type: String, required: true, trim: true, maxlength: 150 },
      subtitle: { type: String, trim: true, maxlength: 150, default: '' },
      time: { type: String, required: true, trim: true, maxlength: 60 },
      maxMarks: { type: String, required: true, trim: true, maxlength: 30 },
      // Sanitized rich text HTML.
      note: { type: String, trim: true, maxlength: 20000, default: '' },
    },
    { _id: false },
  ),
  default: null,
};

export const printHeaderSchema = z.strictObject({
  title: z.string().trim().min(1, 'Enter the paper heading').max(150),
  subtitle: z.string().trim().max(150).default(''),
  time: z.string().trim().min(1, 'Enter the time allowed').max(60),
  maxMarks: z.string().trim().min(1, 'Enter the maximum marks').max(30),
  note: z
    .string()
    .max(20_000)
    .transform((value) => sanitizeRichText(value))
    .refine(({ text }) => text.length <= 1000, 'The note must be at most 1,000 characters')
    .transform(({ html, text }) => (text ? html : ''))
    .pipe(z.string().max(20_000))
    .default(''),
});

export async function savePrintHeader(paper, header, user) {
  paper.printHeader = header;
  paper.updatedBy = user.id;
  await paper.save();
  return paper.toJSON().printHeader;
}
