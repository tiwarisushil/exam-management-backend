import { ApiError } from '#utils/api-error.js';

const TARGETS = ['body', 'query', 'params'];

/**
 * Validates and replaces req.body / req.query / req.params with parsed output,
 * so handlers only ever see coerced, trusted data.
 *
 * validate({ body: schema, query: schema, params: schema })
 */
export function validate(schemas) {
  return function validateRequest(req, _res, next) {
    const issues = [];

    for (const target of TARGETS) {
      const schema = schemas[target];
      if (!schema) continue;

      const result = schema.safeParse(req[target]);
      if (result.success) {
        // req.query is a getter in Express 5; define instead of assign.
        Object.defineProperty(req, target, {
          value: result.data,
          writable: true,
          configurable: true,
          enumerable: true,
        });
        continue;
      }

      for (const issue of result.error.issues) {
        issues.push({
          field: [target, ...issue.path].join('.'),
          message: issue.message,
          code: issue.code,
        });
      }
    }

    if (issues.length > 0) {
      return next(ApiError.unprocessable('Request validation failed', { details: issues }));
    }

    return next();
  };
}
