import { organisationId } from '#modules/organisations/context.js';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import express from 'express';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { config } from '#config/index.js';
import { ApiError } from '#utils/api-error.js';

const { media } = config;
const s3 = media.driver === 's3' ? new S3Client({ region: media.region }) : null;

async function storeImage(prefix, folder, name, buffer, type) {
  if (!s3) throw new ApiError(503, 'Configure S3 media storage before uploading');
  await s3.send(
    new PutObjectCommand({
      Bucket: media.bucket,
      Key: ['exam-media', prefix, folder, name].join('/'),
      Body: buffer,
      ContentType: type,
    }),
  );
}

/** Magic-byte sniffing: the declared Content-Type alone is never trusted. */
const SIGNATURES = [
  { type: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    type: 'image/png',
    ext: 'png',
    test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  { type: 'image/gif', ext: 'gif', test: (b) => b.subarray(0, 4).toString('ascii') === 'GIF8' },
  {
    type: 'image/webp',
    ext: 'webp',
    test: (b) =>
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP',
  },
];

export function detectImageType(buffer) {
  return SIGNATURES.find((signature) => buffer.length >= 12 && signature.test(buffer)) ?? null;
}

export async function saveLogo(buffer, owner) {
  const detected = Buffer.isBuffer(buffer) && detectImageType(buffer);
  if (!detected) throw ApiError.badRequest('Choose a PNG, JPEG, WebP or GIF logo');

  const name = `s3-${randomBytes(12).toString('hex')}.${detected.ext}`;
  await storeImage('logos', owner, name, buffer, detected.type);
  return { url: `${media.logos.urlEndpoint}/${owner}/${name}` };
}

export const parsePaperThumbnail = express.raw({
  type: 'application/octet-stream',
  limit: media.thumbnails.maxFileBytes,
});

export async function savePaperThumbnail(buffer, paperId) {
  const detected = Buffer.isBuffer(buffer) && detectImageType(buffer);
  if (!detected) throw ApiError.badRequest('Choose a PNG, JPEG, WebP or GIF thumbnail');

  const owner = String(organisationId());
  // Repeating the same publish upload writes to the same object.
  const digest = createHash('sha256').update(String(paperId)).update(buffer).digest('hex');
  const name = `s3-${digest}.${detected.ext}`;
  await storeImage('thumbnails', owner, name, buffer, detected.type);
  return `${media.thumbnails.urlEndpoint}/${owner}/${name}`;
}

/** Saves an uploaded image and returns the same reference shape as S3. */
export async function saveImage(buffer, { subjectId, fileName, id = randomBytes(12).toString('hex') }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw ApiError.badRequest('Send the image as the request body', { code: 'EMPTY_UPLOAD' });
  }

  const detected = detectImageType(buffer);
  if (!detected) {
    throw ApiError.badRequest('Only JPG, PNG, WebP and GIF images are accepted', {
      code: 'UNSUPPORTED_FILE',
    });
  }

  const folder = organisationId() + '/' + (subjectId ?? 'unsorted');
  const base = slug(fileName) || 'image';
  const name = `s3-${id}-${base}.${detected.ext}`;

  await storeImage('questions', folder, name, buffer, detected.type);

  const filePath = `/${folder}/${name}`;
  return {
    url: `${media.urlEndpoint}${filePath}`,
    fileId: id,
    filePath,
    ...readDimensions(buffer, detected.type),
  };
}

/** Removes a server-created generation upload within the current bank. */
export async function deleteGeneratedImage({ subjectId, id }) {
  await s3.send(
    new DeleteObjectCommand({
      Bucket: media.bucket,
      Key: `exam-media/questions/${organisationId()}/${subjectId}/s3-${id}-generated-diagram.webp`,
    }),
  );
}

/**
 * Public, read-only file serving. Image tags cannot send a bearer token, so
 * these routes serve opaque object names without giving the bucket public access.
 */
export function mediaFiles(prefix) {
  const router = express.Router();

  if (s3) {
    const patterns = {
      logos: /^\/(?:platform|[a-f0-9]{24})\/s3-[a-f0-9]{24}\.(?:jpg|png|gif|webp)$/,
      thumbnails: /^\/[a-f0-9]{24}\/s3-[a-f0-9]{64}\.(?:jpg|png|gif|webp)$/,
      questions:
        /^\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/s3-[a-f0-9]{24}-[a-z0-9-]+\.(?:jpg|png|gif|webp)$/,
    };
    router.get(
      prefix === 'questions' ? '/:organisation/:folder/:fileName' : '/:owner/:fileName',
      async (req, res, next) => {
        if (!patterns[prefix].test(req.path)) return next('route');
        const command = new GetObjectCommand({
          Bucket: media.bucket,
          Key: 'exam-media/' + prefix + req.path,
        });
        // Canvas capture needs the API's CORS headers on the image response itself.
        if (prefix === 'questions') {
          const image = await s3.send(command).catch((error) => {
            if (error.name === 'NoSuchKey') throw ApiError.notFound('Question image not found');
            throw error;
          });
          const extension = path.extname(req.path).slice(1);
          const type = SIGNATURES.find(({ ext }) => ext === extension).type;
          res.set('Cache-Control', 'no-store').type(type);
          await pipeline(image.Body, res);
          return;
        }
        const url = await getSignedUrl(s3, command, { expiresIn: 300 });
        res.set('Cache-Control', 'no-store').redirect(url);
      },
    );
  }
  return router;
}

function slug(fileName = '') {
  return path
    .basename(String(fileName))
    .replace(/\.[^.]*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/** Width/height from the file header, so the UI can reserve space before loading. */
export function readDimensions(buffer, type) {
  try {
    if (type === 'image/png')
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    if (type === 'image/gif')
      return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
    if (type === 'image/jpeg') {
      let offset = 2;
      while (offset < buffer.length) {
        if (buffer[offset] !== 0xff) break;
        const marker = buffer[offset + 1];
        const length = buffer.readUInt16BE(offset + 2);
        // SOF0-SOF15, excluding DHT (C4), JPG (C8) and DAC (CC).
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return {
            height: buffer.readUInt16BE(offset + 5),
            width: buffer.readUInt16BE(offset + 7),
          };
        }
        offset += 2 + length;
      }
    }
  } catch {
    // Dimensions are a nicety; a malformed header just means none.
  }
  return {};
}
