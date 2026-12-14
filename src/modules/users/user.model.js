import { Schema } from 'mongoose';
import { tenantModel } from '#modules/organisations/tenant-model.js';

import { ROLES, ROLE_VALUES } from '#config/constants.js';
import { baseSchemaOptions, toJsonPlugin } from '#utils/mongoose-plugins.js';
import { softDeletePlugin } from '#utils/soft-delete.js';

export const USER_STATUS = Object.freeze({ ACTIVE: 'active', DISABLED: 'disabled' });

const userSchema = new Schema(
  {
    email: {
      type: String,
      lowercase: true,
      trim: true,
    },
    registrationNumber: { type: String, trim: true, uppercase: true, maxlength: 40 },
    dateOfBirthHash: { type: String, select: false },
    hasDateOfBirth: { type: Boolean, default: false },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    passwordHash: {
      type: String,
      required() {
        return this.role !== ROLES.INDIVIDUAL;
      },
      select: false,
    },
    googleSubject: { type: String, select: false },
    role: { type: String, required: true, enum: ROLE_VALUES },
    status: {
      type: String,
      enum: Object.values(USER_STATUS),
      default: USER_STATUS.ACTIVE,
    },

    // Teachers: subjects they may author questions for (docs/02).
    subjects: [{ type: Schema.Types.ObjectId, ref: 'Subject' }],

    // Teachers' authoring scope and students' class memberships.
    classes: [{ type: Schema.Types.ObjectId, ref: 'SchoolClass' }],

    teacherBatchIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Batch' }], default: undefined },

    // Students: used for batch-level exam assignment (docs/03).
    batch: { type: String, trim: true },

    academicProfile: {
      classId: Schema.Types.ObjectId,
      boardId: Schema.Types.ObjectId,
    },
    individualPlanId: { type: Schema.Types.ObjectId, ref: 'Plan', default: undefined },
    lastLoginAt: { type: Date },
  },
  baseSchemaOptions,
);

toJsonPlugin(userSchema, { hide: ['passwordHash', 'googleSubject', 'dateOfBirthHash'] });
userSchema.get('toJSON').schemaFieldsOnly = true;
userSchema.plugin(softDeletePlugin);

userSchema.index({ organisationId: 1, role: 1, batch: 1 });

userSchema.virtual('isActive').get(function isActive() {
  return this.status === USER_STATUS.ACTIVE;
});

userSchema.methods.toClaims = function toClaims(sessionId) {
  return {
    sub: this._id.toString(),
    role: this.role,
    subjects: this.role === ROLES.TEACHER ? this.subjects.map(String) : [],
    sid: sessionId,
  };
};

userSchema.index(
  { organisationId: 1, email: 1 },
  { unique: true, name: 'org_email_unique_partial', partialFilterExpression: { email: { $type: 'string' } } },
);
userSchema.index(
  { organisationId: 1, registrationNumber: 1 },
  { unique: true, name: 'org_registration_number_unique', partialFilterExpression: { registrationNumber: { $type: 'string' } } },
);
userSchema.index(
  { organisationId: 1, googleSubject: 1 },
  { unique: true, partialFilterExpression: { googleSubject: { $type: 'string' } } },
);

userSchema.index({ organisationId: 1, status: 1 });
userSchema.index({ organisationId: 1, subjects: 1 });
userSchema.index({ organisationId: 1, classes: 1 });
userSchema.index({ organisationId: 1, batch: 1 });

export const User = tenantModel('User', userSchema);
