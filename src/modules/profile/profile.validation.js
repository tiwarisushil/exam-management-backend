import { z } from 'zod';

/**
 * Self-service edits only. Role, status, subject scope, batch and email are
 * admin-controlled: email is the login identity and there is no verification
 * flow yet, and a teacher must not be able to widen their own subject scope.
 * `.strict()` makes an attempt to send those fields fail loudly instead of
 * being silently dropped.
 */
export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');
