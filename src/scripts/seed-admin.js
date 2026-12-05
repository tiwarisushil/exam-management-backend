import process from 'node:process';

import { env } from '#config/index.js';
import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { PlatformAdmin } from '#modules/organisations/models.js';
import { logger } from '#utils/logger.js';
import { hashPassword } from '#utils/password.js';

/**
 * Creates the platform super-admin used to provision organisations.
 *
 * Usage: npm run seed:admin   (reads SEED_ADMIN_* from .env)
 */
async function seedAdmin() {
  const email = env.SEED_ADMIN_EMAIL?.toLowerCase();
  const password = env.SEED_ADMIN_PASSWORD;

  if (!email || !password) {
    throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD before running this script');
  }

  await initInfrastructure();

  const existing = await PlatformAdmin.findOne({ email });
  if (existing) {
    logger.info({ email }, 'Admin already exists, nothing to do');
    return;
  }

  const admin = await PlatformAdmin.create({
    email,
    passwordHash: await hashPassword(password),
  });

  logger.info({ userId: admin.id, email }, 'Platform super-admin created');
}

seedAdmin()
  .then(async () => {
    await closeInfrastructure();
    process.exit(0);
  })
  .catch(async (error) => {
    logger.error({ err: error }, 'Admin seed failed');
    await closeInfrastructure();
    process.exit(1);
  });
