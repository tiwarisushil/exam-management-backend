import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { OAuth2Client } from 'google-auth-library';
import request from 'supertest';

process.env.INDIVIDUAL_DEV_FIXED_OTP = 'true';
process.env.GOOGLE_CLIENT_ID = 'test-oauth.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-oauth-secret';
process.env.GOOGLE_REDIRECT_URI = 'http://localhost:4001/api/v1/individual/auth/google/callback';

const { app, root, setupTestEnv, teardownTestEnv, readRefreshCookie } =
  await import('./helpers/test-env.js');
const { getRedis } = await import('#loaders/redis.js');
const { config } = await import('#config/index.js');
const { withPlatformScope } = await import('#modules/organisations/platform-scope.js');
const { User } = await import('#modules/users/user.model.js');
const { SchoolClass } = await import('#modules/classes/class.model.js');
const auth = root + '/individual/auth';
const existingEmail = 'email-login@exam.test';
const seed = (email, fields = {}) =>
  withPlatformScope(() =>
    User.create({ email, fullName: 'Learner', role: 'individual', ...fields }),
  );
const requestOtp = (email) =>
  request(app)
    .post(auth + '/otp/request')
    .send({ email });
const verify = (challengeId, code = '654321') =>
  request(app)
    .post(auth + '/login')
    .send({ challengeId, code });

before(setupTestEnv);
after(teardownTestEnv);

it('returns generic OTP challenges and enforces the resend cooldown and guess limit', async () => {
  await seed(existingEmail);
  const known = await requestOtp(existingEmail).expect(202);
  const unknown = await requestOtp('nobody@exam.test').expect(202);
  for (const response of [known, unknown]) {
    assert.deepEqual(response.body.data, {
      challengeId: response.body.data.challengeId,
      expiresInSeconds: 600,
      resendAfterSeconds: 60,
    });
    assert.match(response.body.data.challengeId, /^[a-f0-9]{64}$/);
    assert.equal(readRefreshCookie(response), undefined);
  }
  await requestOtp(existingEmail.toUpperCase()).expect(429);
  await verify(unknown.body.data.challengeId).expect(401);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await verify(known.body.data.challengeId, '000000').expect(401);
  }
  await verify(known.body.data.challengeId).expect(401);
});

it('rejects expired codes and restores the session from one concurrent verification', async () => {
  const email = 'race@exam.test';
  await seed(email);
  const expired = (await requestOtp(email).expect(202)).body.data.challengeId;
  const redis = getRedis();
  const key = 'individual:auth:otp:' + expired;
  await redis.pexpire(key, 0);
  await verify(expired).expect(401);
  await redis.del('individual:auth:otp-resend:' + email);

  const id = (await requestOtp(email).expect(202)).body.data.challengeId;
  const responses = await Promise.all([verify(id), verify(id)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 401]);
  const cookie = readRefreshCookie(responses.find((response) => response.status === 200));
  assert.ok(cookie);
  const restored = await request(app)
    .post(auth + '/refresh')
    .set('Cookie', 'ems_refresh=' + cookie)
    .send({})
    .expect(200);
  assert.equal(restored.body.data.user.email, email);
  await verify(id).expect(401);
});

it('creates an Individual and preserves academic fields only after registration verification', async () => {
  const course = await withPlatformScope(() =>
    SchoolClass.create({ name: 'OTP Course', code: 'OTP' }),
  );
  const email = 'signup@exam.test';
  const signup = () =>
    request(app)
      .post(auth + '/register')
      .send({ fullName: 'New Learner', email, academicProfile: { classId: course.id } });
  const challenge = await signup().expect(202);
  assert.equal(readRefreshCookie(challenge), undefined);
  assert.equal(await withPlatformScope(() => User.findOne({ email }).exec()), null);
  await verify(challenge.body.data.challengeId, '000000').expect(401);
  const session = await verify(challenge.body.data.challengeId).expect(200);
  assert.equal(session.body.data.user.academicProfile.classId, course.id);
  assert.ok(readRefreshCookie(session));
  await getRedis().del('individual:auth:otp-resend:' + email);
  const duplicate = await signup().expect(202);
  await verify(duplicate.body.data.challengeId).expect(409);
});

async function startGoogle(from) {
  const response = await request(app)
    .get(auth + '/google/start')
    .query({ from })
    .expect(302);
  const url = new URL(response.headers.location);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  return {
    state: url.searchParams.get('state'),
    nonce: url.searchParams.get('nonce'),
    browser: response.headers['set-cookie'][0].split(';')[0],
  };
}

function googleCallback(flow, query = { code: 'authorization-code' }) {
  return request(app)
    .get(auth + '/google/callback')
    .query({ state: flow.state, ...query })
    .set('Cookie', flow.browser)
    .expect(303);
}

it('handles Google cancellation, invalid browser state, and invalid nonce', async (t) => {
  const cancelled = await startGoogle('/exam/catalog');
  const wrongBrowser = await googleCallback({
    ...cancelled,
    browser: 'ems_individual_google=wrong',
  });
  assert.equal(new URL(wrongBrowser.headers.location).searchParams.get('google'), 'failed');
  const rejected = await googleCallback(cancelled, { error: 'access_denied' });
  assert.equal(new URL(rejected.headers.location).searchParams.get('google'), 'cancelled');
  assert.equal(new URL(rejected.headers.location).searchParams.get('from'), '/exam/catalog');
  const replayed = await googleCallback(cancelled);
  assert.equal(new URL(replayed.headers.location).searchParams.get('google'), 'failed');

  t.mock.method(OAuth2Client.prototype, 'getToken', async () => ({
    tokens: { id_token: 'token' },
  }));
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
    getPayload: () => ({
      nonce: 'wrong',
      email: 'nonce@gmail.com',
      email_verified: true,
      sub: 'nonce',
    }),
  }));
  const invalid = await googleCallback(await startGoogle('/exam'));
  assert.equal(new URL(invalid.headers.location).searchParams.get('google'), 'failed');
  assert.equal(readRefreshCookie(invalid), undefined);
});

it('creates and links Google accounts, restores sessions, and respects account restrictions', async (t) => {
  let claims;
  t.mock.method(OAuth2Client.prototype, 'getToken', async ({ codeVerifier }) => {
    assert.ok(codeVerifier);
    return { tokens: { id_token: 'token' } };
  });
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async ({ audience }) => {
    assert.equal(audience, process.env.GOOGLE_CLIENT_ID);
    return { getPayload: () => claims };
  });
  async function signIn(email, sub, from, emailVerified = true) {
    const flow = await startGoogle(from);
    claims = {
      nonce: flow.nonce,
      email,
      email_verified: emailVerified,
      sub,
      name: 'Google Learner',
    };
    return googleCallback(flow);
  }
  async function restored(response) {
    const cookie = readRefreshCookie(response);
    assert.ok(cookie);
    const restoredSession = await request(app)
      .post(auth + '/refresh')
      .set('Cookie', 'ems_refresh=' + cookie)
      .send({})
      .expect(200);
    return restoredSession.body.data.user;
  }
  const first = await signIn('new@gmail.com', 'new-sub', '/exam/catalog?level=1#catalog');
  assert.equal(
    first.headers.location,
    new URL('/individual/exam/catalog?level=1#catalog', config.auth.frontendUrl).href,
  );
  const firstUser = await restored(first);
  assert.equal(firstUser.email, 'new@gmail.com');
  assert.equal(firstUser.googleSubject, undefined);
  const repeat = await signIn('renamed@gmail.com', 'new-sub', '/exam/../../outside');
  assert.equal(new URL(repeat.headers.location).pathname, '/individual/exam');
  assert.equal((await restored(repeat)).id, firstUser.id);

  const existing = await seed('existing@gmail.com');
  assert.equal(
    (await restored(await signIn(existing.email, 'existing-sub', '/exam'))).id,
    existing.id,
  );
  await seed('disabled@gmail.com', { status: 'disabled' });
  await seed('deleted@gmail.com', { deletedAt: new Date() });
  for (const [email, sub] of [
    [existing.email, 'other-sub'],
    ['disabled@gmail.com', 'disabled-sub'],
    ['deleted@gmail.com', 'deleted-sub'],
  ]) {
    const denied = await signIn(email, sub, '/exam');
    assert.equal(new URL(denied.headers.location).searchParams.get('google'), 'account');
    assert.equal(readRefreshCookie(denied), undefined);
  }
  const nonGmail = await signIn('other@exam.test', 'other-domain', '/exam');
  assert.equal(new URL(nonGmail.headers.location).searchParams.get('google'), 'failed');
  const unverified = await signIn('unverified@gmail.com', 'unverified', '/exam', false);
  assert.equal(new URL(unverified.headers.location).searchParams.get('google'), 'failed');
});
