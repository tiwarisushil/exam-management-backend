import { z } from 'zod';
import { bundleInput } from '#modules/individuals/bundle.routes.js';
import { categoryInput } from '#modules/individuals/exam-categories.js';
import { jsonBody, schemaFrom } from '#docs/zod-openapi.js';
import { commonErrors, successResponse } from '#docs/components/responses.js';

const text = { type: 'string' };
const flag = { type: 'boolean' };
const price = { type: 'integer', description: 'Indian paise' };
const object = (properties) => ({ type: 'object', properties });
const array = (items = { type: 'object' }) => ({ type: 'array', items });
const bundle = object({
  id: text,
  name: text,
  description: text,
  thumbnailUrl: text,
  amountMinor: price,
  preview: flag,
  pending: flag,
  categories: array(),
  purchase: { type: 'object' },
  tests: array(
    object({
      mockId: text,
      title: text,
      trial: flag,
      access: text,
      attemptId: text,
      completed: flag,
      durationMinutes: { type: 'number' },
    }),
  ),
});
const paid = object({ status: { type: 'string', enum: ['paid'] }, simulated: flag });
const verify = z.object({
  razorpay_order_id: z.string().regex(/^order_[a-zA-Z0-9]+$/),
  razorpay_payment_id: z.string().regex(/^pay_[a-zA-Z0-9]+$/),
  razorpay_signature: z.string().min(1).max(128),
});

export function addBundles(paths) {
  function add(path, method, summary, description, data, body, status = 200) {
    const item = (paths[path] ??= {});
    const operation = (item[method] = {
      summary,
      description,
      tags: ['Bundles'],
      ...(body && { requestBody: jsonBody(body) }),
      responses: {
        [status]: successResponse(summary, data),
        ...commonErrors,
        400: { $ref: '#/components/responses/BadRequest' },
        404: { $ref: '#/components/responses/NotFound' },
        409: { description: 'Order, payment or resource state conflicts with this request.' },
      },
    });
    return operation;
  }
  add(
    '/individual/catalog',
    'get',
    'Browse the public test catalogue',
    'Show standalone mocks and test series before sign-in. Load the authenticated bundle list to check access.',
    object({ categories: array(), subjects: array(), standalone: array(), series: array() }),
  ).security = [];
  const base = '/individual/bundles';
  add(
    base,
    'get',
    'Browse eligible test bundles',
    'Use tests[].access to show the available action and pending to identify unfinished purchases.',
    array(bundle),
  );
  add(
    base + '/owned',
    'get',
    'List purchased bundles',
    'Includes previously purchased bundles even when removed from the public catalogue.',
    array(bundle),
  );
  add(
    base + '/{id}',
    'get',
    'Open one bundle',
    'Use mockId for enrolment and attemptId to resume. Include the bundle ID when starting a trial.',
    bundle,
  );
  const checkout = add(
    base + '/{id}/checkout',
    'post',
    'Create or resume a Razorpay order',
    'Open Razorpay with the returned order_id, key, amount and currency. For preview bundles only, explicitly send simulate=true to record a simulated purchase.',
    {
      oneOf: [
        object({
          key: text,
          order_id: text,
          amount: price,
          currency: text,
          testIds: array(text),
          description: text,
        }),
        paid,
      ],
    },
    z.object({ simulate: z.boolean().optional() }),
  );
  checkout.requestBody.required = false;
  add(
    base + '/{id}/verify',
    'post',
    'Confirm a bundle payment',
    'Forward the three Razorpay callback fields unchanged. Refresh owned bundles after paid status. A 409 means the order or captured payment could not be confirmed.',
    paid,
    verify,
  );
  const webhook = add(
    base + '/webhook',
    'post',
    'Receive signed Razorpay payment events',
    'Server callback only. Razorpay signs the exact JSON bytes. order.paid and payment.captured can grant access. Acknowledgement alone does not prove ownership.',
    object({ received: flag }),
    z.object({
      event: z.string(),
      payload: z
        .object({
          payment: z.object({
            entity: z.object({
              order_id: z.string(),
              id: z.string(),
              status: z.string(),
              amount: z.number(),
              currency: z.string(),
            }),
          }),
        })
        .optional(),
    }),
  );
  webhook.security = [];
  webhook.parameters = [
    {
      name: 'x-razorpay-signature',
      in: 'header',
      required: true,
      schema: text,
      description: 'Signature supplied by Razorpay for this raw payload.',
    },
  ];
  const admin = '/platform/learning/bundles';
  add(
    admin,
    'get',
    'Load the bundle editor',
    'Use categories and published mocks as choices when editing bundles.',
    object({ categories: array(), bundles: array(), mocks: array() }),
  );
  add(
    admin + '/sales',
    'get',
    'Review bundle sales and trials',
    'Transactions exclude simulations. Stats are keyed by bundle ID and include participants, purchases, revenue in paise and conversions.',
    object({ transactions: array(), stats: { type: 'object' } }),
  );
  for (const create of [true, false]) {
    const suffix = create ? '' : '/{id}',
      method = create ? 'post' : 'patch',
      code = create ? 201 : 200;
    const save = add(
      admin + suffix,
      method,
      create ? 'Create a test bundle' : 'Replace a bundle’s configuration',
      'Send the complete configuration. Publishing requires a trial, a paid test and at least 100 paise. Use each published mock once. To upload an image, send multipart with bundle as JSON text and one thumbnail up to 5 MB.',
      schemaFrom(bundleInput.partial()),
      bundleInput,
      code,
    );
    save.requestBody.content['multipart/form-data'] = {
      schema: {
        ...object({
          bundle: { type: 'string', description: 'Stringify the application/json body.' },
          thumbnail: { type: 'string', format: 'binary' },
        }),
        required: ['bundle', 'thumbnail'],
      },
    };
    add(
      '/platform/learning/exam-categories' + suffix,
      method,
      create ? 'Create an exam category' : 'Update an exam category',
      'Send at least one field. Supplying bundleIds replaces membership. An empty array removes all links.',
      schemaFrom(categoryInput.partial()),
      create ? categoryInput : categoryInput.partial(),
      code,
    );
  }
}
