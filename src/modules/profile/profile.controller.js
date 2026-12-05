import * as profileService from '#modules/profile/profile.service.js';
import { sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const get = asyncHandler(async (req, res) =>
  sendSuccess(res, await profileService.getProfile(req.user.id)),
);

export const update = asyncHandler(async (req, res) =>
  sendSuccess(res, await profileService.updateProfile(req.user.id, req.body)),
);

export const mySubjects = asyncHandler(async (req, res) =>
  sendSuccess(res, await profileService.listMySubjects(req.user)),
);
