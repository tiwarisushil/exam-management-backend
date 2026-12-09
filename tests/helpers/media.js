import { Types } from 'mongoose';
import { config } from '#config/index.js';
import { fixtureId } from './tenant.js';

export function questionImage(name, organisation = fixtureId) {
  const fileId = new Types.ObjectId().toString();
  const filePath = `/${organisation}/unsorted/s3-${fileId}-${name}.png`;
  return { fileId, url: config.media.urlEndpoint + filePath };
}
