import * as test from 'node:test';
import { withOrganisation } from '#modules/organisations/context.js';
export const fixtureId = '610000000000000000000001';
export const describe = test.describe;
const scoped =
  (fn) =>
  (...args) =>
    withOrganisation(fixtureId, () => fn(...args));
export const before = (fn) => test.before(scoped(fn));
export const beforeEach = (fn) => test.beforeEach(scoped(fn));
export const after = (fn) => test.after(scoped(fn));
export const it = (name, fn) => test.it(name, scoped(fn));
