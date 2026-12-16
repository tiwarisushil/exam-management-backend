import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { ROLES } from '#config/constants.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { individualRouter } from '#modules/individuals/individual.routes.js';
import { User } from '#modules/users/user.model.js';

test('individual analytics returns the signed-in learner’s empty report', async (t) => {
  const id = '507f1f77bcf86cd799439011';
  const role = ROLES.INDIVIDUAL;
  const app = express();
  app.use(
    '/individual',
    (req, _res, next) => {
      req.user = { id, role };
      next();
    },
    individualRouter,
  );
  t.mock.method(User, 'findById', (key) => {
    assert.equal(key, id);
    return { select: () => ({ lean: async () => ({ _id: id, role }) }) };
  });
  t.mock.method(ExamAttempt, 'find', (filter) => {
    assert.equal(filter.studentId, id);
    return { select: () => ({ sort: () => ({ lean: async () => [] }) }) };
  });
  const { body } = await request(app).get('/individual/insights/me?kind=all&days=90').expect(200);
  assert.equal(body.data.self, true);
  assert.equal(body.data.summary.attempts, 0);
  await request(app).get('/individual/insights/students').expect(404);
});
