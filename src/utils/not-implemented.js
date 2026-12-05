import { StatusCodes } from 'http-status-codes';

import { ApiError } from '#utils/api-error.js';

/**
 * Placeholder for routes whose contract is agreed (planning-and-docs/05) but
 * whose implementation lands in a later roadmap phase. Returns 501 so the
 * route surface is testable without pretending to work.
 */
export function notImplemented(feature) {
  return new ApiError(StatusCodes.NOT_IMPLEMENTED, `${feature} is not implemented yet`, {
    code: 'NOT_IMPLEMENTED',
  });
}
