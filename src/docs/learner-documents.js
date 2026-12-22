import { documentLearnerOperations } from './learners/operations.js';

// Opt in by method so a new staff operation on a shared path stays out of learner docs.
const runtime = [
  'get /{id}/paper',
  'put /{id}/answers',
  'post /{id}/submit',
  'post /{id}/integrity-warnings',
  'get /{id}/status',
  'get /{id}/result',
];

const shared = [
  'get /branding',
  'post /auth/login',
  'post /auth/refresh',
  'get /auth/me',
  'get /auth/sessions',
  'post /auth/logout',
  'post /auth/logout-all',
  'get /profile',
  'patch /profile',
  'get /notifications',
  'get /notifications/unread-count',
  'post /notifications/read-all',
  'post /notifications/{id}/read',
  'get /attempts/mine',
  'get /attempts/catalog',
  'post /attempts/mock/{mockExamId}/enrol',
  'post /attempts/mock/{mockExamId}/start',
  ...runtime.map((route) => route.replace(' /', ' /attempts/')),
  'get /attempts/results/mine',
  'get /analytics/me/learning',
  'get /insights/me',
];

const audiences = {
  individual: {
    prefix: '/individual',
    title: 'Individual Learner API',
    introduction: [
      'Browse /catalog before signing in. Use /curriculum for registration options.',
      'Request a code with POST /auth/register for a new account or POST /auth/otp/request for an existing account. Send challengeId and code to POST /auth/login. Google sign-in starts at /auth/google/start.',
      'Choose a mock from /attempts/catalog or generate one with /practice. For a bundle trial or purchase, keep the bundleId when enrolling and starting the mock.',
    ],
    routes: [
      'get /catalog',
      'get /curriculum',
      'post /auth/register',
      'post /auth/otp/request',
      'get /auth/google/start',
      'get /auth/google/callback',
      'patch /academic-profile',
      'get /practice/topics',
      'get /practice/ai-mock/status',
      'post /practice/ai-mock',
      'get /practice/ai-mock/{jobId}',
      'post /practice',
      'get /practice/{id}/paper',
      'get /analytics',
      'get /bundles',
      'get /bundles/owned',
      'get /bundles/{id}',
      'post /bundles/{id}/checkout',
      'post /bundles/{id}/verify',
    ],
  },
  students: {
    prefix: '/orgs/{slug}',
    title: 'Organisation Student API',
    introduction: [
      'Replace {slug} with the school URL segment, for example test-school. Use the same school for every request.',
      'Sign in with the email and password issued by your school at POST /auth/login. Find assigned exams in /attempts/mine and available mocks in /attempts/catalog.',
      'For an invitation link, verify the candidate at /direct-exams/{token}/verify. Use that accessToken and exam.id with /direct-attempts only.',
    ],
    routes: [
      'post /auth/forgot-password',
      'post /auth/reset-password',
      'post /auth/change-password',
      'get /mock-exams/landing',
      'get /attempts/analytics/mine',
      'post /attempts/{examId}/start',
      'post /direct-exams/{token}/verify',
      'post /direct-attempts/{examId}/start',
      ...runtime.map((route) => route.replace(' /', ' /direct-attempts/')),
    ],
  },
};

// Keep the Schemas panel and generated clients free of unrelated administration models.
function referencedComponents(paths, source) {
  const components = { securitySchemes: structuredClone(source.securitySchemes) };
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.$ref) {
      const [, , section, name] = value.$ref.split('/');
      const group = (components[section] ??= {});
      if (!group[name]) {
        group[name] = source[section][name];
        visit(group[name]);
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(paths);
  return components;
}

export function documentLearnerPaths(paths) {
  for (const { prefix, routes } of Object.values(audiences)) {
    documentLearnerOperations(paths, prefix, [...shared, ...routes]);
  }
  return paths;
}

export function learnerDocument(document, audience) {
  const { prefix, title, introduction, routes } = audiences[audience];
  const individual = audience === 'individual';
  const paths = {};
  const tags = new Set();
  for (const entry of [...shared, ...routes]) {
    const [method, route] = entry.split(' ');
    const path = prefix + route;
    const operation = structuredClone(document.paths[path]?.[method]);
    if (!operation) throw new Error('Unknown learner operation ' + method + ' ' + path);
    if (route.startsWith('/auth/')) operation.tags = ['Auth'];
    if (route.startsWith('/direct-')) operation.tags = ['Direct exams'];
    if (route === '/branding') operation.tags = ['Profile'];
    if (route === '/profile' && method === 'get') {
      operation.description =
        'Read your account details. Use PATCH on this path to update your name.';
    }
    if (route.endsWith('/{id}/result')) {
      operation.description =
        'Read your own result after publication. Use the attempt ID returned when starting the paper.';
    }
    if (individual && route === '/attempts/mine') {
      operation.summary = 'List my mock attempts';
      operation.description =
        'Use bundleId to limit the list to one test series. Resume an unfinished attempt with its attempt ID.';
    }
    for (const tag of operation.tags) tags.add(tag);
    (paths[path] ??= {})[method] = operation;
  }
  const components = referencedComponents(paths, document.components);
  components.securitySchemes.bearerAuth.description =
    'Paste data.accessToken into Authorize without the Bearer prefix.';
  const description = [
    'All paths below are relative to `' + prefix + '` under the selected server.',
    ...introduction,
    'Examples use fictional IDs, timestamps, codes and credentials. Replace them with values from your session before executing. Expand Schema for field definitions. Optional fields can be absent.',
    'Paste data.accessToken into Authorize without the Bearer prefix. Keep the refresh cookie for POST /auth/refresh.',
    'Use the attempt ID from the start response to load the paper, save answers and submit. Poll status before opening the published result.',
    'Read successful JSON from data and pagination from meta when present. For failures check error.code and error.details.',
  ].join('\n\n');
  return {
    ...document,
    info: { ...document.info, title, description },
    tags: [...tags].map((name) => ({ name })),
    components,
    paths,
  };
}
