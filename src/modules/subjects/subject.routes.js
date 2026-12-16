import express, { Router } from 'express';

import { config } from '#config/index.js';
import { ApiError } from '#utils/api-error.js';
import { PERMISSIONS } from '#config/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermissions } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from '#modules/subjects/subject.controller.js';
import {
  createSubjectSchema,
  idParamSchema,
  listSubjectsQuerySchema,
  setSubjectTeachersSchema,
  updateSubjectSchema,
} from '#modules/subjects/subject.validation.js';

export const subjectRouter = Router();

const canRead = requirePermissions(PERMISSIONS.SUBJECT_READ);
const canManage = requirePermissions(PERMISSIONS.SUBJECT_MANAGE);

subjectRouter.use(authenticate);

const maxBytes = config.media.thumbnails.maxFileBytes;
const parseSubject = [
  express.raw({ type: 'multipart/form-data', limit: maxBytes + 16384 }),
  async (req, _res, next) => {
    if (!req.is('multipart/form-data')) return next();
    let fields;
    try {
      fields = await new Response(req.body, {
        headers: { 'Content-Type': req.get('Content-Type') },
      }).formData();
    } catch {
      throw ApiError.badRequest('Invalid subject form');
    }
    const file = fields.get('thumbnail');
    if (!file?.size || file.size > maxBytes) {
      throw ApiError.badRequest('Choose a non-empty thumbnail up to 5 MB');
    }
    req.subjectThumbnail = Buffer.from(await file.arrayBuffer());
    fields.delete('thumbnail');
    req.body = Object.fromEntries(fields);
    next();
  },
];

subjectRouter
  .route('/')
  .get(canRead, validate({ query: listSubjectsQuerySchema }), controller.list)
  .post(canManage, parseSubject, validate({ body: createSubjectSchema }), controller.create);

subjectRouter
  .get(
    '/suggestions',
    canManage,
    validate({ query: listSubjectsQuerySchema }),
    controller.suggestions,
  )
  .post('/:id/membership', canManage, validate({ params: idParamSchema }), controller.join);

subjectRouter
  .route('/:id')
  .get(canRead, validate({ params: idParamSchema }), controller.getById)
  .patch(
    canManage,
    parseSubject,
    validate({ params: idParamSchema, body: updateSubjectSchema }),
    controller.update,
  )
  .delete(canManage, validate({ params: idParamSchema }), controller.remove);

subjectRouter
  .route('/:id/teachers')
  .get(canManage, validate({ params: idParamSchema }), controller.teachers)
  .put(
    canManage,
    validate({ params: idParamSchema, body: setSubjectTeachersSchema }),
    controller.setTeachers,
  );
