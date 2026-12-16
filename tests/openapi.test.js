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
        const path = normalize(`${mount}${layer.route.path}`);
        for (const method of Object.keys(layer.route.methods)) {
          if (method !== '_all') operations.push(`${method.toUpperCase()} ${path}`);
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

  it('gives every operation a tag, a summary and a success response', () => {
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        const label = `${method.toUpperCase()} ${path}`;

        assert.ok(operation.summary, `${label} needs a summary`);
        assert.ok(operation.tags?.length, `${label} needs a tag`);

        const declaredTags = new Set(document.tags.map((tag) => tag.name));
        for (const tag of operation.tags) {
          assert.ok(declaredTags.has(tag), `${label} uses undeclared tag ${tag}`);
        }

        const codes = Object.keys(operation.responses ?? {});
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
});
