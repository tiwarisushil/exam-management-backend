import { jsonBody, queryParams } from '#docs/zod-openapi.js';
import {
  batchCreateSchema,
  batchNameSchema,
  batchRenameSchema,
  batchStudentsSchema,
} from '#modules/batches/batch.validation.js';

const name = queryParams(batchNameSchema);
const success = (description) => ({ description });
const tags = ['Users'];

export const batchPaths = {
  '/batches': {
    get: {
      tags,
      summary: 'List organisation batches and student counts',
      responses: { 200: success('Batch list') },
    },
    post: {
      tags,
      summary: 'Create an organisation batch',
      requestBody: jsonBody(batchCreateSchema),
      responses: { 201: success('Batch created') },
    },
    patch: {
      tags,
      summary: 'Rename a batch and its student and exam references',
      parameters: name,
      requestBody: jsonBody(batchRenameSchema),
      responses: { 200: success('Batch renamed') },
    },
    delete: {
      tags,
      summary: 'Delete a batch with no student or exam references',
      parameters: name,
      responses: { 204: success('Batch deleted') },
    },
  },
  '/batches/students': {
    put: {
      tags,
      summary: 'Assign or unassign selected students in a batch',
      parameters: name,
      requestBody: jsonBody(batchStudentsSchema),
      responses: { 200: success('Batch membership updated') },
    },
  },
};
