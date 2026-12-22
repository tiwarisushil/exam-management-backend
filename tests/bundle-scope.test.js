import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { ROLES, EXAM_STATUS } from '#config/constants.js';
import { User } from '#modules/users/user.model.js';
import { ExamAttempt } from '#modules/attempts/exam-attempt.model.js';
import { Result } from '#modules/reports/result.model.js';
import {
  BundlePurchase,
  ExamCategory,
  MockTestBundle,
} from '#modules/individuals/bundle.models.js';
import { bundleLearner } from '#modules/individuals/bundle.routes.js';
import { MockExam } from '#modules/mock-exams/mock-exam.model.js';
import { assertMockAccess } from '#modules/mock-exams/mock-exam-access.js';

test('shared mocks keep trials, purchases and progress in the selected bundle', async (t) => {
  const previous = process.env.FREE_INDIVIDUAL_BUNDLES;
  t.after(() => {
    if (previous === undefined) delete process.env.FREE_INDIVIDUAL_BUNDLES;
    else process.env.FREE_INDIVIDUAL_BUNDLES = previous;
  });
  process.env.FREE_INDIVIDUAL_BUNDLES = 'true';
  const learner = { _id: 'learner', role: ROLES.INDIVIDUAL };
  const mock = { _id: 'shared', status: EXAM_STATUS.PUBLISHED };
  const bundles = ['a', 'b'].map((_id) => ({
    _id,
    status: 'published',
    protectedIds: ['shared'],
    tests: [{ mockId: 'shared', trial: _id === 'b' }],
  }));
  const sales = [];
  const attempts = [];
  for (const [model, rows] of [
    [MockExam, [mock]],
    [ExamCategory, []],
    [MockTestBundle, bundles],
    [BundlePurchase, sales],
    [ExamAttempt, attempts],
    [User, learner],
  ]) {
    t.mock.method(model, model === User ? 'findOne' : 'find', (filter) => {
      const query = {
        select: () => query,
        sort: () => query,
        lean: async () => (filter.trialBundleId ? rows.filter((a) => a.trialBundleId) : rows),
      };
      return query;
    });
  }
  t.mock.method(Result, 'distinct', async () => ['result']);
  const app = express()
    .use((req, res, next) => {
      req.user = { id: learner._id };
      next();
    })
    .use(bundleLearner)
    .use((error, req, res, next) => {
      if (!error.statusCode) return next(error);
      res.status(error.statusCode).send(error.message);
    });
  const tests = async () =>
    (await request(app).get('/').expect(200)).body.data.map((b) => b.tests[0]);
  const access = async () => (await tests()).map((t) => t.access);
  assert.deepEqual(await access(), ['available', 'available']);
  assert.deepEqual(await assertMockAccess(mock, learner, 'a'), { bundleId: 'a' });
  assert.deepEqual(await assertMockAccess(mock, learner, 'b'), { bundleId: 'b' });
  await assert.rejects(assertMockAccess(mock, learner, 'other'));
  await request(app).post('/507f1f77bcf86cd799439011/checkout').expect(409, /Bundles are free/);
  const free = (await request(app).get('/owned').expect(200)).body.data;
  assert.equal(free.length, 2);
  assert.ok(free.every((b) => b.amountMinor === 0 && !b.purchase));
  process.env.FREE_INDIVIDUAL_BUNDLES = 'false';
  assert.deepEqual(await access(), ['bundle_required', 'trial']);
  assert.deepEqual(await assertMockAccess(mock, learner, 'b'), { trialBundleId: 'b' });
  await assert.rejects(assertMockAccess(mock, learner, 'a'), /Purchase a bundle/);
  const buy = (bundleId) =>
    sales.push({ bundleId, status: 'paid', testIds: ['shared'], paidAt: new Date(1) });
  buy('a');
  attempts.push({ _id: 'result', bundleId: 'a', mockExamId: 'shared', status: 'graded', score: 8 });
  assert.deepEqual(await access(), ['available', 'trial']);
  assert.deepEqual(await assertMockAccess(mock, learner, 'b'), { trialBundleId: 'b' });
  assert.equal((await tests())[1].completed, false);
  const trial = { trialBundleId: 'b', mockExamId: 'shared', status: 'in_progress' };
  attempts.unshift(trial);
  assert.deepEqual(await access(), ['available', 'resume']);
  trial.status = 'graded';
  assert.deepEqual(await access(), ['available', 'bundle_required']);
  assert.equal((await tests())[1].completed, true);
  await assert.rejects(assertMockAccess(mock, learner, 'b'), /Purchase a bundle/);
  assert.deepEqual(await assertMockAccess(mock, learner, 'a'), { bundleId: 'a' });
  buy('b');
  assert.deepEqual(await access(), ['available', 'available']);
  assert.deepEqual(
    (await tests()).map((t) => [t.completed, t.score]),
    [
      [true, 8],
      [true, undefined],
    ],
  );
  attempts.unshift({ bundleId: 'b', mockExamId: 'shared', status: 'in_progress' });
  assert.deepEqual(await access(), ['available', 'resume']);
});
