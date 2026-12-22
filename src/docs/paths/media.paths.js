import { commonErrors, ref, successResponse } from '#docs/components/responses.js';
import { queryParams } from '#docs/zod-openapi.js';
import { uploadAuthQuerySchema, uploadQuerySchema } from '#modules/media/media.validation.js';

const TAG = 'Media';

const notConfigured = { 503: { $ref: '#/components/responses/ServiceUnavailable' } };

export const mediaPaths = {
  '/media/status': {
    get: {
      tags: [TAG],
      summary: 'Whether image uploads are available',
      description:
        'Requires `question:write`. `enabled` is false until the S3 bucket and region are configured; the editor then offers text only.',
      responses: {
        200: successResponse('Upload capability.', ref('MediaStatus')),
        ...commonErrors,
      },
    },
  },

  '/media/upload': {
    post: {
      tags: [TAG],
      summary: 'Upload an image to this server',
      description:
        'Uploads use an authenticated organisation route. The server assigns the storage folder and validates the file bytes.',
      parameters: queryParams(uploadQuerySchema, {
        subjectId: 'Subject the image belongs to; teachers must be assigned to it.',
        fileName: 'Original file name, used only to make the stored name readable.',
      }),
      requestBody: {
        required: true,
        content: {
          'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
          'image/*': { schema: { type: 'string', format: 'binary' } },
        },
      },
      responses: {
        201: successResponse('Stored image reference.', ref('Media')),
        400: { $ref: '#/components/responses/BadRequest' },
        413: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
        ...notConfigured,
      },
    },
  },

  '/media/upload-auth': {
    get: {
      tags: [TAG],
      summary: 'Get single-use parameters to upload one image',
      description:
        'Uploads use an authenticated organisation route. The server assigns the storage folder and validates the file bytes.',
      parameters: queryParams(uploadAuthQuerySchema, {
        subjectId: 'Subject the image belongs to; files are stored under its folder.',
      }),
      responses: {
        200: successResponse('Upload parameters.', ref('MediaUploadAuth')),
        ...commonErrors,
        ...notConfigured,
      },
    },
  },
};

function publicMedia(summary, parameters, responses) {
  return {
    get: {
      tags: [TAG],
      summary,
      description: responses[302]
        ? 'Use the stable media URL in an image element. Follow the redirect each time the signed URL expires.'
        : 'Use the URL returned by the upload endpoint as the image source. The response contains image bytes.',
      security: [],
      parameters: parameters.map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string' },
      })),
      responses,
    },
  };
}

export const publicMediaPaths = {
  '/media/files/{organisation}/{folder}/{fileName}': publicMedia(
    'Read an uploaded question image',
    ['organisation', 'folder', 'fileName'],
    {
      200: {
        description: 'Question image bytes.',
        content: { 'image/*': { schema: { type: 'string', format: 'binary' } } },
      },
      404: { description: 'Question image or media path not found.' },
    },
  ),
  ...Object.fromEntries(
    ['logos', 'thumbnails'].map((folder) => [
      `/media/${folder}/{owner}/{fileName}`,
      publicMedia(
        folder === 'logos' ? 'Read an uploaded logo' : 'Read a paper thumbnail',
        ['owner', 'fileName'],
        {
          302: {
            description: 'Redirect to the signed S3 URL, valid for five minutes.',
            headers: { Location: { schema: { type: 'string', format: 'uri' } } },
          },
          404: { description: 'Unrecognized media path.' },
        },
      ),
    ]),
  ),
};
