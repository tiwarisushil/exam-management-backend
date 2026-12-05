import { z } from 'zod';

/**
 * Bridges validation and documentation: request bodies, query strings and path
 * parameters are generated from the same Zod schemas the routes validate with,
 * so the spec cannot drift from the implementation.
 */
const CONVERT_OPTIONS = Object.freeze({
  target: 'openapi-3.0',
  io: 'input',
  unrepresentable: 'any',
  cycles: 'ref',
  reused: 'inline',
});

export function schemaFrom(zodSchema) {
  return z.toJSONSchema(zodSchema, CONVERT_OPTIONS);
}

export function jsonBody(zodSchema, { description, example, required = true } = {}) {
  return {
    required,
    ...(description ? { description } : {}),
    content: {
      'application/json': {
        schema: schemaFrom(zodSchema),
        ...(example ? { example } : {}),
      },
    },
  };
}

/** Expands an object schema into one OpenAPI query parameter per property. */
export function queryParams(zodSchema, descriptions = {}) {
  return toParameters(zodSchema, 'query', descriptions);
}

/** Path parameters are always required, whatever the schema says. */
export function pathParams(zodSchema, descriptions = {}) {
  return toParameters(zodSchema, 'path', descriptions).map((parameter) => ({
    ...parameter,
    required: true,
  }));
}

function toParameters(zodSchema, location, descriptions) {
  const { properties = {}, required = [] } = schemaFrom(zodSchema);

  return Object.entries(properties).map(([name, schema]) => ({
    name,
    in: location,
    required: required.includes(name),
    schema,
    ...(descriptions[name] ? { description: descriptions[name] } : {}),
  }));
}
