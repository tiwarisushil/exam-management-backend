import { randomBytes } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';

import { ROLES } from '#config/constants.js';
import { config } from '#config/index.js';
import { getRedis } from '#loaders/redis.js';
import { requestMeta, setRefreshCookie } from '#modules/auth/auth.controller.js';
import { startSession } from '#modules/auth/auth.service.js';
import { User, USER_STATUS } from '#modules/users/user.model.js';
import { emailSchema } from '#utils/validators.js';
import { createLogger } from '#utils/logger.js';

const log = createLogger('individual-google');
const ttlSeconds = 600;
const stateCookie = 'ems_individual_google';
const defaultDestination = '/individual/exam';
const stateKey = (state) => 'individual:auth:google:' + state;
const randomToken = () => randomBytes(32).toString('hex');
const tokenPattern = /^[a-f0-9]{64}$/;
const cookieOptions = {
  httpOnly: true,
  secure: config.isProduction,
  sameSite: 'lax',
  path: config.server.apiPrefix + '/individual/auth/google/callback',
};

function googleClient() {
  const { clientId, clientSecret, redirectUri } = config.auth.google;
  if (!clientId || !clientSecret || !redirectUri) return null;
  if (clientId.startsWith('dummy-') || clientSecret.startsWith('dummy-')) return null;
  return new OAuth2Client(clientId, clientSecret, redirectUri);
}

function individualGoogleDestination(from) {
  if (typeof from !== 'string' || !from.startsWith('/') || from.length > 2048) {
    return defaultDestination;
  }
  const url = new URL('/individual' + from, 'https://individual.invalid');
  if (url.pathname !== defaultDestination && !url.pathname.startsWith(defaultDestination + '/')) {
    return defaultDestination;
  }
  return url.pathname + url.search + url.hash;
}

function redirectToLogin(res, error, destination = defaultDestination) {
  const url = new URL('/login', config.auth.frontendUrl);
  url.searchParams.set('google', error);
  if (destination !== defaultDestination) {
    url.searchParams.set('from', destination.slice('/individual'.length));
  }
  return res.redirect(303, url.href);
}

export async function startGoogleLogin(req, res) {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const destination = individualGoogleDestination(req.query.from);
  const client = googleClient();
  if (!client) return redirectToLogin(res, 'unavailable', destination);

  const state = randomToken();
  const nonce = randomToken();
  const browser = randomToken();
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  await getRedis().set(
    stateKey(state),
    JSON.stringify({ browser, nonce, destination, codeVerifier }),
    'EX',
    ttlSeconds,
  );
  res.cookie(stateCookie, browser, { ...cookieOptions, maxAge: ttlSeconds * 1000 });
  return res.redirect(
    client.generateAuthUrl({
      scope: ['openid', 'email', 'profile'],
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }),
  );
}

export async function finishGoogleLogin(req, res) {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const client = googleClient();
  if (!client) return redirectToLogin(res, 'unavailable');
  const { state, code, error } = req.query;
  const browser = req.cookies?.[stateCookie];
  if (typeof state !== 'string' || !tokenPattern.test(state) || !browser) {
    return redirectToLogin(res, 'failed');
  }

  const attempt = await consumeState(state, browser);
  if (!attempt) return redirectToLogin(res, 'failed');
  res.clearCookie(stateCookie, cookieOptions);
  if (error === 'access_denied') return redirectToLogin(res, 'cancelled', attempt.destination);
  if (error || typeof code !== 'string' || !code || code.length > 2048) {
    return redirectToLogin(res, 'failed', attempt.destination);
  }

  try {
    const { tokens } = await client.getToken({ code, codeVerifier: attempt.codeVerifier });
    if (!tokens.id_token) return redirectToLogin(res, 'failed', attempt.destination);
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.auth.google.clientId,
    });
    const claims = ticket.getPayload();
    const email = emailSchema.safeParse(claims?.email);
    if (
      claims?.nonce !== attempt.nonce ||
      claims?.email_verified !== true ||
      !claims.sub ||
      !email.success ||
      !email.data.endsWith('@gmail.com')
    ) {
      return redirectToLogin(res, 'failed', attempt.destination);
    }
    const user = await findGoogleIndividual({
      subject: claims.sub,
      email: email.data,
      fullName: claims.name,
    });
    if (!user) return redirectToLogin(res, 'account', attempt.destination);

    const { refreshToken } = await startSession(user, requestMeta(req));
    setRefreshCookie(req, res, refreshToken);
    return res.redirect(303, new URL(attempt.destination, config.auth.frontendUrl).href);
  } catch {
    log.warn('Google sign-in could not be completed');
    return redirectToLogin(res, 'failed', attempt.destination);
  }
}

async function consumeState(state, browser) {
  const value = await getRedis().eval(
    `local value = redis.call('GET', KEYS[1])
     if not value or cjson.decode(value).browser ~= ARGV[1] then return nil end
     redis.call('DEL', KEYS[1])
     return value`,
    1,
    stateKey(state),
    browser,
  );
  return value ? JSON.parse(value) : null;
}

async function findGoogleIndividual({ subject, email, fullName }) {
  const accounts = { role: ROLES.INDIVIDUAL, status: USER_STATUS.ACTIVE };
  const linked = await User.findOne({ googleSubject: subject }).setOptions({
    includeDeleted: true,
  });
  if (linked)
    return linked.role === accounts.role && linked.isActive && !linked.deletedAt ? linked : null;

  try {
    const matched = await User.findOneAndUpdate(
      { ...accounts, email, googleSubject: { $exists: false } },
      { $set: { googleSubject: subject } },
      { new: true },
    );
    if (matched) return matched;
    return await User.create({
      ...accounts,
      email,
      fullName: fullName?.trim().slice(0, 120) || email.split('@')[0],
      googleSubject: subject,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return User.findOne({ ...accounts, googleSubject: subject });
  }
}
