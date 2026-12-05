import process from 'node:process';

import {
  BOARDS,
  CLASSES,
  SUBJECTS,
  SUBJECT_TOPICS,
  TOPIC_TAGS,
} from '#scripts/seed-demo-curriculum.js';
import { BOARD_PLAN, buildQuestionSets } from '#scripts/seed-demo-questions.js';

const {
  PORT = '4101',
  API_PREFIX = '/api/v1',
  SEED_ADMIN_EMAIL,
  SEED_ADMIN_PASSWORD,
} = process.env;
const base = 'http://localhost:' + PORT + API_PREFIX;
const learning = '/platform/learning';

async function request(path, { body, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(
      path +
        ' (' +
        response.status +
        ') ' +
        JSON.stringify(result.error?.details ?? result.error?.message),
    );
  }
  return result;
}

async function listAll(path, token) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const result = await request(learning + path + '?limit=100&page=' + page, { token });
    rows.push(...result.data);
    if (page >= result.meta.totalPages) return rows;
  }
}

async function seedGlobalBank() {
  if (!SEED_ADMIN_EMAIL || !SEED_ADMIN_PASSWORD) {
    throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD for the demo Super Admin');
  }
  const login = await request('/platform/login', {
    body: { email: SEED_ADMIN_EMAIL, password: SEED_ADMIN_PASSWORD },
  });
  const { accessToken: token } = login.data;
  const counts = {};

  async function ensureCatalog(path, fixtures, key) {
    const rows = new Map((await listAll(path, token)).map((item) => [key(item), item]));
    counts[path] = 0;
    for (const fixture of fixtures) {
      const identity = key(fixture);
      if (rows.has(identity)) continue;
      const { data } = await request(learning + path, { body: fixture, token });
      rows.set(identity, data);
      counts[path] += 1;
    }
    return rows;
  }

  const questionSets = buildQuestionSets();
  const subjectsToSeed = SUBJECTS.filter(({ code }) => Object.hasOwn(questionSets, code));
  const [subjects, boards, classes] = await Promise.all([
    ensureCatalog('/subjects', subjectsToSeed, (item) => item.code),
    ensureCatalog('/boards', BOARDS, (item) => item.code),
    ensureCatalog('/classes', CLASSES, (item) => item.code),
  ]);

  const topicFixtures = subjectsToSeed.flatMap(({ code }) => {
    const names = new Set([...SUBJECT_TOPICS[code], ...Object.keys(TOPIC_TAGS[code])]);
    return [...names].map((name) => ({ subjectId: subjects.get(code).id, name }));
  });
  function topicKey(topic) {
    return (topic.subjectId?.id ?? topic.subjectId) + ':' + topic.name;
  }
  const topics = await ensureCatalog('/topics', topicFixtures, topicKey);

  const existing = new Set(
    (await listAll('/questions', token)).flatMap((question) =>
      (question.tags ?? []).filter((tag) => tag.startsWith('seed:')),
    ),
  );
  counts['/questions'] = 0;
  for (const [code, set] of Object.entries(questionSets)) {
    const subjectId = subjects.get(code).id;
    const classIds = set.classes.map((classCode) => classes.get(classCode).id);
    const boardPlan = BOARD_PLAN[code];
    for (const [index, { seedKey, ...question }] of set.questions.entries()) {
      const tag = 'seed:' + seedKey;
      if (existing.has(tag)) continue;
      const names = Object.entries(TOPIC_TAGS[code])
        .filter(([, tags]) => tags.some((value) => question.tags.includes(value)))
        .map(([name]) => name);
      if (!names.length) throw new Error('No topic mapped to demo question ' + seedKey);
      const topicIds = names.map((name) => topics.get(subjectId + ':' + name).id);
      const boardIds = (index < 3 ? boardPlan.first : boardPlan.rest).map(
        (board) => boards.get(board).id,
      );
      await request(learning + '/questions', {
        body: { ...question, subjectId, topicIds, classIds, boardIds },
        token,
      });
      existing.add(tag);
      counts['/questions'] += 1;
    }
  }

  process.stdout.write(JSON.stringify(counts) + '\n');
}

seedGlobalBank().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
