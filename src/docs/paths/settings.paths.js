import { commonErrors, ref, successResponse } from '#docs/components/responses.js';
import { jsonBody } from '#docs/zod-openapi.js';
import { updateQuestionTypesSchema } from '#modules/settings/setting.validation.js';

const TAG = 'Settings';

export const settingPaths = {
  '/settings/question-types': {
    get: {
      tags: [TAG],
      summary: 'Question types available for authoring',
      description: [
        'The four types are fixed because the grader only understands them; admins choose',
        'which are switched on. Readable by anyone who can write questions, so the editor',
        'only offers enabled types.',
      ].join(' '),
      responses: {
        200: successResponse('Current setting.', ref('QuestionTypeSettings')),
        ...commonErrors,
      },
    },
    put: {
      tags: [TAG],
      summary: 'Choose which question types can be created',
      description: [
        'Requires `settings:manage` (admin). At least one type must stay on. Turning a type',
        'off only blocks creating new questions of that type (`QUESTION_TYPE_DISABLED`);',
        'existing questions, edits and published papers are unaffected.',
      ].join(' '),
      requestBody: jsonBody(updateQuestionTypesSchema, {
        example: { enabledTypes: ['mcq_single', 'mcq_multi', 'true_false'] },
      }),
      responses: {
        200: successResponse('Updated setting.', ref('QuestionTypeSettings')),
        400: { $ref: '#/components/responses/BadRequest' },
        ...commonErrors,
      },
    },
  },
};
