import { AsyncLocalStorage } from 'node:async_hooks';
import { Types } from 'mongoose';

const scope = new AsyncLocalStorage();
export function withOrganisation(id, task) {
  return scope.run(new Types.ObjectId(String(id)), task);
}
export function organisationId() {
  const id = scope.getStore();
  if (!id) throw new Error('Organisation context required');
  return id;
}
