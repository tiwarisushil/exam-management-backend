# Exam Management System — Backend

## SaaS setup

Use a fresh MongoDB database on a replica set or Atlas. Account provisioning and billing use MongoDB transactions. Configure the API and worker with the same database, Redis and secrets. A Redis deployment shared with other environments should use distinct REDIS_KEY_PREFIX values.

1. Set MONGO_URI to the new database, configure Redis, and set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD.
2. From the backend, run `npm run db:indexes`, then `npm run seed:admin`. Apply indexes before serving traffic. The seed creates the platform super-admin.
3. Start the API, worker and frontend. Sign in to `/platform` as Super Admin and open **Organisations → Create organisation** to set up its branding, administrator, and subscription.
4. Open `/<slug>/login`. Organisation administrators can change branding and view usage in **Organisation branding and billing** on the admin overview. For demo content, set SEED_ORG_SLUG to the provisioned slug before running the demo seed.

Academic API paths in the module descriptions below are relative to `/api/v1/orgs/<slug>`. Public branding is available at `GET /api/v1/orgs/<slug>/branding`. Platform management routes are under `/api/v1/platform`. Health and API documentation remain under the API prefix.

Billing periods follow UTC calendar months. The seat quantity is the highest concurrent active student count during the month. The exam quantity counts first publication of each regular exam. Mock exams, drafts and subsequent publications add zero. Seat changes and regular publication commit with their meter updates. Each period retains its rates, including through deletion or restoration of an account. Price changes take effect at the next month boundary. The billing endpoint accepts an optional month in YYYY-MM format.

Tenant-owned models are created through tenantModel. Requests and workers enter an organisation context before database operations. Aggregations scope their foreign lookup pipelines as well as their input. New services must use the scoped models and scoped queue helpers. Media upload bytes pass through the authenticated API, which chooses the organisation folder for local storage or ImageKit.

### Subscription plans and organisation creation

In the platform dashboard, create Basic and Pro plans with an active student limit, a monthly regular exam limit, and usage rates. Available Basic and Pro plans are listed by the public plan catalogue API. Custom plans can be assigned from the organisation directory.

Only Super Admins can create organisations. Each new organisation receives a branded sign-in URL once its first administrator account is created. Super Admins can edit branding, assign a plan, and enable or disable access in the directory. The platform can still view usage for disabled organisations.

Plan edits apply to new assignments and registrations. Reassign a plan to apply its current limits to an existing organisation. Limits apply immediately and new rates take effect at the next UTC month boundary. Existing organisations without an assigned plan continue on their usage-based rates. Mock exams remain outside regular exam limits and billing.

Node.js + Express API for the online exam platform, built as a **modular monolith** in
JavaScript ES modules. Architecture decisions come from [`../planning-and-docs`](../planning-and-docs).

## Requirements

- Node.js >= 20.11 (developed on 24.x)
- MongoDB (Atlas) and Redis (Redis Cloud) — connection strings live in `.env`

## Getting started

```powershell
cd backend
npm install
Copy-Item .env.example .env   # then fill in real connection strings and secrets
npm run seed:admin            # creates the first admin from SEED_ADMIN_* in .env
npm run dev                   # API on http://localhost:4000
npm run worker:dev            # BullMQ workers for answer flushing, grading and result publication
```

Smoke test: `GET http://localhost:4000/api/v1/health/ready` should report
`mongo: true, redis: true`.

Interactive API docs: <http://localhost:4000/api/v1/docs>.

### AI question generation

Set `OPENAI_API_KEY` on both the API and BullMQ worker, then restart both processes.
Authors with question-write access can select **Generate with AI** in their question bank.
After deploying the AI generation filter, run `npm run db:backfill:generated-questions`
to include questions saved by earlier versions of the generator.
The API defaults to five submissions per author per minute, configurable with
`RATE_LIMIT_QUESTION_GENERATION_MAX` and `RATE_LIMIT_WINDOW_MS`.

Text and answer keys use `gpt-6-luna`. Diagrams require configured S3 question storage
and a worker role that can put and delete objects under `exam-media/questions/`.
The default image model is `gpt-image-2`. Set
`OPENAI_IMAGE_MODEL=gpt-image-2.6-flare` on both services before its February 10, 2027
shutdown. [OpenAI deprecation schedule](https://developers.openai.com/api/docs/deprecations)

Containerization is intentionally left out for now; it can be added when deployment work
starts (see [deployment and ops](../planning-and-docs/06-deployment-and-ops.md)).

### Local SaaS demo

For the local demo on API port `4101`, run `npm run dev:local-demo` and
`npm run worker:local-demo` in separate backend terminals. Both commands load `.env`,
`.env.saas-demo`, and `.env.local-demo` in that order. The last file gives both processes the
same local MongoDB replica set, Redis instance, and queue namespace. `worker:dev` loads `.env`
only and can be connected to a different queue.

## Scripts

| Script                            | Purpose                                               |
| --------------------------------- | ----------------------------------------------------- |
| `npm run dev`                     | API with file watching and `.env` loaded              |
| `npm start`                       | API in plain mode                                     |
| `npm run seed:admin`              | Creates the first admin account (idempotent)          |
| `npm run worker` / `worker:dev`   | BullMQ workers: answer flush, grading, result publish |
| `npm test`                        | Node test runner against `.env.test`                  |
| `npm run lint` / `lint:fix`       | ESLint                                                |
| `npm run format` / `format:check` | Prettier                                              |

## Folder structure

```
backend/
├─ src/
│  ├─ app.js                  Express app assembly (no network I/O)
│  ├─ server.js               Entry point: connect deps, listen, graceful shutdown
│  ├─ config/
│  │  ├─ env.js               Zod-validated process env; fails fast on bad config
│  │  ├─ index.js             Frozen config object used everywhere
│  │  ├─ constants.js         Roles, question types, statuses, queues, Redis keys
│  │  └─ permissions.js       Capability catalogue + role -> permission map
│  ├─ docs/                   OpenAPI spec, kept out of the runtime code
│  │  ├─ openapi.js           Document assembly (info, servers, tags, security)
│  │  ├─ docs.routes.js       Swagger UI + /docs/openapi.json
│  │  ├─ zod-openapi.js       Request schemas generated from the Zod validators
│  │  ├─ components/          Response schemas, reusable errors, security schemes
│  │  └─ paths/               One file per module: auth, users, subjects, ...
│  ├─ loaders/                Infrastructure lifecycle (Mongo, Redis, init/close)
│  ├─ middlewares/
│  │  ├─ authenticate.js      Bearer access token -> req.user (+ permissions)
│  │  ├─ authorize.js         Permission guards, subject scope, ownership checks
│  │  ├─ validate.js          Zod validation of body/query/params
│  │  ├─ rate-limiter.js      Isolated auth / content / runtime budgets
│  │  ├─ request-context.js   Request id propagation
│  │  ├─ request-logger.js    pino-http access logs
│  │  └─ error-handler.js     404 + single terminal error handler
│  ├─ routes/index.js         Mounts every module under the API prefix
│  ├─ modules/
│  │  ├─ auth/                login, refresh rotation, sessions, password change
│  │  ├─ profile/             self-service profile and authoring scope
│  │  ├─ users/               admin user management + session revocation
│  │  ├─ subjects/            subject catalog
│  │  ├─ questions/           question bank: CRUD, scoping, answer-key rules, stats
│  │  ├─ exams/               exam builder, publish, assignments (stub)
│  │  ├─ attempts/            exam runtime (stub)
│  │  ├─ reports/             results and publishing (stub)
│  │  └─ health/              liveness, readiness, info
│  ├─ jobs/                   BullMQ queues, worker process, processors
│  ├─ scripts/seed-admin.js   First-admin bootstrap
│  └─ utils/                  ApiError, response envelope, jwt, password, logger, validators
├─ tests/                     Node test runner + supertest (+ helpers/)
└─ eslint.config.js, .prettierrc.json, .editorconfig
```

Each module follows the same file layout, so any domain is navigable the same way:

```
<module>.routes.js       HTTP surface, RBAC and validation wiring
<module>.controller.js   Request/response translation only
<module>.service.js      Business rules, the only layer that touches models
<module>.validation.js   Zod schemas for the module's payloads
<module>.model.js        Mongoose schema, indexes, document methods
<module>.rules.js        Domain rules too cross-field for a schema (questions)
```

### Import aliases

Node subpath imports keep paths stable with no bundler or `tsconfig` tricks:

```js
import { config } from '#config/index.js';
import { User } from '#modules/users/user.model.js';
```

Mappings live in `package.json` under `imports`: `#config/*`, `#loaders/*`,
`#middlewares/*`, `#modules/*`, `#routes/*`, `#jobs/*`, `#scripts/*`, `#utils/*`.

## Auth

| Method | Path                         | Access                                    |
| ------ | ---------------------------- | ----------------------------------------- |
| POST   | `/auth/login`                | public                                    |
| POST   | `/auth/refresh`              | refresh cookie or `{ refreshToken }` body |
| POST   | `/auth/register`             | `user:manage`                             |
| GET    | `/auth/me`                   | any authenticated caller                  |
| GET    | `/auth/sessions`             | own sessions                              |
| POST   | `/auth/logout`               | current session                           |
| POST   | `/auth/logout-all`           | every session of the caller               |
| POST   | `/auth/change-password`      | own password; revokes all sessions        |
| GET    | `/users/:id/sessions`        | `user:manage`                             |
| POST   | `/users/:id/revoke-sessions` | `user:manage`                             |

How it works:

- **Access token**: short-lived JWT (15 min) carrying `sub`, `role`, `subjects[]` and `sid`.
  Deliberately stateless, because a Redis lookup per request does not pay off at exam-day
  volume. Consequence: a revoked account keeps API access until the token expires.
- **Refresh token**: separate JWT whose session lives in Redis, delivered as an httpOnly
  cookie scoped to the auth path. Every refresh rotates the session; replaying a spent
  token is treated as a leak and drops **all** sessions for that user.
- **Revocation** happens on logout, logout-all, password change, role change, subject-scope
  change, account disable, and admin force-revoke.
- **Brute force**: per-account failed-login counter in Redis
  (`LOGIN_MAX_FAILED_ATTEMPTS` within `LOGIN_LOCK_SECONDS`) on top of the per-user/IP rate
  limiter. Unknown email and wrong password return the same error, so accounts cannot be
  enumerated.
- **Passwords**: bcrypt hashes, `passwordHash` excluded from queries by default, policy of
  at least 10 characters with upper, lower and digit.
- **Organisation administrators** are provisioned by the Super-admin in `/platform`.

## RBAC

`src/config/permissions.js` is the single source of truth for the permission matrix in
[docs/02](../planning-and-docs/02-roles-and-permissions.md). Routes declare capabilities
rather than roles:

```js
router.post(
  '/',
  requirePermissions(PERMISSIONS.QUESTION_WRITE),
  validate({ body: schema }),
  create,
);
```

| Guard                                               | Use                                      |
| --------------------------------------------------- | ---------------------------------------- |
| `requirePermissions(...)`                           | caller must hold every listed permission |
| `requireAnyPermission(...)`                         | caller must hold at least one            |
| `authorize(...roles)`                               | genuinely role-shaped rules only         |
| `assertSubjectScope(user, subjectId)`               | teachers restricted to assigned subjects |
| `assertSelfOrPermission(user, ownerId, permission)` | own resource, or a privileged reader     |

Role summary: **admin** manages users, subjects, content and results; **teacher** writes
questions for assigned subjects; **moderator** reads all questions and owns exams and
results; **student** attempts exams and reads their own published result. The docs matrix
lists "create/schedule exam = Yes" for students, which contradicts the rest of that
document and is treated as a typo (students get no exam-management permissions).

## API documentation

Swagger UI is served at `{API_PREFIX}/docs` and the raw document at
`{API_PREFIX}/docs/openapi.json` (OpenAPI 3.0.3). It is on by default outside production;
`DOCS_ENABLED=true|false` overrides that.

The spec lives entirely under `src/docs/`, so route, controller and service files stay free
of documentation comments:

| File                      | Holds                                                                |
| ------------------------- | -------------------------------------------------------------------- |
| `openapi.js`              | Document assembly: info, description, servers, tags, global security |
| `paths/<module>.paths.js` | Operations for one module, mirroring `src/modules/<module>`          |
| `components/schemas.js`   | Response-side schemas (`User`, `Exam`, `AttemptPaper`, ...)          |
| `components/responses.js` | `successResponse`/`listResponse` helpers and shared 4xx/5xx          |
| `components/security.js`  | `bearerAuth` and the refresh cookie scheme                           |
| `zod-openapi.js`          | Converts Zod validators into request bodies and parameters           |

**Request schemas are generated, not written twice.** `jsonBody`, `queryParams` and
`pathParams` run the module's own Zod schema through `z.toJSONSchema`, so a validation
change shows up in the docs automatically and the two cannot disagree.

To add a documented endpoint: write the route and its Zod schema as usual, then add the
operation to the module's `paths` file. `tests/openapi.test.js` walks the live Express
router and fails if the spec and the router disagree in either direction, checks that every
operation has a tag, summary and 2xx response, resolves every `$ref`, and validates the
whole document with `@apidevtools/swagger-parser`.

Use the generated `openapi.json` for client SDKs, Postman imports or contract checks in CI.

## Teacher workflow

| Method | Path                    | Purpose                                               |
| ------ | ----------------------- | ----------------------------------------------------- |
| GET    | `/profile`              | Own account, assigned subjects, effective permissions |
| PATCH  | `/profile`              | Change own display name                               |
| GET    | `/profile/subjects`     | Subjects the caller may author questions for          |
| POST   | `/auth/change-password` | Change own password (revokes all sessions)            |
| GET    | `/questions`            | Browse the bank, filtered and paginated               |
| GET    | `/questions/stats`      | Dashboard counts by subject, type and difficulty      |
| POST   | `/questions`            | Author a question                                     |
| GET    | `/questions/{id}`       | Read one question                                     |
| PATCH  | `/questions/{id}`       | Edit stem, options, answer key, marks, tags           |
| DELETE | `/questions/{id}`       | Deactivate (soft delete)                              |

Rules the question bank enforces:

- **Subject scope.** A teacher may only read and write questions in their assigned
  subjects; requesting another subject returns `403` with the subject id in
  `error.details`. Scope is subject-level, not author-level, so co-teachers of a subject
  can maintain each other's questions. Moderators and admins read the whole bank.
- **Answer keys.** `correctAnswer` never appears in list responses, and on a single
  question only for a caller who may edit it. A moderator assembling an exam reads stems
  and options but never keys.
- **Answer-key validation.** Beyond the per-type Zod schema, `question.rules.js` checks the
  key against the options you sent: unknown or duplicate option keys, marking every option
  correct, a non-boolean key for true/false, and blank fill-in-the-blank answers all fail
  with `INVALID_ANSWER_KEY`. Fill-in-the-blank keys are stored trimmed, lower-cased and
  deduplicated so grading needs no per-attempt string juggling. `negativeMarks` may not
  exceed `marks`.
- **Immutability.** `type` and `subjectId` cannot be patched, since either change would
  invalidate the stored key or move the question out of its author's scope. Editing a
  question never alters a published exam, because papers are immutable snapshots.
- **Soft delete.** `DELETE` sets `isActive: false` and is idempotent, so published
  snapshots and past attempts stay valid. Filter with `isActive=true|false`.

Self-service is deliberately narrow: `PATCH /profile` accepts `fullName` only and uses a
strict schema, so an attempt to send `role`, `subjects`, `email` or `status` fails with
`422` rather than being silently ignored. Those fields stay admin-controlled, because email
is the login identity with no verification flow yet and a teacher must not widen their own
subject scope.

## Conventions

**Response envelope.** Success is `{ success: true, data, meta? }`; failure is
`{ success: false, error: { code, message, details? }, requestId }`. Build both with
`#utils/api-response.js` and `#utils/api-error.js` instead of calling `res.json` directly.

**Errors.** Throw `ApiError` from services. Validation, cast, duplicate-key and body-parse
errors are normalized in `error-handler.js`, so no route needs a try/catch.

**Layering.** Routes declare, controllers translate, services decide, models persist. A
controller never queries Mongo and a service never touches `req`/`res`.

**Rate limits.** Three separate budgets (auth, content, runtime) so admin and content
traffic can never starve exam-day runtime traffic. Disabled under `NODE_ENV=test`.

**Query safety.** Mongoose `sanitizeFilter` is intentionally off (it rewrites legitimate
`$in` filters); injection is prevented by parsing every payload with Zod at the edge.

## Tests

`npm test` runs against `.env.test`, which points at the **`exam_test`** database and the
`ems:test:` Redis prefix, so development data is untouched. Files run serially
(`--test-concurrency=1`) because they share one cluster and reset state between cases.

`.env.test` holds credentials and is not committed. Create it with
`cp .env.test.example .env.test` and point it at a throwaway database. The test reset
empties every collection it connects to, so it refuses to run unless the database name
contains `test`.

Covered today: app wiring and error envelope, the full auth flow (login, lockout, profile,
refresh rotation with reuse detection, logout, logout-all, password change, admin
registration), the permission map, route-level authorization including admin self-lockout
protection, the question bank (subject scoping, answer-key rules, answer-key visibility,
filters, soft delete, stats), self-service profile limits, and the OpenAPI document against
the live router.

Two things to know about running them against the shared cluster:

- Every file resets the `exam_test` database and the `ems:test:` Redis prefix, so do not
  run two suites at once; the resets knock each other over and produce a burst of unrelated
  failures.
- Pool sizes are environment variables (`MONGO_MAX_POOL_SIZE`, `MONGO_MIN_POOL_SIZE`,
  `MONGO_SERVER_SELECTION_TIMEOUT_MS`) because the free Atlas tier has one connection
  budget for everything. If several dev servers with `--watch` are also running, their
  restart storms can exhaust it and whole test files then abort as `cancelled`.

## Implementation status

**Done:** project setup, config validation, logging, error handling, auth, RBAC, rate
limiting, health probes, data models with indexes, user management with session control,
subject catalog, self-service profile, the teacher question bank, and OpenAPI documentation
for every route.

Also done: the admin area. `GET/PUT /settings/question-types` (which types teachers may
create), `GET/PUT /subjects/{id}/teachers` (assign teachers to a subject; removed teachers
are signed out at once), `/admin/overview`, `/admin/teachers` and `/admin/subjects`
(dashboard metrics), and the full exam builder: create and edit drafts, set the paper,
assign students and batches, publish an immutable versioned snapshot (MongoDB
`examsnapshots` plus Redis paper and answer-key keys) and unpublish before the window opens.

**Stubbed** with the agreed route contract, RBAC, validation and a `501 NOT_IMPLEMENTED`
response: exam runtime, grading, reporting. Each stub service
file lists the rules its implementation must honour. See
[the roadmap](../planning-and-docs/07-delivery-roadmap.md).

### Seed the Global question bank

With the SaaS demo API running locally and its Super Admin account available, run this from the backend folder.

    node --env-file=.env.saas-demo src/scripts/seed-global-bank.js

The script signs in with the demo configuration and creates missing subjects, topics, boards, classes, and text questions through the Super Admin API. It uses the same curriculum fixtures as the organisation demo seed.

For production password recovery, configure `SMTP_URL` for your TLS mail relay, `SMTP_FROM` for its authorized sender, and `FRONTEND_URL` for the public SPA origin. Without a relay, the production recovery endpoint returns HTTP 503.

### Individual sign-in

To use the fixed code `654321` locally, set `INDIVIDUAL_DEV_FIXED_OTP=true` in the backend's local `.env` and restart it. Production always generates a fresh code and requires `SMTP_URL` and `SMTP_FROM`.

Create a Google OAuth client of type **Web application**. Start from the three `GOOGLE_*` entries in [the environment example](.env.example), replace the dummy client ID and secret in the backend environment, and register the exact `GOOGLE_REDIRECT_URI` as an authorized redirect URI in Google Cloud. For the default local API use `http://localhost:4000/api/v1/individual/auth/google/callback`. In production use the public HTTPS API origin followed by `/api/v1/individual/auth/google/callback` (or your configured API prefix). Set `FRONTEND_URL` to the public SPA origin and restart the backend.

Apply the user indexes with `npm run db:indexes` before enabling Google sign-in in production. The unique Google account index prevents two accounts in the Individual workspace from claiming the same Google identity.
