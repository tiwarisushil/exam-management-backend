import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import { config } from '#config/index.js';

const key = createHash('sha256').update(config.auth.accessSecret).digest();

export function newDirectLinkToken() {
  const token = randomBytes(32).toString('base64url');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return {
    token,
    hash: createHash('sha256').update(token).digest('hex'),
    ciphertext: [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.'),
  };
}

export function decryptDirectLinkToken(value) {
  const [encodedIv, encodedTag, encodedCiphertext] = value.split('.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(encodedIv, 'base64url'));
  decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function directLinkHash(token) {
  return createHash('sha256').update(token).digest('hex');
}
