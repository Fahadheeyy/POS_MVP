// CT-RZP-U: Razorpay helpers and the webhook route logic (lib/billing/razorpay.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  createRazorpaySubscription, eventIdFor, handleRazorpayWebhook, normalizeEvent, razorpayConfig, verifyWebhookSignature,
  type BillingEvent, type RazorpayConfig,
} from '../../lib/billing/razorpay';

// Test-only values; not real Razorpay credentials.
const config: RazorpayConfig = {
  keyId: 'rzp_test_unit', keySecret: 'unit-key-secret', webhookSecret: 'unit-webhook-secret',
  plans: { starter: 'plan_STARTER0000001', growth: 'plan_GROWTH00000001' },
};
const sign = (body: string, secret = config.webhookSecret) => createHmac('sha256', secret).update(body).digest('hex');

function chargedEvent(overrides: Record<string, unknown> = {}) {
  return {
    entity: 'event', account_id: 'acc_1', event: 'subscription.charged', contains: ['subscription', 'payment'], created_at: 1800000000,
    payload: {
      subscription: { entity: { id: 'sub_ABC123456789', plan_id: 'plan_GROWTH00000001', status: 'active',
        current_start: 1800000000, current_end: 1802592000, charge_at: 1802592000, customer_email: 'owner@example.test' } },
      payment: { entity: { id: 'pay_XYZ123', amount: 349900, currency: 'INR', email: 'owner@example.test',
        contact: '+919999999999', vpa: 'owner@upi', card: { last4: '4366' } } },
    },
    ...overrides,
  };
}

test('CT-RZP-U01 configuration needs all three secrets; plan ids are checked', () => {
  assert.equal(razorpayConfig({}), null);
  assert.equal(razorpayConfig({ RAZORPAY_KEY_ID: 'a', RAZORPAY_KEY_SECRET: 'b' }), null);
  const parsed = razorpayConfig({ RAZORPAY_KEY_ID: 'a', RAZORPAY_KEY_SECRET: 'b', RAZORPAY_WEBHOOK_SECRET: 'c',
    RAZORPAY_PLAN_STARTER: 'plan_STARTER0000001', RAZORPAY_PLAN_GROWTH: 'not-a-plan' });
  assert.deepEqual(parsed?.plans, { starter: 'plan_STARTER0000001' });
});

test('CT-RZP-U02 webhook signature', () => {
  const body = JSON.stringify(chargedEvent());
  assert.equal(verifyWebhookSignature(body, sign(body), config.webhookSecret), true);
  assert.equal(verifyWebhookSignature(body + ' ', sign(body), config.webhookSecret), false, 'body changed');
  assert.equal(verifyWebhookSignature(body, sign(body, 'other-secret'), config.webhookSecret), false, 'wrong secret');
  assert.equal(verifyWebhookSignature(body, null, config.webhookSecret), false);
  assert.equal(verifyWebhookSignature(body, 'abc', config.webhookSecret), false);
});

test('CT-RZP-U03 events keep billing fields only, never customer details', () => {
  const event = normalizeEvent(chargedEvent(), 'evt_1', config);
  assert.deepEqual(event, {
    eventId: 'evt_1', event: 'subscription.charged', createdAt: 1800000000, subscriptionId: 'sub_ABC123456789',
    status: 'active', planCode: 'growth', currentEnd: 1802592000, chargeAt: 1802592000,
    paymentId: 'pay_XYZ123', amount: 349900, currency: 'INR',
  });
  assert.doesNotMatch(JSON.stringify(event), /example\.test|9999|upi|4366/);
  assert.equal(normalizeEvent({ ...chargedEvent(), event: 'payment.captured' }, 'evt_2', config), null);
  assert.equal(normalizeEvent({ event: 'subscription.charged', created_at: 1, payload: {} }, 'evt_3', config), null);
  assert.equal(normalizeEvent(chargedEvent({ payload: { subscription: { entity: { id: 'sub_X', plan_id: 'plan_UNKNOWN' } } } }), 'e', config)?.planCode, null);
  assert.equal(eventIdFor('evt_Header1', '{}'), 'evt_Header1');
  assert.match(eventIdFor(null, '{}'), /^body_[0-9a-f]{64}$/);
});

test('CT-RZP-U04 webhook responses', async () => {
  const applied: BillingEvent[] = [];
  const deps = { config, applyEvent: async (event: BillingEvent) => { applied.push(event); return { error: null }; } };
  const post = (body: string, headers: Record<string, string>) =>
    new Request('https://pos.example.test/api/webhooks/razorpay', { method: 'POST', body, headers });
  const body = JSON.stringify(chargedEvent());

  assert.equal((await handleRazorpayWebhook(post(body, {}), { ...deps, config: null })).status, 503);
  assert.equal((await handleRazorpayWebhook(post(body, { 'x-razorpay-signature': sign('x') }), deps)).status, 401);
  assert.equal(applied.length, 0, 'nothing applied without a valid signature');
  assert.equal((await handleRazorpayWebhook(post('not json', { 'x-razorpay-signature': sign('not json') }), deps)).status, 400);
  const other = JSON.stringify({ ...chargedEvent(), event: 'payment.captured' });
  assert.equal((await handleRazorpayWebhook(post(other, { 'x-razorpay-signature': sign(other) }), deps)).status, 200);
  assert.equal(applied.length, 0, 'other events are acknowledged and ignored');

  const ok = await handleRazorpayWebhook(post(body, { 'x-razorpay-signature': sign(body), 'x-razorpay-event-id': 'evt_42' }), deps);
  assert.equal(ok.status, 200);
  assert.equal(applied[0].eventId, 'evt_42');

  const failing = { config, applyEvent: async () => ({ error: new Error('db down') }) };
  assert.equal((await handleRazorpayWebhook(post(body, { 'x-razorpay-signature': sign(body) }), failing)).status, 500, 'Razorpay retries');
});

test('CT-RZP-U05 creating a subscription', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: 'sub_NEW123456789', status: 'created', short_url: 'https://rzp.io/i/abc' }), { status: 200 });
  }) as unknown as typeof fetch;
  const now = new Date('2027-01-01T00:00:00Z');

  const created = await createRazorpaySubscription(config, { plan: 'growth', tenantId: 'tenant-1', paidUntil: null, now }, fetcher);
  assert.deepEqual(created, { id: 'sub_NEW123456789', shortUrl: 'https://rzp.io/i/abc' });
  assert.equal(calls[0].url, 'https://api.razorpay.com/v1/subscriptions');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization,
    'Basic ' + Buffer.from('rzp_test_unit:unit-key-secret').toString('base64'));
  assert.deepEqual(JSON.parse(calls[0].init.body as string),
    { plan_id: 'plan_GROWTH00000001', total_count: 120, customer_notify: true, notes: { tenant_id: 'tenant-1' } });

  // Paid until 20 days from now: the first charge waits for it.
  const paidUntil = new Date('2027-01-21T18:30:00Z');
  await createRazorpaySubscription(config, { plan: 'growth', tenantId: 'tenant-1', paidUntil, now }, fetcher);
  assert.equal(JSON.parse(calls[1].init.body as string).start_at, Math.floor(paidUntil.getTime() / 1000));

  await assert.rejects(createRazorpaySubscription(config, { plan: 'enterprise', tenantId: 't', paidUntil: null, now }, fetcher),
    /not available for online payment/);
  const refusing = (async () => new Response(JSON.stringify({ error: { description: 'bad' } }), { status: 400 })) as unknown as typeof fetch;
  await assert.rejects(createRazorpaySubscription(config, { plan: 'growth', tenantId: 't', paidUntil: null, now }, refusing),
    /Razorpay could not start the subscription/);
});
