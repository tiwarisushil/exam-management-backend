import { Organisation, Plan } from '#modules/organisations/models.js';
import { fixtureId } from './tenant.js';
import assert from 'node:assert/strict';

import { config } from '#config/index.js';
import { closeInfrastructure, initInfrastructure } from '#loaders/index.js';
import { mongoose } from '#loaders/mongoose.js';
import { getRedis } from '#loaders/redis.js';
import { createApp } from '../../src/app.js';

export const app = createApp();
export const root = config.server.apiPrefix;
export const prefix = root + '/orgs/test-school';

export async function setupTestEnv() {
  if (!config.isTest) throw new Error('Refusing to run tests outside NODE_ENV=test');
  await initInfrastructure();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await resetState();
}

/** The reset below empties the whole database, so it must never be a real one. */
function assertTestDatabase() {
  const name = mongoose.connection.name;
  if (!/test/i.test(name)) {
    throw new Error(`Refusing to reset database "${name}": its name must contain "test"`);
  }
}

export async function teardownTestEnv() {
  await clearTestState();
  await closeInfrastructure();
}

/** Clears the test database and every Redis key under the test prefix. */
async function clearTestState() {
  assertTestDatabase();

  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));

  const redis = getRedis();
  const { keyPrefix } = config.redis;
  const stream = redis.scanStream({ match: `${keyPrefix}*`, count: 300 });

  for await (const keys of stream) {
    if (keys.length > 0) {
      await redis.del(...keys.map((key) => key.slice(keyPrefix.length)));
    }
  }
}

export async function resetState() {
  await clearTestState();
  const plan = await Plan.create({
    name: 'Test plan',
    tier: 'basic',
    studentLimit: 100,
    examLimit: 100,
    currency: 'INR',
    studentRate: 25,
    examRate: 100,
  });
  await Organisation.create({
    _id: fixtureId,
    slug: 'test-school',
    name: 'Test School',
    subscription: {
      planId: plan._id,
      name: plan.name,
      tier: plan.tier,
      studentLimit: plan.studentLimit,
      examLimit: plan.examLimit,
    },
  });
}

/**
 * Asserts a status and reports the response body when it does not match.
 * Worth it because the cluster is remote: a slow dependency otherwise shows up
 * as a bare "expected 200" with no clue about the actual failure.
 */
export function expectStatus(response, status) {
  assert.equal(
    response.status,
    status,
    `expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`,
  );
  return response;
}

/** Reads the httpOnly refresh cookie that the auth routes set. */
export function readRefreshCookie(response) {
  const cookies = response.headers['set-cookie'] ?? [];
  const cookie = cookies.find((value) => value.startsWith(`${config.auth.refreshCookieName}=`));
  if (!cookie) return undefined;

  const value = cookie.split(';')[0].split('=')[1];
  return value ? decodeURIComponent(value) : undefined;
}
