import { Types } from 'mongoose';

import { ApiError } from '#utils/api-error.js';

/**
 * Query helpers cast strings for `find()`, but aggregation pipelines do not, so
 * ids that reach a `$match` have to be cast explicitly.
 */
export function toObjectId(value) {
  if (value instanceof Types.ObjectId) return value;

  if (!Types.ObjectId.isValid(String(value))) {
    throw ApiError.badRequest(`Invalid id: ${value}`, { code: 'INVALID_ID' });
  }
  return Types.ObjectId.createFromHexString(String(value));
}

export function toObjectIds(values = []) {
  return values.map(toObjectId);
}
