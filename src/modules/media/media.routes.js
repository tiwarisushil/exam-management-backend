import express, { Router } from 'express';

import { config } from '#config/index.js';
import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import { mediaFiles } from '#modules/media/s3-storage.js';
import * as mediaService from '#modules/media/media.service.js';
import { uploadAuthQuerySchema, uploadQuerySchema } from '#modules/media/media.validation.js';
import { sendCreated, sendSuccess } from '#utils/api-response.js';
import { asyncHandler } from '#utils/async-handler.js';

export const mediaRouter = Router();

/** Stable question image URLs serve S3 images with the API's CORS headers. */
export const mediaFilesRouter = config.media.enabled ? mediaFiles('questions') : null;

mediaRouter.use(authenticate, requirePermissions(PERMISSIONS.QUESTION_WRITE));

mediaRouter.get('/status', (_req, res) => sendSuccess(res, mediaService.getMediaStatus()));

// Single-use upload parameters; request a fresh set for every file.
mediaRouter.get(
  '/upload-auth',
  validate({ query: uploadAuthQuerySchema }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    return sendSuccess(res, mediaService.createUploadAuth(req.query, req.user, req.baseUrl));
  }),
);

// Local driver: the image is the raw request body; its type is verified by magic bytes.
mediaRouter.post(
  '/upload',
  express.raw({ type: () => true, limit: config.media.maxFileBytes }),
  validate({ query: uploadQuerySchema }),
  asyncHandler(async (req, res) =>
    sendCreated(
      res,
      await mediaService.uploadImage(
        req.body,
        { subjectId: req.query.subjectId, fileName: req.query.fileName },
        req.user,
      ),
    ),
  ),
);
