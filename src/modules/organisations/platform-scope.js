import { organisationId, withOrganisation } from './context.js';

export const PLATFORM_LEARNER_SCOPE = 'a24244ed20684a4f993415cf';
export const INDIVIDUAL_SLUG = 'individual';

export function withPlatformScope(task) {
  return withOrganisation(PLATFORM_LEARNER_SCOPE, task);
}

export function inPlatformScope() {
  return String(organisationId()) === PLATFORM_LEARNER_SCOPE;
}
