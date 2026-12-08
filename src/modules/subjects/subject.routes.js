import { Router } from 'express';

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

subjectRouter
  .route('/')
  .get(canRead, validate({ query: listSubjectsQuerySchema }), controller.list)
  .post(canManage, validate({ body: createSubjectSchema }), controller.create);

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
