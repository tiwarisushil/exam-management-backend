import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import SwaggerParser from '@apidevtools/swagger-parser';
import request from 'supertest';

import { config } from '#config/index.js';
import { buildOpenApiDocument } from '#docs/openapi.js';
import { app, root as prefix } from './helpers/test-env.js';

const document = buildOpenApiDocument();

/** Every documented operation as `METHOD /path`, OpenAPI style. */
function documentedOperations() {
  const operations = [];

  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of Object.keys(item)) {
      operations.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return operations.sort();
}

/** Every route actually registered on the Express app, in the same notation. */
function registeredOperations() {
  const operations = [];

  const walk = (stack, mount) => {
    for (const layer of stack) {
      const raw = typeof layer.rawPath === 'string' && layer.rawPath !== '/' ? layer.rawPath : '';

      if (layer.route) {
        for (const route of [layer.route.path].flat()) {
          const path = normalize(`${mount}${route}`);
          for (const method of Object.keys(layer.route.methods)) {
            if (method !== '_all') operations.push(`${method.toUpperCase()} ${path}`);
          }
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack, `${mount}${raw}`);
      }
    }
  };

  walk(app.router.stack, '');

  return operations.filter((operation) => !operation.includes(`${config.docs.path}/`)).sort();
}

function normalize(path) {
  return path
    .replace(prefix, '')
    .replace(/:([A-Za-z0-9_]+)/g, '{$1}')
    .replace(/\/$/, '');
}

function collectRefs(node, found = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, found);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') found.push(value);
      else collectRefs(value, found);
    }
  }
  return found;
}

describe('openapi document', () => {
  for (const [audience, scope, expected, excluded] of [
    [
      'individual',
      '/individual/',
      '/practice',
      ['/bundles/webhook', '/attempts/{examId}/start', '/analytics/heatmap'],
    ],
    [
      'students',
      '/orgs/{slug}/',
      '/direct-exams/{token}/verify',
      ['/auth/register', '/admin/people', '/users', '/billing'],
    ],
  ]) {
    it('serves an isolated Swagger UI and valid spec for ' + audience, async () => {
      const base = prefix + config.docs.path + '/' + audience;
      const { body } = await request(app)
        .get(base + '/openapi.json')
        .expect(200);
      await SwaggerParser.validate(structuredClone(body));
      assert.ok(body.paths[scope + expected.slice(1)].post);
      assert.ok(body.paths[scope + 'auth/login'].post);
      assert.ok(body.paths[scope + 'attempts/{id}/answers'].put);
      assert.ok(!body.components.schemas.AdminOverview);
      function checkFields(schema, location) {
        if (schema.$ref) {
          checkFields(body.components.schemas[schema.$ref.split('/').pop()], location);
          return;
        }
        for (const [key, property] of Object.entries(schema.properties ?? {})) {
          assert.ok(property.description, `${location}.${key} needs a description`);
          checkFields(property, location + '.' + key);
        }
        if (schema.items) checkFields(schema.items, location + '[]');
        for (const branch of schema.oneOf ?? schema.anyOf ?? []) checkFields(branch, location);
      }
      for (const [path, methods] of Object.entries(body.paths)) {
        for (const [method, op] of Object.entries(methods)) {
          const label = method + ' ' + path;
          for (const param of op.parameters ?? []) {
            assert.ok(param.description && param.example !== undefined, label + ' ' + param.name);
          }
          for (const payload of [op.requestBody, ...Object.values(op.responses)]) {
            const json = payload?.content?.['application/json'];
            if (!json) continue;
            assert.ok(json.example || Object.keys(json.examples ?? {}).length, label);
            checkFields(json.schema, label);
          }
        }
      }
      for (const path of Object.keys(body.paths)) {
        assert.ok(path.startsWith(scope), path);
        assert.ok(!excluded.includes('/' + path.slice(scope.length)), path);
      }
      assert.deepEqual(Object.keys(body.paths[scope + 'branding']), ['get']);
      const ui = await request(app)
        .get(base + '/')
        .expect(200);
      assert.ok(ui.text.includes(body.info.title));
      const init = await request(app)
        .get(base + '/swagger-ui-init.js')
        .expect(200);
      assert.ok(init.text.includes(body.info.title));
      assert.ok(!init.text.includes('/platform/login'));
    });
  }

  it('declares the expected top-level shape', () => {
    assert.equal(document.openapi, '3.0.3');
    assert.ok(document.info.title);
    assert.ok(document.info.version);
    assert.deepEqual(document.security, [{ bearerAuth: [] }]);
    assert.ok(document.components.securitySchemes.bearerAuth);
    assert.ok(document.components.securitySchemes.refreshCookie);
  });

  it('documents exactly the routes the app registers', () => {
    assert.deepEqual(documentedOperations(), registeredOperations());
  });

  it('documents the generation routes for both question banks', () => {
    const generation = (operation) => /\/questions\/(generate|generation)\b/.test(operation);
    const operations = documentedOperations().filter(generation);
    assert.equal(operations.length, 6);
    assert.deepEqual(operations, registeredOperations().filter(generation));
  });

  it('gives every operation usage guidance, a tag and an explicit response', () => {
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        const label = `${method.toUpperCase()} ${path}`;

        assert.ok(operation.summary, `${label} needs a summary`);
        assert.ok(operation.description, `${label} needs usage guidance`);
        assert.ok(!operation.responses['2XX'], `${label} needs a specific status`);
        assert.ok(operation.tags?.length, `${label} needs a tag`);

        const declaredTags = new Set(document.tags.map((tag) => tag.name));
        for (const tag of operation.tags) {
          assert.ok(declaredTags.has(tag), `${label} uses undeclared tag ${tag}`);
        }

        const codes = Object.keys(operation.responses ?? {});
        if (path.startsWith('/individual/analytics/') && !path.endsWith('/me/learning')) {
          assert.ok(operation.responses[403]);
          assert.ok(!operation.responses[200]);
          continue;
        }
        if (path.startsWith('/media/logos/') || path.startsWith('/media/thumbnails/')) {
          assert.deepEqual(operation.security, []);
          assert.ok(operation.responses[302]?.headers.Location);
          continue;
        }
        if (path.startsWith('/individual/auth/google/')) {
          assert.deepEqual(operation.security, []);
          assert.ok(operation.responses[303]?.headers.Location);
          continue;
        }
        assert.ok(
          codes.some((code) => code.startsWith('2')),
          `${label} needs a 2xx response`,
        );
      }
    }
  });

  it('documents the current Individual authentication routes and code verification body', () => {
    const individualAuth = (operation) => operation.includes(' /individual/auth/');
    assert.deepEqual(
      documentedOperations().filter(individualAuth),
      registeredOperations().filter(individualAuth),
    );
    const login = document.paths['/individual/auth/login'].post;
    assert.deepEqual(login.requestBody.content['application/json'].schema.required, [
      'challengeId',
      'code',
    ]);
    assert.ok(login.responses[200].headers['Set-Cookie']);
    for (const route of ['register', 'otp/request']) {
      assert.ok(document.paths['/individual/auth/' + route].post.responses[422]);
    }
  });

  it('resolves every internal $ref', () => {
    for (const reference of collectRefs(document)) {
      const [, , section, name] = reference.split('/');

      assert.ok(reference.startsWith('#/components/'), `unexpected ref ${reference}`);
      assert.ok(document.components[section]?.[name], `ref ${reference} has no matching component`);
    }
  });

  it('derives request bodies from the Zod validation schemas', () => {
    const login =
      document.paths['/orgs/{slug}/auth/login'].post.requestBody.content['application/json'];

    assert.deepEqual(login.schema.required, ['email', 'password']);
    assert.equal(login.schema.properties.email.format, 'email');

    const list = document.paths['/orgs/{slug}/users'].get.parameters;
    const page = list.find((parameter) => parameter.name === 'page');

    assert.equal(page.in, 'query');
    assert.equal(page.schema.type, 'integer');
    assert.equal(page.schema.default, 1);
  });

  it('documents required creation targets for scheduled exams and both mock authoring routes', () => {
    for (const path of [
      '/orgs/{slug}/exams',
      '/orgs/{slug}/mock-exams',
      '/platform/learning/mock-exams',
    ]) {
      const schema = document.paths[path].post.requestBody.content['application/json'].schema;
      const targets = schema.properties.subjectQuestionTargets;
      assert.ok(schema.required.includes('subjectQuestionTargets'));
      assert.deepEqual(targets.items.required.sort(), ['count', 'subjectId']);
      assert.equal(targets.items.properties.count.minimum, 1);
      assert.equal(targets.items.properties.count.maximum, 10000);
      const patch =
        document.paths[path + '/{id}'].patch.requestBody.content['application/json'].schema;
      assert.ok(!patch.required?.includes('subjectQuestionTargets'));
    }
    const practice =
      document.paths['/individual/practice'].post.requestBody.content['application/json'].schema;
    assert.ok(practice.required.includes('subjectQuestionTargets'));
    assert.equal(practice.properties.subjectQuestionTargets.items.properties.count.maximum, 100);
  });

  it('marks public operations as unauthenticated and the rest as bearer-protected', () => {
    assert.deepEqual(document.paths['/orgs/{slug}/auth/login'].post.security, []);
    assert.deepEqual(document.paths['/health/live'].get.security, []);
    assert.deepEqual(document.paths['/orgs/{slug}/auth/refresh'].post.security, [
      { refreshCookie: [] },
    ]);
    assert.equal(
      document.paths['/orgs/{slug}/users'].get.security,
      undefined,
      'inherits document security',
    );
  });

  it('passes OpenAPI 3.0 validation', async () => {
    // validate() dereferences in place, so it gets a copy.
    const validated = await SwaggerParser.validate(structuredClone(document));
    assert.ok(Object.keys(validated.paths).length > 0);
  });

  it('serves the spec and the Swagger UI entry point', async () => {
    const spec = await request(app).get(`${prefix}${config.docs.path}/openapi.json`).expect(200);
    assert.equal(spec.body.openapi, '3.0.3');
    assert.ok(spec.body.paths['/orgs/{slug}/auth/login']);

    const ui = await request(app)
      .get(`${prefix}${config.docs.path}/`)
      .expect(200)
      .expect('content-type', /html/);

    assert.match(ui.text, /swagger-ui/i);
  });

  it('executes public operations using the server and paths published by Swagger', async () => {
    const { body } = await request(app)
      .get(`${prefix}${config.docs.path}/openapi.json`)
      .expect(200);
    for (const path of ['/health/live', '/health/info', '/individual/branding']) {
      const operation = body.paths[path].get;
      assert.deepEqual(operation.security, []);
      const response = await request(app)
        .get(body.servers[0].url + path)
        .expect(200);
      assert.ok(operation.responses[response.status]);
      assert.equal(response.body.success, true);
      assert.ok(response.body.data);
    }
  });
});
