/**
 * Razorpay's webhook must get through the WHOLE app, CSRF included.
 *
 * The CSRF check answered every delivery 403: Razorpay is a server and has no
 * token to send. The service tests call PaymentService directly, so none of
 * them saw it (found 2026-12-29, on the live server).
 */

const crypto = require('crypto');
const request = require('supertest');

// An order Razorpay knows, but not one of ours.
jest.mock('razorpay', () => jest.fn().mockImplementation(() => ({ orders: { fetch: async (id) => ({ id, notes: [] }) } })));

const SECRET = 'webhook-secret-for-csrf-test';
const BODY = JSON.stringify({
  event: 'payment.captured',
  payload: { payment: { entity: { id: 'pay_X', order_id: 'order_UNKNOWN', amount: 100 } } },
});
const sign = (body) => crypto.createHmac('sha256', SECRET).update(body).digest('hex');

let app;
const saved = {};

beforeAll(() => {
  const env = {
    JWT_SECRET: process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef',
    MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/test',
    CSRF_ENABLED: 'true',
    RAZORPAY_WEBHOOK_SECRET: SECRET,
    RAZORPAY_KEY_ID: 'rzp_test_csrf',
    RAZORPAY_KEY_SECRET: 'csrf-test-key-secret',
  };
  for (const [key, value] of Object.entries(env)) { saved[key] = process.env[key]; process.env[key] = value; }
  const { bootstrap } = require('../../src/infrastructure/bootstrap');
  const { createApp } = require('../../src/infrastructure/createApp');
  app = createApp(bootstrap().container);
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

const post = (path, signature) => request(app).post(path)
  .set('Content-Type', 'application/json').set('X-Razorpay-Signature', signature).send(BODY);

describe.each(['/api/webhooks/razorpay', '/api/public/payments/razorpay/webhook'])('POST %s', (path) => {
  it('accepts a signed delivery with no CSRF token', async () => {
    const res = await post(path, sign(BODY));
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('No matching order found');
  });

  it('refuses a wrong signature', async () => {
    const res = await post(path, sign('another body'));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.body.error.code).not.toMatch(/CSRF/);
  });
});

it('still refuses any other write without a CSRF token', async () => {
  const res = await post('/api/coaches/login', sign(BODY));
  expect(res.status).toBe(403);
  expect(res.body.error.code).toBe('CSRF_TOKEN_MISSING');
});
