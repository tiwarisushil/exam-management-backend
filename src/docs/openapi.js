import { publicMediaPaths } from '#docs/paths/media.paths.js';
import { scopedPaths } from '#docs/paths/organisation.paths.js';
import { readFileSync } from 'node:fs';

import { components } from '#docs/components/index.js';
import { defaultSecurity } from '#docs/components/security.js';
import { paths } from '#docs/paths/index.js';
import { config } from '#config/index.js';

const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
);

const tags = [
  {
    name: 'Organisations',
    description: 'Organisation administration, billing and scoped services.',
  },
  { name: 'Health', description: 'Liveness, readiness and build metadata.' },
  { name: 'Auth', description: 'Login, token rotation, sessions and password changes.' },
  { name: 'Profile', description: 'Self-service account management for any role.' },
  { name: 'Users', description: 'Admin user management and session control.' },
  { name: 'Subjects', description: 'Subject catalog used to scope the question bank.' },
  {
    name: 'Boards',
    description: 'Examination boards (CBSE, ISC, ...) used to tag questions.',
  },
  {
    name: 'Topics',
    description: 'Curriculum topics within a subject; questions may carry several.',
  },
  {
    name: 'Classes',
    description: 'School classes and competitive-exam levels used to tag questions and exams.',
  },
  { name: 'Question bank', description: 'Teacher-authored questions, scoped by subject.' },
  { name: 'Exams', description: 'Exam building, assignment, publishing and results.' },
  {
    name: 'Exam runtime',
    description: 'Student-facing attempt lifecycle. Critical path on exam day.',
  },
  { name: 'Media', description: 'Image uploads for questions and options, stored in S3.' },
  { name: 'Settings', description: 'Platform configuration such as enabled question types.' },
  { name: 'Admin dashboard', description: 'Cross-teacher metrics for administrators.' },
  {
    name: 'Recycle bin',
    description: 'Deleted records that can be restored, or removed for good.',
  },
];

const description = [
  'API for the online exam platform: a modular monolith on Node.js and Express,',
  'with MongoDB for durable state, Redis for live exam data, and BullMQ for',
  'answer flushing, grading and result publishing.',
  '',
  '### Response shape',
  'Success: `{ "success": true, "data": ..., "meta": { ... } }` (`meta` on list endpoints).',
  'Failure: `{ "success": false, "error": { "code", "message", "details" }, "requestId" }`.',
  'Branch on `error.code`, not on the message.',
  '',
  '### Authentication',
  'Call `POST /orgs/{slug}/auth/login`, then send `Authorization: Bearer <accessToken>`.',
  'Access tokens last ~15 minutes; call `POST /orgs/{slug}/auth/refresh` to rotate. The refresh',
  'session is an httpOnly cookie scoped to the auth path and is invalidated on use.',
  '',
  '### Authorization',
  'Every operation lists the capability it needs. Roles map to capabilities in',
  '`src/config/permissions.js`: admins manage users, subjects and content; teachers write',
  'questions for their assigned subjects; moderators own exams and results; students',
  'attempt exams and read their own published results.',
  '',
  '### Rate limits',
  'Three independent budgets protect exam day: `auth`, `content` (admin, question bank,',
  'exam builder, reporting) and `runtime` (attempt endpoints). Exceeding one answers',
  '`429` with `RATE_LIMITED`, and repeated login failures answer `429 ACCOUNT_LOCKED`.',
  '',
  '### Not implemented yet',
  'Operations marked **Status** in their description have a final contract but return',
  '`501 NOT_IMPLEMENTED`. They are documented so client work can start in parallel.',
].join('\n');

/** Built on demand so the served document always reflects the running config. */
export function buildOpenApiDocument() {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Exam Management System API',
      version,
      description,
      license: { name: 'UNLICENSED' },
    },
    servers: [
      { url: config.server.apiPrefix, description: 'Current host' },
      {
        url: `http://localhost:${config.server.port}${config.server.apiPrefix}`,
        description: 'Local development',
      },
    ],
    tags,
    security: defaultSecurity,
    components,
    paths: { ...scopedPaths(paths), ...(config.media.enabled && publicMediaPaths) },
  };
}
