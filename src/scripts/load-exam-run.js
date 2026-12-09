import { Agent, request } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient, ObjectId } from 'mongodb';

const [fixturePath, resultPath, mode = 'full'] = process.argv.slice(2);
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const { slug, count, examId, organisationId } = fixture;
const full = mode === 'full';
const password = process.env.LOAD_STUDENT_PASSWORD;
const mongoUrl = 'mongodb://127.0.0.1:27137/ems_load_test?replicaSet=emsload';
if (
  process.env.MONGO_URI !== mongoUrl ||
  process.env.REDIS_URL !== 'redis://127.0.0.1:16579' ||
  process.env.REDIS_KEY_PREFIX !== 'ems:local-load:' ||
  !/^load-[a-z0-9-]{1,32}$/.test(slug) ||
  !Number.isInteger(count) ||
  count < 1 ||
  count > 10000 ||
  !password ||
  !resultPath ||
  !['full', 'smoke'].includes(mode)
)
  throw new Error('Refusing to run outside the dedicated loopback load environment');

const prefix = `/api/v1/orgs/${slug}`;
const agent = new Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 64 });
const clients = Array.from({ length: count }, (_, index) => ({ index }));
const metrics = new Map();
const phases = {};
const delayMonitor = monitorEventLoopDelay({ resolution: 20 });
delayMonitor.enable();
const loginRate = full ? 40 : 12;
const startSeconds = full ? 60 : 2;
const submitSeconds = full ? 90 : 2;
const saveRounds = full ? 18 : 2;
const saveInterval = full ? 5000 : 1000;
const mongo = new MongoClient(mongoUrl);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * p) - 1]);
}

function summary() {
  return Object.fromEntries(
    [...metrics].map(([name, row]) => [
      name,
      {
        sent: row.sent,
        ok: row.times.length,
        failures: row.failures,
        p50Ms: percentile(row.times, 0.5),
        p95Ms: percentile(row.times, 0.95),
        p99Ms: percentile(row.times, 0.99),
      },
    ]),
  );
}

async function call(label, method, path, token, payload) {
  let row = metrics.get(label);
  if (!row) {
    row = { sent: 0, times: [], failures: {} };
    metrics.set(label, row);
  }
  row.sent += 1;
  const start = performance.now();
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: 4188,
          path: prefix + path,
          method,
          agent,
          headers: {
            ...(token && { Authorization: `Bearer ${token}` }),
            ...(body && {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            }),
          },
          timeout: 25_000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks)) });
            } catch {
              resolve({ status: res.statusCode, json: null });
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('TIMEOUT')));
      req.on('error', reject);
      req.end(body);
    });
    if (response.status >= 200 && response.status < 300 && response.json?.success) {
      row.times.push(performance.now() - start);
      return response.json.data;
    }
  } catch (error) {
    const code = error.code ?? error.message ?? 'NETWORK';
    row.failures[code] = (row.failures[code] ?? 0) + 1;
    return null;
  }
  const code = `${response.status} ${response.json?.error?.code ?? 'HTTP'}`;
  row.failures[code] = (row.failures[code] ?? 0) + 1;
  return null;
}

// Pace offered arrivals across each window. Bound outstanding requests and
// record when the generator falls behind, so that latency is not read in isolation.
async function pace(name, total, interval, task) {
  const base = performance.now();
  const pending = new Set();
  const lag = [];
  let next = 0;
  while (next < total) {
    while (next < total && pending.size < 600 && performance.now() >= base + next * interval) {
      const index = next++;
      lag.push(performance.now() - base - index * interval);
      const p = Promise.resolve().then(() => task(index));
      pending.add(p);
      p.then(() => pending.delete(p));
    }
    if (pending.size >= 600) await Promise.race(pending);
    else if (next < total)
      await delay(Math.max(1, Math.min(10, base + next * interval - performance.now())));
  }
  await Promise.all(pending);
  phases[name] = {
    elapsedSeconds: (performance.now() - base) / 1000,
    dispatchLagP95Ms: percentile(lag, 0.95),
  };
  process.stdout.write(JSON.stringify({ phase: name, ...phases[name], metrics: summary() }) + '\n');
}

try {
  await mongo.connect();
  const db = mongo.db('ems_load_test');
  const match = { organisationId: new ObjectId(organisationId), examId: new ObjectId(examId) };
  if (await db.collection('examattempts').countDocuments(match))
    throw new Error('Use a fresh fixture');
  await pace('login', count, 1000 / loginRate, async (i) => {
    const data = await call('login', 'POST', '/auth/login', null, {
      email: `student-${i}@load.example`,
      password,
    });
    if (data) clients[i].token = data.accessToken;
  });
  await delay(Math.max(0, Date.parse(fixture.scheduleStart) - Date.now() + 250));
  const loggedIn = clients.filter((client) => client.token);
  await pace(
    'startAndPaper',
    loggedIn.length,
    (startSeconds * 1000) / loggedIn.length,
    async (i) => {
      const client = loggedIn[i];
      const result = await call('start', 'POST', `/attempts/${examId}/start`, client.token, {});
      if (!result) return;
      client.attemptId = result.id;
      const paper = await call('paper', 'GET', `/attempts/${client.attemptId}/paper`, client.token);
      if (paper?.questions?.length) client.questionIds = paper.questions.map((q) => q.questionId);
    },
  );
  const active = clients.filter(({ questionIds }) => questionIds?.length);
  const attemptComplete = await db
    .collection('examattempts')
    .countDocuments({ ...match, status: 'in_progress' });
  process.stdout.write(
    JSON.stringify({ simultaneousInProgress: attemptComplete, paperLoaded: active.length }) + '\n',
  );
  await pace('autosave', active.length * saveRounds, saveInterval / active.length, (i) => {
    const client = active[i % active.length];
    const round = Math.floor(i / active.length);
    return call('autosave', 'PUT', `/attempts/${client.attemptId}/answers`, client.token, {
      clientSavedAt: new Date().toISOString(),
      answers: [0, 1].map((offset) => ({
        questionId: client.questionIds[(2 * round + offset) % client.questionIds.length],
        value: '0',
      })),
    });
  });
  const submitStarted = Date.now();
  await pace('submit', active.length, (submitSeconds * 1000) / active.length, async (i) => {
    const client = active[i];
    const result = await call(
      'submit',
      'POST',
      `/attempts/${client.attemptId}/submit`,
      client.token,
      {
        idempotencyKey: `load-${client.attemptId}`,
      },
    );
    if (result) client.submitted = true;
  });
  const acknowledged = active.filter((client) => client.submitted).length;
  const submitFinished = Date.now();
  const attempts = db.collection('examattempts');
  const gradingDeadline = Date.now() + (full ? 300_000 : 30_000);
  let graded;
  do {
    graded = await attempts.countDocuments({ ...match, status: 'graded' });
    process.stdout.write(JSON.stringify({ grading: { graded, acknowledged } }) + '\n');
    if (graded >= acknowledged) break;
    await delay(full ? 5000 : 1000);
  } while (Date.now() < gradingDeadline);
  const grades = await attempts
    .find({ ...match, status: 'graded' })
    .project({ submittedAt: 1, gradedAt: 1, score: 1 })
    .toArray();
  const lags = grades
    .filter(({ gradedAt, submittedAt }) => gradedAt && submittedAt)
    .map(({ gradedAt, submittedAt }) => gradedAt - submittedAt);
  const [duplicates] = await attempts
    .aggregate([
      { $match: match },
      { $group: { _id: '$studentId', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'students' },
    ])
    .toArray();
  const latestGrade = grades.reduce(
    (latest, { gradedAt }) => Math.max(latest, gradedAt?.getTime() ?? 0),
    0,
  );
  const result = {
    fixture,
    mode,
    profile: { loginRate, startSeconds, submitSeconds, saveRounds, saveInterval },
    phases,
    endpoints: summary(),
    simultaneousInProgress: attemptComplete,
    paperLoaded: active.length,
    acknowledged,
    graded: grades.length,
    duplicateAttempts: duplicates?.students ?? 0,
    expectedScore: Math.min(2 * saveRounds, 30),
    expectedScoreCount: grades.filter(({ score }) => score === Math.min(2 * saveRounds, 30)).length,
    grading: {
      p95Ms: percentile(lags, 0.95),
      maxMs: lags.length ? Math.max(...lags) : null,
      lastGradeFromFirstSubmitMs: latestGrade ? latestGrade - submitStarted : null,
      lastGradeAfterSubmitPhaseMs: latestGrade ? Math.max(0, latestGrade - submitFinished) : null,
    },
    generatorEventLoopP95Ms: Math.round(delayMonitor.percentile(95) / 1e6),
  };
  await writeFile(resultPath, JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} finally {
  delayMonitor.disable();
  agent.destroy();
  await mongo.close();
}
