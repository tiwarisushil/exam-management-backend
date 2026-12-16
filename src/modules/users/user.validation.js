import { DATE_FIELDS, withDateRange } from '#utils/date-range.js';
import { z } from 'zod';

import { ROLE_VALUES } from '#config/constants.js';
import { detectImageType, readDimensions } from '#modules/media/s3-storage.js';
import { USER_STATUS } from '#modules/users/user.model.js';
import { paginationQuerySchema, sortSchema } from '#utils/pagination.js';
import { emailSchema, objectIdSchema, passwordSchema } from '#utils/validators.js';

export { idParamSchema, objectIdSchema } from '#utils/validators.js';

export const attemptHistoryQuerySchema = withDateRange(z.object({}), DATE_FIELDS.attempts);

const organisationRoles = ROLE_VALUES.filter((role) => role !== 'individual');

// The client resizes the selected photo before sending it with the account.
const photoPrefix = 'data:image/jpeg;base64,';
function isTeacherPhoto(value) {
  if (value.length > 65536 || !value.startsWith(photoPrefix)) return false;
  const data = value.slice(photoPrefix.length);
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data || detectImageType(bytes)?.type !== 'image/jpeg') {
    return false;
  }
  const { width, height } = readDimensions(bytes, 'image/jpeg');
  const endsWithJpegMarker = bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
  return width > 0 && width <= 192 && height > 0 && height <= 192 && endsWithJpegMarker;
}

const teacherDetails = z.object({
  phone: z
    .string()
    .trim()
    .max(30)
    .refine(
      (value) => /^\+?[\d ().-]+$/.test(value) && /^\d{7,15}$/.test(value.replace(/\D/g, '')),
      'Enter a phone number with 7 to 15 digits',
    ),
  qualifications: z.string().trim().min(1).max(300),
  designation: z.string().trim().min(1).max(100),
  experienceYears: z.number().min(0).max(100),
  photo: z
    .string()
    .max(65536)
    .refine(isTeacherPhoto, 'Choose a valid teacher photo')
    .describe('JPEG data URL up to 192 × 192 pixels'),
});

export const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: emailSchema.optional(),
  password: passwordSchema.optional(),
  role: z.enum(organisationRoles),
  ...teacherDetails.partial().shape,
  subjects: z.array(objectIdSchema).max(50).optional(),
  classes: z.array(objectIdSchema).max(50).optional(),
  batch: z.string().trim().max(50).optional(),
  boardId: objectIdSchema.optional(),
  registrationNumber: z.string().trim().min(1).max(40).optional(),
  dateOfBirth: z.iso.date().optional(),
}).refine((value) => value.role === 'student'
  ? (value.email ? Boolean(value.password) : Boolean(value.registrationNumber && value.dateOfBirth))
  : Boolean(value.email && value.password), {
  message: 'Email and password are required for staff accounts',
  path: ['email'],
}).refine((value) => !value.dateOfBirth || Boolean(value.registrationNumber), {
  message: 'Registration number is required with date of birth',
  path: ['registrationNumber'],
}).refine((value) => value.role !== 'student' || value.email || (value.registrationNumber && value.dateOfBirth), {
  message: 'Email is optional only when registration number and date of birth are provided',
  path: ['email'],
});

export const bulkCreateStudentsSchema = z.object({
  classId: objectIdSchema,
  batch: z.string().trim().max(50).optional(),
  students: z.array(z.object({
    fullName: z.string().trim().min(2).max(120),
    email: emailSchema.optional(),
    registrationNumber: z.string().trim().min(1).max(40).optional(),
    dateOfBirth: z.iso.date().optional(),
  }).refine((row) => !row.dateOfBirth || Boolean(row.registrationNumber), {
    message: 'Registration number is required with date of birth',
    path: ['registrationNumber'],
  }).refine((row) => row.email || (row.registrationNumber && row.dateOfBirth), {
    message: 'Email is optional only with registration number and date of birth',
    path: ['email'],
  })).min(1).max(500),
});

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    ...Object.fromEntries(
      Object.entries(teacherDetails.shape).map(([key, schema]) => [key, schema.nullable()]),
    ),
    role: z.enum(organisationRoles),
    status: z.enum(Object.values(USER_STATUS)),
    subjects: z.array(objectIdSchema).max(50),
    classes: z.array(objectIdSchema).max(50),
    batch: z.string().trim().max(50),
    password: passwordSchema,
    email: emailSchema,
    registrationNumber: z.string().trim().min(1).max(40).nullable(),
    dateOfBirth: z.iso.date().nullable(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const listUsersQuerySchema = withDateRange(
  paginationQuerySchema.extend({
    sort: sortSchema(['fullName', 'email', 'role', 'status', 'batch', 'createdAt', 'lastLoginAt']),
    role: z.enum(organisationRoles).optional(),
    status: z.enum(Object.values(USER_STATUS)).optional(),
    batch: z.string().trim().max(50).optional(),
    excludeBatch: z.string().trim().min(1).max(50).optional(),
    unassignedBatch: z.literal('true').optional(),
    subjectId: objectIdSchema.optional(),
    classId: objectIdSchema.optional(),
    search: z.string().trim().max(120).optional(),
  }),
  DATE_FIELDS.accounts,
);
