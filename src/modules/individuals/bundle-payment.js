import { createHmac, timingSafeEqual } from 'node:crypto';
import process from 'node:process';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { withPlatformScope } from '#modules/organisations/platform-scope.js';
import { BundlePurchase } from './bundle.models.js';

function keys() {
  const {
    RAZORPAY_KEY_ID: key,
    RAZORPAY_KEY_SECRET: secret,
    RAZORPAY_WEBHOOK_SECRET: webhook,
  } = process.env;
  if (!key || !secret || !webhook) throw new ApiError(503, 'Checkout is not configured');
  return { key, secret, webhook };
}

function verifySignature(payload, signature, secret) {
  const expected = createHmac('sha256', secret).update(payload).digest();
  if (
    !/^[a-f0-9]{64}$/i.test(signature ?? '') ||
    !timingSafeEqual(expected, Buffer.from(signature, 'hex'))
  )
    throw ApiError.forbidden('Invalid payment signature');
}

async function gateway(path, body) {
  const { key, secret } = keys();
  const response = await fetch('https://api.razorpay.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  }).catch(() => null);
  if (!response?.ok) throw new ApiError(502, 'Could not reach Razorpay. Please retry.');
  return response.json();
}

export async function checkout(studentId, bundle) {
  const { key } = keys();
  const filter = { studentId, bundleId: bundle._id };
  let purchase = await BundlePurchase.findOne(filter);
  // A previous development preview cannot prevent a subsequent real purchase.
  if (purchase?.simulated) {
    await BundlePurchase.deleteOne({ _id: purchase._id, simulated: true });
    purchase = null;
  }
  if (purchase?.status === 'paid') throw ApiError.conflict('Bundle already purchased');
  if (purchase?.status === 'creating') {
    if (Date.now() - purchase.updatedAt.getTime() < 60000)
      throw ApiError.conflict('Checkout is starting. Please retry shortly.');
    await BundlePurchase.deleteOne({ _id: purchase._id, status: 'creating' });
    purchase = null;
  }
  if (!purchase) {
    try {
      purchase = await BundlePurchase.create({
        ...filter,
        name: bundle.name,
        amountMinor: bundle.amountMinor,
        testIds: bundle.tests.map((t) => t.mockId),
      });
    } catch (error) {
      if (error.code === 11000)
        throw ApiError.conflict('Checkout already started. Refresh and retry.');
      throw error;
    }
    try {
      const order = await gateway('orders', {
        amount: purchase.amountMinor,
        currency: 'INR',
        receipt: String(purchase._id),
      });
      if (!order.id || order.amount !== purchase.amountMinor || order.currency !== 'INR')
        throw new ApiError(502, 'Unexpected Razorpay order');
      purchase.orderId = order.id;
      purchase.status = 'pending';
      await purchase.save();
    } catch (error) {
      await BundlePurchase.deleteOne({ _id: purchase._id, status: 'creating' });
      throw error;
    }
  }
  return {
    key,
    order_id: purchase.orderId,
    amount: purchase.amountMinor,
    currency: 'INR',
    testIds: purchase.testIds,
    description: purchase.name,
  };
}

async function capture(purchase, payment) {
  if (
    payment.status !== 'captured' ||
    payment.order_id !== purchase.orderId ||
    payment.amount !== purchase.amountMinor ||
    payment.currency !== 'INR' ||
    !payment.id
  )
    throw ApiError.conflict('Payment has not been confirmed');
  const result = await BundlePurchase.updateOne(
    { _id: purchase._id, status: 'pending', orderId: payment.order_id },
    { $set: { paymentId: payment.id, status: 'paid', paidAt: new Date() } },
  );
  if (
    !result.matchedCount &&
    !(await BundlePurchase.exists({ _id: purchase._id, status: 'paid', paymentId: payment.id }))
  )
    throw ApiError.conflict('Payment does not match this order');
  return { status: 'paid' };
}

export async function verifyCheckout(studentId, bundleId, body) {
  const purchase = await BundlePurchase.findOne({
    studentId,
    bundleId,
    orderId: body.razorpay_order_id,
  });
  if (!purchase) throw ApiError.notFound('Order not found');
  const id = body.razorpay_payment_id;
  verifySignature(purchase.orderId + '|' + id, body.razorpay_signature, keys().secret);
  if (purchase.status === 'paid' && purchase.paymentId === id) return { status: 'paid' };
  const payment = await gateway('payments/' + encodeURIComponent(id));
  if (payment.id !== id) throw ApiError.conflict('Payment mismatch');
  return capture(purchase, payment);
}

export async function bundleWebhook(req, res) {
  if (!Buffer.isBuffer(req.body)) throw ApiError.badRequest('Expected JSON');
  verifySignature(req.body, req.get('x-razorpay-signature'), keys().webhook);
  const event = JSON.parse(req.body.toString());
  if (['order.paid', 'payment.captured'].includes(event.event)) {
    const payment = event.payload?.payment?.entity;
    if (payment?.order_id)
      await withPlatformScope(async () => {
        const purchase = await BundlePurchase.findOne({ orderId: payment.order_id });
        if (purchase) await capture(purchase, payment);
      });
  }
  return sendSuccess(res, { received: true });
}
