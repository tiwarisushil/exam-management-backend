import { transaction } from '#utils/transaction.js';
import { recordUsage, isSeat } from '#modules/organisations/billing.js';
import { ROLES } from '#config/constants.js';
import { User } from '#modules/users/user.model.js';
import { Subject } from '#modules/subjects/subject.model.js';
import { hashPassword } from '#utils/password.js';

export const PASSWORDS = Object.freeze({
  valid: 'Passw0rd!Strong',
  replacement: 'Passw0rd!Changed',
});

export async function createUser({
  role = ROLES.ADMIN,
  email = `${role}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@exam.test`,
  password = PASSWORDS.valid,
  fullName = `Test ${role}`,
  subjects = [],
  classes = [],
  batch,
} = {}) {
  const user = await transaction(async () => {
    const created = await User.create({
      fullName,
      email,
      role,
      passwordHash: await hashPassword(password),
      subjects,
      classes,
      batch: role === ROLES.STUDENT ? (batch ?? 'BATCH-A') : undefined,
    });

    if (isSeat(created)) await recordUsage(1);
    return created;
  });
  return { user, email, password };
}

export function createSubject({ code = 'MATH', name = 'Mathematics' } = {}) {
  return Subject.create({ code, name });
}
