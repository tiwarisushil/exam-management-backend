import { z } from 'zod';

import { objectIdSchema } from '#utils/validators.js';

/** An image already uploaded to ImageKit, referenced from a question or option. */
export const mediaItemSchema = z.object({
  url: z.string().url().max(1000),
  fileId: z.string().trim().min(1).max(100),
  filePath: z.string().trim().max(500).optional(),
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
  // Read aloud to screen-reader users; describe what the diagram shows.
  alt: z.string().trim().max(300).optional(),
});

export const uploadAuthQuerySchema = z.object({
  subjectId: objectIdSchema.optional(),
});

export const uploadQuerySchema = z.object({
  subjectId: objectIdSchema.optional(),
  fileName: z.string().trim().max(200).optional(),
});
