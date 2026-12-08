import { organisationId } from '#modules/organisations/context.js';


import { StatusCodes } from 'http-status-codes';

import { config } from '#config/index.js';
import { assertSubjectScope } from '#middlewares/authorize.js';
import { saveImage } from '#modules/media/s3-storage.js';
import { ApiError } from '#utils/api-error.js';

const { media } = config;

export function createUploadAuth({ subjectId }, user, baseUrl) {
  assertMediaEnabled();
  if (subjectId) assertSubjectScope(user, subjectId);

  const common = {
    driver: media.driver,
    maxFileBytes: media.maxFileBytes,
    allowedTypes: media.allowedTypes,
  };

  const query = subjectId ? '?subjectId=' + subjectId : '';
  return { ...common, uploadUrl: baseUrl + '/upload' + query };
}

export async function uploadImage(buffer, { subjectId, fileName }, user) {
  assertMediaEnabled();
  if (subjectId) assertSubjectScope(user, subjectId);
  return saveImage(buffer, { subjectId, fileName });
}

/**
 * Questions may only reference images from our own storage, so a question can
 * never embed tracking pixels or arbitrary third-party URLs.
 */
export function assertMediaReferences(items) {
  const list = items.filter(Boolean);
  if (list.length === 0) return;

  assertMediaEnabled();

  const prefix = `${media.urlEndpoint}/${organisationId()}/`;
  const foreign = list.filter((item) => !new URL(item.url).href.startsWith(prefix));

  if (foreign.length > 0) {
    throw ApiError.badRequest('Images must be uploaded through the question editor', {
      code: 'INVALID_MEDIA_URL',
      details: foreign.map((item) => ({
        field: 'media',
        message: `Not an uploaded image: ${item.url}`,
      })),
    });
  }
}

export function getMediaStatus() {
  return {
    enabled: media.enabled,
    driver: media.driver,
    maxFileBytes: media.maxFileBytes,
    allowedTypes: media.allowedTypes,
  };
}

function assertMediaEnabled() {
  if (!media.enabled) {
    throw new ApiError(
      StatusCodes.SERVICE_UNAVAILABLE,
      'Image uploads are not configured on this server',
      { code: 'MEDIA_NOT_CONFIGURED' },
    );
  }
}
