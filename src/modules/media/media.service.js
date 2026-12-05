import { organisationId } from '#modules/organisations/context.js';
import { randomUUID } from 'node:crypto';

import { StatusCodes } from 'http-status-codes';

import { config } from '#config/index.js';
import { assertSubjectScope } from '#middlewares/authorize.js';
import { detectImageType, saveLocalImage } from '#modules/media/local-storage.js';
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
  if (media.driver === 'local') return saveLocalImage(buffer, { subjectId, fileName });
  if (!Buffer.isBuffer(buffer)) throw ApiError.badRequest('Send the image as the request body');
  // SVG is served only by the configured external image CDN.
  const svg = /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(buffer.toString('utf8', 0, 1024));
  const type = detectImageType(buffer) ?? (svg && { type:'image/svg+xml', ext:'svg' });
  if (!type) throw ApiError.badRequest('Unsupported image');
  const folder = media.folderRoot + '/' + organisationId() + '/' + (subjectId ?? 'unsorted');
  return uploadToImageKit(buffer, type, folder);
}

async function uploadToImageKit(buffer, type, folder) {
  const body = new FormData();
  body.set('file', new Blob([buffer], { type: type.type }), 'image.' + type.ext);
  body.set('fileName', randomUUID() + '.' + type.ext);
  body.set('folder', folder);
  const response = await fetch(media.uploadUrl, {
    method: 'POST',
    body,
    headers: { Authorization: 'Basic ' + Buffer.from(media.privateKey + ':').toString('base64') },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new ApiError(502, 'Image storage rejected the upload');
  const { url, fileId, filePath, width, height } = await response.json();
  return { url, fileId, filePath, width, height };
}

/**
 * Questions may only reference images from our own storage, so a question can
 * never embed tracking pixels or arbitrary third-party URLs.
 */
export function assertMediaReferences(items) {
  const list = items.filter(Boolean);
  if (list.length === 0) return;

  assertMediaEnabled();

  const root = media.driver === 'local' ? '' : media.folderRoot;
  const prefix = `${media.urlEndpoint}${root}/${organisationId()}/`;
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
