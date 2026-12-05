import { z } from 'zod';

/** Shared primitives so every module validates identities the same way. */
export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid ObjectId');

export const emailSchema = z.string().trim().toLowerCase().email();

/** One password policy for registration, admin reset and self-service change. */
export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128)
  .regex(/[a-z]/, 'Password must include a lowercase letter')
  .regex(/[A-Z]/, 'Password must include an uppercase letter')
  .regex(/\d/, 'Password must include a digit');

export const idParamSchema = z.object({ id: objectIdSchema });
