import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import request from 'supertest';

import { app, root as prefix } from './helpers/test-env.js';

/** Pure HTTP-layer checks: no database or Redis connection needed. */
describe('app basics', () => {
  it('reports liveness', async () => {
    const response = await request(app).get(`${prefix}/health/live`).expect(200);

    assert.equal(response.body.success, true);
    assert.equal(response.body.data.status, 'ok');
  });

  it('returns the shared error envelope for unknown routes', async () => {
    const response = await request(app).get(`${prefix}/does-not-exist`).expect(404);

    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'ROUTE_NOT_FOUND');
    assert.ok(response.body.requestId);
  });

  it('validates the login payload before touching any dependency', async () => {
    const response = await request(app)
      .post(`${prefix}/platform/login`)
      .send({ email: 'not-an-email' })
      .expect(422);

    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.ok(response.body.error.details.some((detail) => detail.field === 'body.email'));
  });

  it('rejects malformed JSON bodies', async () => {
    const response = await request(app)
      .post(`${prefix}/platform/login`)
      .set('content-type', 'application/json')
      .send('{"email":')
      .expect(400);

    assert.equal(response.body.error.code, 'INVALID_JSON');
  });
});
