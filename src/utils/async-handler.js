/**
 * Wraps an async route handler so rejected promises reach the error middleware.
 * Express 5 forwards rejections automatically, but wrapping keeps behaviour
 * explicit and independent of the Express version.
 */
export function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
