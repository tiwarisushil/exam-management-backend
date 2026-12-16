import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import request from 'supertest';

import { createApp } from '../src/app.js';
import { config } from '#config/index.js';

test('serves a question image with CORS headers for PDF capture', async (t) => {
  const name = 's3-0123456789abcdef01234567-diagram.png';
  const objectPath = `school/unsorted/${name}`;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=',
    'base64',
  );
  t.mock.method(S3Client.prototype, 'send', async (command) => {
    assert.ok(command instanceof GetObjectCommand);
    assert.equal(command.input.Key, `exam-media/questions/${objectPath}`);
    return { Body: Readable.from([png]) };
  });

  const origin = config.cors.origins[0];
  const response = await request(createApp())
    .get(`${config.media.localPublicPath}/${objectPath}`)
    .set('Origin', origin)
    .expect(200)
    .expect('Content-Type', 'image/png')
    .expect('Access-Control-Allow-Origin', origin);
  assert.deepEqual(response.body, png);
});
