import { withOrganisation } from '#modules/organisations/context.js';
import { transaction } from '#utils/transaction.js';
import { Organisation } from '#modules/organisations/models.js';
import { createUser as registerAccount } from '#modules/users/user.service.js';
import { billingSummary, recordUsage } from '#modules/organisations/billing.js';
import assert from 'node:assert/strict';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import request from 'supertest';
import { before, after, describe, it } from './helpers/tenant.js';
import {
  app,
  root,
  prefix,
  setupTestEnv,
  teardownTestEnv,
  readRefreshCookie,
} from './helpers/test-env.js';
import { createUser, PASSWORDS } from './helpers/factories.js';
import { PlatformAdmin, Plan } from '#modules/organisations/models.js';
import { hashPassword } from '#utils/password.js';
import { User } from '#modules/users/user.model.js';

describe('organisation boundaries', () => {
  before(setupTestEnv);
  after(teardownTestEnv);
  it('uploads and publishes an organisation sign-in logo as an organisation admin', async (test) => {
    const admin = await createUser();
    const student = await createUser({ role: 'student' });
    const school = await Organisation.findOne({ slug: 'test-school' }).lean();
    const logo = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=',
      'base64',
    );
    const put = test.mock.method(S3Client.prototype, 'send', async (command) => {
      assert.ok(command instanceof PutObjectCommand);
      assert.equal(command.input.ContentType, 'image/png');
      assert.deepEqual(command.input.Body, logo);
      assert.match(command.input.Key, new RegExp('^exam-media/logos/' + school._id + '/s3-'));
      return {};
    });

    async function bearer({ email, password }) {
      const { body } = await request(app)
        .post(prefix + '/auth/login')
        .send({ email, password })
        .expect(200);
      return { Authorization: 'Bearer ' + body.data.accessToken };
    }

    const branding = prefix + '/branding';
    const upload = () =>
      request(app)
        .post(branding + '/logo')
        .type('application/octet-stream')
        .send(logo);
    const adminAuth = await bearer(admin);
    await upload().expect(401);
    await upload()
      .set(await bearer(student))
      .expect(403);
    assert.equal(put.mock.callCount(), 0);

    const response = await upload().set(adminAuth).expect(201);
    const { url } = response.body.data;
    assert.equal(put.mock.callCount(), 1);
    assert.equal((await request(app).get(branding).expect(200)).body.data.logoUrl, '');
    await request(app).patch(branding).set(adminAuth).send({ logoUrl: url }).expect(200);
    assert.equal((await request(app).get(branding).expect(200)).body.data.logoUrl, url);
    await request(app).patch(branding).set(adminAuth).send({ logoUrl: '' }).expect(200);
    assert.equal((await request(app).get(branding).expect(200)).body.data.logoUrl, '');
  });

  it('lets an organisation admin customise only their organisation sign-in page', async () => {
    const admin = await createUser();
    const student = await createUser({ role: 'student' });
    const school = await Organisation.findOne({ slug: 'test-school' }).lean();
    await Organisation.create({
      slug: 'another-brand-school',
      name: 'Another School',
      subscription: school.subscription,
    });
    async function bearer({ email, password }) {
      const { body } = await request(app)
        .post(prefix + '/auth/login')
        .send({ email, password })
        .expect(200);
      return { Authorization: 'Bearer ' + body.data.accessToken };
    }
    const adminAuth = await bearer(admin);
    const studentAuth = await bearer(student);
    const branding = prefix + '/branding';
    const otherBranding = root + '/orgs/another-brand-school/branding';
    const loginPage = {
      title: 'Welcome to Test School',
      message: 'Use the email you registered with.',
      panelColor: '#faf0e1',
      accentColor: '#452b8b',
    };

    await request(app).patch(branding).send({ loginPage }).expect(401);
    await request(app).patch(branding).set(studentAuth).send({ loginPage }).expect(403);
    await request(app).patch(otherBranding).set(adminAuth).send({ loginPage }).expect(401);
    await request(app)
      .patch(branding)
      .set(adminAuth)
      .send({ loginPage: { accentColor: 'red' } })
      .expect(422);
    assert.equal((await request(app).get(branding).expect(200)).body.data.loginPage, undefined);

    await request(app).patch(branding).set(adminAuth).send({ loginPage }).expect(200);
    assert.deepEqual((await request(app).get(branding).expect(200)).body.data.loginPage, loginPage);
    assert.equal(
      (await request(app).get(otherBranding).expect(200)).body.data.loginPage,
      undefined,
    );

    await request(app)
      .patch(branding)
      .set(adminAuth)
      .send({ loginPage: { title: '' } })
      .expect(200);
    await request(app).patch(branding).set(adminAuth).send({ tagline: 'A new term' }).expect(200);
    assert.deepEqual((await request(app).get(branding).expect(200)).body.data.loginPage, {
      ...loginPage,
      title: '',
    });
  });

  it('provisions custom limits, externally settled prices and admin-selected expiry dates', async () => {
    const email = 'custom-pricing@example.test';
    await PlatformAdmin.create({ email, passwordHash: await hashPassword(PASSWORDS.valid) });
    const login = await request(app)
      .post(root + '/platform/login')
      .send({ email, password: PASSWORDS.valid })
      .expect(200);
    const auth = { authorization: 'Bearer ' + login.body.data.accessToken };
    const template = await Plan.create({
      name: 'Negotiated',
      tier: 'custom',
      currency: 'INR',
      studentRate: 15,
      examRate: 35,
    });
    const today = new Date().toISOString().slice(0, 10);
    for (const [slug, price, interval] of [
      ['custom-priced', 12345, 'yearly'],
      ['custom-free', 0, 'monthly'],
      ['custom-unpriced', undefined, 'yearly'],
    ]) {
      const customTerms = {
        examLimit: 1,
        studentLimit: 2,
        amountMinor: price,
        priceInterval: interval,
        expiresOn: today,
      };
      await request(app)
        .post(root + '/platform/organisations')
        .set(auth)
        .send({
          slug,
          name: slug,
          themeColor: '#224466',
          tagline: '',
          logoUrl: '',
          planId: template.id,
          owner: { fullName: 'Test Owner', email, password: PASSWORDS.valid },
          customTerms,
        })
        .expect(201);
      const org = await Organisation.findOne({ slug });
      assert.equal(org.subscription.expiresOn, today);
      assert.equal(org.subscription.priceInterval, interval);
      assert.equal(org.subscription.amountMinor, price);
      await withOrganisation(org.id, async () => {
        await transaction(() => recordUsage(2, 1));
        await assert.rejects(
          transaction(() => recordUsage(1, 0)),
          { code: 'STUDENT_LIMIT_REACHED' },
        );
        await assert.rejects(
          transaction(() => recordUsage(0, 1)),
          { code: 'EXAM_LIMIT_REACHED' },
        );
        const bill = await billingSummary();
        assert.equal(bill.amountMinor, null);
        assert.equal(bill.price.externalSettlement, true);
        assert.equal(bill.price.currency, 'INR');
      });
      const workspace = root + '/orgs/' + slug + '/branding';
      await request(app).get(workspace).expect(200);
      await Organisation.updateOne({ _id: org._id }, { 'subscription.expiresOn': '2000-01-01' });
      const expired = await request(app).get(workspace).expect(403);
      assert.equal(expired.body.error.code, 'ORGANISATION_EXPIRED');
      await request(app)
        .patch(root + '/platform/organisations/' + slug)
        .set(auth)
        .send({ planId: template.id, customTerms })
        .expect(200);
      await request(app).get(workspace).expect(200);
    }
    assert.equal((await Plan.findById(template.id)).studentLimit, null);
  });
  it('isolates accounts, sessions, branding, usage and admin access across two schools', async () => {
    const email = 'same@school.test';
    const { user } = await createUser({ email });
    await PlatformAdmin.create({ email, passwordHash: await hashPassword(PASSWORDS.replacement) });
    const platform = root + '/platform';
    const login = await request(app)
      .post(platform + '/login')
      .send({ email, password: PASSWORDS.replacement })
      .expect(200);
    const superAuth = { authorization: 'Bearer ' + login.body.data.accessToken };
    const fields = {
      slug: 'second',
      name: 'Second School',
      themeColor: '#884455',
      tagline: 'Learn together',
      logoUrl: '',
      planId: (await Plan.findOne({ name: 'Test plan' })).id,
      owner: { email, password: PASSWORDS.replacement, fullName: 'Second Owner' },
    };
    await request(app)
      .post(platform + '/organisations')
      .set(superAuth)
      .send({ ...fields, slug: 'login' })
      .expect(422);
    await request(app)
      .post(platform + '/organisations')
      .set(superAuth)
      .send(fields)
      .expect(201);
    const directory = await request(app)
      .get(platform + '/organisations')
      .query({ page: 1, limit: 5, search: 'Second' })
      .set(superAuth)
      .expect(200);
    assert.deepEqual(
      directory.body.data.map(({ slug }) => slug),
      ['second'],
    );
    assert.deepEqual(directory.body.meta, { page: 1, limit: 5, total: 1, totalPages: 1 });
    const legacyDirectory = await request(app)
      .get(platform + '/organisations')
      .query({ after: 'second' })
      .set(superAuth)
      .expect(200);
    assert.equal(legacyDirectory.body.meta.next, null);
    assert.ok(legacyDirectory.body.data.every(({ slug }) => slug > 'second'));
    const other = root + '/orgs/second';
    await request(app)
      .get(other + '/media/upload-auth')
      .expect(401);
    const brand = await request(app)
      .get(other + '/branding')
      .expect(200);
    assert.deepEqual(Object.keys(brand.body.data).sort(), [
      'logoUrl',
      'name',
      'slug',
      'tagline',
      'themeColor',
    ]);
    const a = await request(app)
      .post(prefix + '/auth/login')
      .send({ email, password: PASSWORDS.valid })
      .expect(200);
    const b = await request(app)
      .post(other + '/auth/login')
      .send({ email, password: PASSWORDS.replacement })
      .expect(200);
    const auth = { authorization: 'Bearer ' + b.body.data.accessToken };
    await request(app)
      .get(other + '/users')
      .set('authorization', 'Bearer ' + a.body.data.accessToken)
      .expect(401);
    await request(app)
      .get(other + '/users/' + user.id)
      .set(auth)
      .expect(404);
    await request(app)
      .post(other + '/auth/refresh')
      .send({ refreshToken: readRefreshCookie(a) })
      .expect(401);
    await request(app)
      .post(prefix + '/auth/refresh')
      .send({ refreshToken: readRefreshCookie(a) })
      .expect(200);
    await request(app)
      .get(other + '/users')
      .set(superAuth)
      .expect(401);
    await request(app)
      .get(platform + '/organisations')
      .set(auth)
      .expect(403);
    const student = {
      email: email.toUpperCase(),
      fullName: 'Student Two',
      password: PASSWORDS.valid,
      role: 'student',
      batch: 'Year-1',
    };
    await request(app)
      .post(other + '/users')
      .set(auth)
      .send(student)
      .expect(409);
    student.email = 'student@second.test';
    await request(app)
      .post(other + '/auth/register-student')
      .send(student)
      .expect(404)
      .expect(({ body }) => assert.equal(body.error.code, 'ROUTE_NOT_FOUND'));
    await request(app)
      .post(other + '/users')
      .send(student)
      .expect(401);
    const created = await request(app)
      .post(other + '/users')
      .set(auth)
      .send(student)
      .expect(201);
    const studentId = created.body.data.id;
    const studentLogin = { email: student.email, password: student.password };
    const studentSession = await request(app)
      .post(other + '/auth/login')
      .send(studentLogin)
      .expect(200);
    await request(app)
      .post(prefix + '/auth/login')
      .send(studentLogin)
      .expect(401);
    const studentAuth = { authorization: 'Bearer ' + studentSession.body.data.accessToken };
    await request(app)
      .get(prefix + '/auth/me')
      .set(studentAuth)
      .expect(401);
    await request(app)
      .patch(other + '/users/' + studentId)
      .set(studentAuth)
      .send({ batch: 'Year-2' })
      .expect(403);
    await request(app)
      .patch(prefix + '/users/' + studentId)
      .set('authorization', 'Bearer ' + a.body.data.accessToken)
      .send({ batch: 'Year-2' })
      .expect(404);
    const unassigned = await request(app)
      .patch(other + '/users/' + studentId)
      .set(auth)
      .send({ batch: '  ' })
      .expect(200);
    assert.equal(unassigned.body.data.batch, undefined);
    const moved = await request(app)
      .patch(other + '/users/' + studentId)
      .set(auth)
      .send({ batch: ' Year-2 ' })
      .expect(200);
    assert.equal(moved.body.data.batch, 'Year-2');
    const batchMembers = await request(app)
      .get(other + '/users?role=student&batch=Year-2&sort=batch')
      .set(auth)
      .expect(200);
    assert.deepEqual(
      batchMembers.body.data.map((item) => item.id),
      [studentId],
    );
    await request(app)
      .patch(other + '/users/' + created.body.data.id)
      .set(auth)
      .send({ status: 'disabled' })
      .expect(200);
    const bill = await request(app)
      .get(other + '/billing')
      .set(auth)
      .expect(200);
    assert.equal(bill.body.data.peakSeats, 1);
    assert.equal(bill.body.data.seats, 0);
    assert.equal(bill.body.data.amountMinor, 25);
    const reset = await request(app)
      .post(other + '/auth/forgot-password')
      .send({ email })
      .expect(200);
    assert.ok(new URL(reset.body.data.resetUrl).pathname.startsWith('/second/'));
    const resetBody = { token: reset.body.data.resetToken, newPassword: 'ChangedPass123456' };
    await request(app)
      .post(prefix + '/auth/reset-password')
      .send(resetBody)
      .expect(400);
    await request(app)
      .post(other + '/auth/reset-password')
      .send(resetBody)
      .expect(200);
    await request(app)
      .patch(platform + '/organisations/second/pricing')
      .set(superAuth)
      .send({ currency: 'USD', studentRate: 30, examRate: 110 })
      .expect(404);
    const current = await request(app)
      .get(platform + '/organisations/second/billing')
      .set(superAuth)
      .expect(200);
    assert.equal(current.body.data.price.currency, 'INR');
    await request(app)
      .patch(other + '/branding')
      .set(auth)
      .send({ tagline: 'A new term' })
      .expect(200);
    assert.equal((await request(app).get(other + '/branding')).body.data.tagline, 'A new term');
    const own = await User.findOne({ email: student.email });
    assert.equal(own, null);
  });
  it('preserves unique accounts and the seat peak through concurrent registrations', async () => {
    const base = {
      fullName: 'Concurrent student',
      role: 'student',
      batch: 'A',
      password: PASSWORDS.valid,
    };
    const before = await billingSummary();
    const outcomes = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        registerAccount({ ...base, email: 'concurrent' + (i % 8) + '@school.test' }),
      ),
    );
    assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 8);
    const after = await billingSummary();
    assert.equal(after.seats, before.seats + 8);
    assert.equal(after.peakSeats, Math.max(before.peakSeats, after.seats));
  });
  it('allows only Super Admins to create organisations and enforces plan limits and access controls', async () => {
    await Plan.updateOne({ name: 'Test plan' }, { $set: { available: false } });
    const platform = root + '/platform';
    const email = 'plans@school.test';
    await PlatformAdmin.create({ email, passwordHash: await hashPassword(PASSWORDS.valid) });
    const auth = {
      authorization:
        'Bearer ' +
        (
          await request(app)
            .post(platform + '/login')
            .send({ email, password: PASSWORDS.valid })
            .expect(200)
        ).body.data.accessToken,
    };
    const terms = {
      name: 'Basic',
      tier: 'basic',
      studentLimit: 1,
      examLimit: 1,
      currency: 'INR',
      studentRate: 200,
      examRate: 300,
    };
    const basic = (
      await request(app)
        .post(platform + '/plans')
        .set(auth)
        .send(terms)
        .expect(201)
    ).body.data;
    const custom = (
      await request(app)
        .post(platform + '/plans')
        .set(auth)
        .send({ ...terms, tier: 'custom', name: 'Custom', studentLimit: null, examLimit: null })
        .expect(201)
    ).body.data;
    const catalogue = await request(app)
      .get(root + '/saas/plans')
      .expect(200);
    assert.deepEqual(
      catalogue.body.data.map((plan) => plan.name),
      ['Basic'],
    );
    const signup = {
      slug: 'plan-school',
      name: 'Plan School',
      tagline: '',
      logoUrl: '',
      themeColor: '#224466',
      planId: basic._id,
      owner: { email, password: PASSWORDS.valid, fullName: 'School Admin' },
    };
    await request(app)
      .post(root + '/saas/register')
      .send(signup)
      .expect(404);
    await request(app)
      .post(platform + '/organisations')
      .send(signup)
      .expect(401);
    assert.equal(await Organisation.exists({ slug: signup.slug }), null);
    const signupResponse = await request(app)
      .post(platform + '/organisations')
      .set(auth)
      .send(signup)
      .expect(201);
    assert.equal(signupResponse.body.data.loginPath, '/plan-school/login');

    const path = root + '/orgs/plan-school';
    const session = await request(app)
      .post(path + '/auth/login')
      .send({ email, password: PASSWORDS.valid })
      .expect(200);
    const owner = { authorization: 'Bearer ' + session.body.data.accessToken };
    const unauthorized = { ...signup, slug: 'owner-created-school' };
    await request(app)
      .post(platform + '/organisations')
      .set(owner)
      .send(unauthorized)
      .expect(403);
    assert.equal(await Organisation.exists({ slug: unauthorized.slug }), null);
    const student = {
      email: 'student@plan.test',
      role: 'student',
      fullName: 'Test Student',
      batch: 'Year 1',
      password: PASSWORDS.valid,
    };
    await request(app)
      .post(path + '/users')
      .set(owner)
      .send(student)
      .expect(201);
    const over = await request(app)
      .post(path + '/users')
      .set(owner)
      .send({ ...student, email: 'extra@plan.test' })
      .expect(409);
    assert.equal(over.body.error.code, 'STUDENT_LIMIT_REACHED');
    const org = await Organisation.findOne({ slug: 'plan-school' });
    await withOrganisation(org.id, async () => {
      await transaction(() => recordUsage(0, 1));
      await assert.rejects(
        transaction(() => recordUsage(0, 1)),
        { code: 'EXAM_LIMIT_REACHED' },
      );
    });
    const metrics = await request(app)
      .get(platform + '/analytics')
      .set(auth)
      .expect(200);
    assert.ok(metrics.body.data.students >= 1);
    assert.ok(metrics.body.data.exams >= 1);

    await request(app)
      .patch(platform + '/organisations/plan-school')
      .set(auth)
      .send({ enabled: false, name: 'Updated School' })
      .expect(200);
    await request(app)
      .get(path + '/users')
      .set(owner)
      .expect(403);
    await request(app)
      .post(path + '/auth/login')
      .send({ email, password: PASSWORDS.valid })
      .expect(403);
    await request(app)
      .get(platform + '/organisations/plan-school/billing')
      .set(auth)
      .expect(200);
    await request(app)
      .patch(platform + '/organisations/plan-school')
      .set(auth)
      .send({
        enabled: true,
        planId: custom._id,
        customTerms: {
          studentLimit: 2,
          examLimit: 3,
          priceInterval: 'monthly',
          expiresOn: new Date().toISOString().slice(0, 10),
        },
      })
      .expect(200);
    const branding = await request(app)
      .get(path + '/branding')
      .expect(200);
    assert.equal(branding.body.data.name, 'Updated School');
    await request(app)
      .post(path + '/users')
      .set(owner)
      .send({ ...student, email: 'extra@plan.test' })
      .expect(201);
  });
});
