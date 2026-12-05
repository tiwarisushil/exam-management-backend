import { organisationId } from '#modules/organisations/context.js';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import express from 'express';

import { config } from '#config/index.js';
import { ApiError } from '#utils/api-error.js';

const { media } = config;

/**
 * Development storage: images on this server's disk under backend/uploads.
 * Single-server only (planning-and-docs/08 rules out local disk with several
 * API replicas), so config refuses this driver in production.
 */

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

export async function saveLocalLogo(buffer, owner) {
  const detected = Buffer.isBuffer(buffer) && detectImageType(buffer);
  if (!detected) throw ApiError.badRequest('Choose a PNG, JPEG, WebP or GIF logo');

  const name = `${randomBytes(12).toString('hex')}.${detected.ext}`;
  const directory = path.join(media.logos.directory, owner);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, name), buffer, { flag: 'wx' });
  return { url: `${media.logos.urlEndpoint}/${owner}/${name}` };
}

/** Saves an uploaded image and returns the same reference shape as ImageKit. */
export async function saveLocalImage(buffer, { subjectId, fileName }) {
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
  const id = randomBytes(12).toString('hex');
  const base = slug(fileName) || 'image';
  const name = `${id}-${base}.${detected.ext}`;

  const directory = path.join(media.localDir, folder);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, name), buffer, { flag: 'wx' });

  const filePath = `/${folder}/${name}`;
  return {
    url: `${media.urlEndpoint}${filePath}`,
    fileId: id,
    filePath,
    ...readDimensions(buffer, detected.type),
  };
}

/**
 * Public, read-only file serving. Image tags cannot send a bearer token, so
 * like ImageKit URLs these are unauthenticated; names carry 96 random bits.
 * Headers stop a file from ever being interpreted as anything but an image.
 */
export function localFilesRouter(directory = media.localDir) {
  const router = express.Router();

  router.use(
    express.static(directory, {
      index: false,
      dotfiles: 'deny',
      fallthrough: false,
      immutable: true,
      maxAge: '30d',
      setHeaders(res, filePath) {
        const ext = path.extname(filePath).slice(1).toLowerCase();
        const signature = SIGNATURES.find((entry) => entry.ext === ext);
        if (signature) res.setHeader('Content-Type', signature.type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      },
    }),
  );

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
function readDimensions(buffer, type) {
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
