import express from 'express';

import { config } from '#config/index.js';
import { parsePaperThumbnail } from '#modules/media/s3-storage.js';
import { ApiError } from '#utils/api-error.js';
import { publishAudienceSchema } from './paper-audience.js';

const maxThumbnailBytes = config.media.thumbnails.maxFileBytes;
const parseMultipart = express.raw({
  type: 'multipart/form-data',
  limit: maxThumbnailBytes + 512 * 1024,
});

export const parsePublication = [
  parsePaperThumbnail,
  parseMultipart,
  async (req, _res, next) => {
    if (req.is('multipart/form-data')) {
      let fields;
      try {
        fields = await new Response(req.body, {
          headers: { 'Content-Type': req.get('Content-Type') },
        }).formData();
      } catch {
        throw ApiError.badRequest('Invalid publication form');
      }
      const file = fields.get('thumbnail');
      if (file !== null && (typeof file === 'string' || file.size > maxThumbnailBytes)) {
        throw ApiError.badRequest('Choose a thumbnail within the upload size limit');
      }
      req.publication = {
        audience: parseAudience(fields.get('audience')),
        thumbnail: file ? Buffer.from(await file.arrayBuffer()) : undefined,
      };
    } else {
      req.publication = Buffer.isBuffer(req.body)
        ? { thumbnail: req.body }
        : { audience: parseAudience(req.body?.audience) };
    }
    next();
  },
];

function parseAudience(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw ApiError.badRequest('Invalid publication audience');
    }
  }
  const result = publishAudienceSchema.safeParse(value);
  if (!result.success) throw ApiError.badRequest(result.error.issues[0].message);
  return result.data;
}
