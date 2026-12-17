import assert from 'node:assert/strict';
import { test } from 'node:test';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  withPlatformScope,
  PLATFORM_LEARNER_SCOPE,
} from '#modules/organisations/platform-scope.js';
import express from 'express';
import request from 'supertest';

import { ExamCategory, MockTestBundle } from '#modules/individuals/bundle.models.js';
import { bundleAdmin } from '#modules/individuals/bundle.routes.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';

test('bundle admin returns each collection under its own editor field', async (t) => {
  const categories = [{ _id: 'category', name: 'Banking' }];
  const mocks = [{ _id: 'mock', title: 'Reasoning' }];
  const bundles = [{ _id: 'bundle', tests: [{ mockId: 'mock', trial: true }] }];
  for (const [model, rows] of [
    [ExamCategory, categories],
    [MockExam, mocks],
    [MockTestBundle, bundles],
  ]) {
    t.mock.method(model, 'find', () => {
      const query = { select: () => query, sort: () => query, lean: async () => rows };
      return query;
    });
  }
  const app = express().use('/bundles', bundleAdmin);
  const { body } = await request(app).get('/bundles').expect(200);
  assert.deepEqual(body.data, { bundles, mocks, categories });
});

test('bundle thumbnail is validated, uploaded and persisted on create and edit', async (t) => {
  const app = express()
    .use(express.json())
    .use((req, res, next) => withPlatformScope(next))
    .use('/bundles', bundleAdmin);
  app.use((err, req, res, _next) =>
    res.status(err.statusCode ?? 500).json({ message: err.message }),
  );
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=',
    'base64',
  );
  const uploads = [];
  t.mock.method(S3Client.prototype, 'send', async (command) => {
    assert.ok(command instanceof PutObjectCommand);
    uploads.push(command.input);
    return {};
  });
  t.mock.method(MockExam, 'countDocuments', async () => 0);
  t.mock.method(MockTestBundle, 'create', async (row) => row);
  t.mock.method(MockTestBundle, 'exists', async () => true);
  t.mock.method(MockTestBundle, 'findByIdAndUpdate', async (id, update) => update.$set);
  const payload = { name: 'Series', tests: [], status: 'draft' };
  const send = (req, file, fields = payload) =>
    req.field('bundle', JSON.stringify(fields)).attach('thumbnail', file, 'image.png');
  await send(request(app).post('/bundles'), Buffer.from('invalid image')).expect(400);
  await send(request(app).post('/bundles'), Buffer.alloc(5 * 1024 * 1024 + 1)).expect(400);
  await send(request(app).post('/bundles'), png, { ...payload, status: 'published' }).expect(400);
  assert.equal(uploads.length, 0);
  const {
    body: { data },
  } = await send(request(app).post('/bundles'), png).expect(201);
  assert.equal(uploads[0].ContentType, 'image/png');
  assert.deepEqual(uploads[0].Body, png);
  assert.ok(uploads[0].Key.startsWith('exam-media/thumbnails/' + PLATFORM_LEARNER_SCOPE + '/'));
  assert.ok(data.thumbnailUrl.endsWith(uploads[0].Key.slice('exam-media'.length)));
  const path = '/bundles/' + data._id;
  const edit = await send(request(app).patch(path), png).expect(200);
  assert.equal(edit.body.data.thumbnailUrl, data.thumbnailUrl);
  const unchanged = await request(app)
    .patch(path)
    .send({ ...payload, thumbnailUrl: data.thumbnailUrl })
    .expect(200);
  assert.equal(unchanged.body.data.thumbnailUrl, data.thumbnailUrl);
  const removed = await request(app)
    .patch(path)
    .send({ ...payload, thumbnailUrl: '' })
    .expect(200);
  assert.equal(removed.body.data.thumbnailUrl, '');
  assert.equal(uploads.length, 2);
});
