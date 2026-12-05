// CT-RZP: Razorpay subscription records and webhook events
// (supabase/migrations/00035_razorpay_subscriptions.sql).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import { checkout, inspect, rejects } from './posFlows';

const SUB = 'sub_TEST1234567890';
const DAY = 86_400;

describe('CT-RZP Razorpay billing', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase();
    await base.as(null);
  });
  after(() => base.close());

  async function withDb(fn: (t: TestDb) => Promise<void>) {
    const t = await base.fresh();
    try { await fn(t); } finally { await t.close(); }
  }

  const nowSec = () => Math.floor(Date.now() / 1000);
  const subscription = async (t: TestDb) =>
    (await inspect(t, `SELECT s.status, s.current_period_end, s.provider_status, p.code AS plan
      FROM public.tenant_subscriptions s JOIN public.subscription_plans p ON p.id = s.plan_id WHERE s.tenant_id = $1`, [ids.tenant]))[0];

  async function link(t: TestDb, sub = SUB) {
    await inspect(t, 'SELECT public.record_razorpay_checkout($1,$2,$3,$4)', [ids.tenant, sub, 'https://rzp.io/i/test', null]);
  }

  async function apply(t: TestDb, event: Record<string, unknown>) {
    const [{ result }] = await inspect(t, 'SELECT public.apply_razorpay_event($1) AS result', [{
      eventId: crypto.randomUUID(), subscriptionId: SUB, createdAt: nowSec(), status: 'active', planCode: null,
      currentEnd: null, chargeAt: null, paymentId: null, amount: null, currency: null, ...event,
    }]);
    return result as string;
  }

  test('CT-RZP-01 only the server (service role) records checkouts and events', () => withDb(async (t) => {
    const [row] = await inspect(t, `SELECT
      has_function_privilege('authenticated', 'public.record_razorpay_checkout(uuid,text,text,uuid)', 'EXECUTE') AS auth_record,
      has_function_privilege('authenticated', 'public.apply_razorpay_event(jsonb)', 'EXECUTE') AS auth_apply,
      has_function_privilege('anon', 'public.apply_razorpay_event(jsonb)', 'EXECUTE') AS anon_apply,
      has_function_privilege('service_role', 'public.apply_razorpay_event(jsonb)', 'EXECUTE') AS service_apply,
      has_function_privilege('service_role', 'public.record_razorpay_checkout(uuid,text,text,uuid)', 'EXECUTE') AS service_record`);
    assert.deepEqual(row, { auth_record: false, auth_apply: false, anon_apply: false, service_apply: true, service_record: true });
    await t.as('owner');
    await rejects(t.one('public.apply_razorpay_event($1)', [{ eventId: 'x' }]), /permission denied/);
    await inspect(t, `INSERT INTO public.billing_events (event_id, provider, event, details) VALUES ('evt_seen', 'razorpay', 'subscription.charged', '{}')`);
    await t.as('owner');
    assert.equal((await t.rows('SELECT * FROM public.billing_events')).length, 0, 'only platform admins read billing events');
    await t.as('admin');
    assert.equal((await t.rows('SELECT * FROM public.billing_events')).length, 1);
    for (const [sub, url] of [['not-a-sub', 'https://rzp.io/i/x'], [SUB, 'http://rzp.io/i/x']]) {
      await rejects(inspect(t, 'SELECT public.record_razorpay_checkout($1,$2,$3,$4)', [ids.tenant, sub, url, null]),
        /^Invalid Razorpay subscription$/, '22023');
    }
  }));

  test('CT-RZP-02 a charge extends the paid period, sets the plan, and is applied once', () => withDb(async (t) => {
    await link(t);
    assert.equal((await subscription(t)).provider_status, 'created');
    const end = nowSec() + 60 * DAY;
    const event = { eventId: 'evt_charge_1', event: 'subscription.charged', currentEnd: end, chargeAt: end,
      planCode: 'enterprise', paymentId: 'pay_1', amount: 799900, currency: 'INR' };
    assert.equal(await apply(t, event), 'applied');
    const after = await subscription(t);
    assert.equal(after.status, 'active');
    assert.equal(after.plan, 'enterprise');
    assert.equal(after.provider_status, 'active');
    assert.equal(new Date(after.current_period_end).getTime() / 1000, end);
    // Razorpay sends duplicates: the same event id changes nothing.
    assert.equal(await apply(t, { ...event, currentEnd: end + 30 * DAY }), 'duplicate');
    assert.equal(new Date((await subscription(t)).current_period_end).getTime() / 1000, end);
    const [stored] = await inspect(t, `SELECT tenant_id, result, details FROM public.billing_events WHERE event_id = 'evt_charge_1'`);
    assert.equal(stored.tenant_id, ids.tenant);
    assert.equal(stored.result, 'applied');
    const [audit] = await inspect(t, `SELECT new_values, metadata FROM public.audit_logs WHERE action = 'subscription.provider_event'`);
    assert.equal(audit.metadata.payment_id, 'pay_1');
    assert.equal(audit.new_values.status, 'active');
  }));

  test('CT-RZP-03 failures, pauses and cancellations', () => withDb(async (t) => {
    await link(t);
    const at = nowSec();
    assert.equal(await apply(t, { event: 'subscription.pending', status: 'pending', createdAt: at }), 'applied');
    assert.equal((await subscription(t)).status, 'past_due');
    assert.equal(await apply(t, { event: 'subscription.halted', status: 'halted', createdAt: at + 1 }), 'applied');
    assert.deepEqual([(await subscription(t)).status, (await subscription(t)).provider_status], ['past_due', 'halted']);
    assert.equal(await apply(t, { event: 'subscription.activated', status: 'active', createdAt: at + 2 }), 'applied');
    assert.equal((await subscription(t)).status, 'active');
    assert.equal(await apply(t, { event: 'subscription.paused', status: 'paused', createdAt: at + 3 }), 'applied');
    assert.equal((await subscription(t)).status, 'suspended');
    assert.equal(await apply(t, { event: 'subscription.resumed', status: 'active', createdAt: at + 4 }), 'applied');
    const periodEnd = (await subscription(t)).current_period_end;
    // A cancellation leaves the paid period to run out.
    assert.equal(await apply(t, { event: 'subscription.cancelled', status: 'cancelled', createdAt: at + 5 }), 'applied');
    const cancelled = await subscription(t);
    assert.deepEqual([cancelled.status, cancelled.provider_status], ['active', 'cancelled']);
    assert.equal(new Date(cancelled.current_period_end).getTime(), new Date(periodEnd).getTime());
  }));

  test('CT-RZP-04 events arriving out of order never undo a later state or shorten the period', () => withDb(async (t) => {
    await link(t);
    const at = nowSec();
    const end = at + 40 * DAY;
    await apply(t, { event: 'subscription.charged', currentEnd: end, chargeAt: end, createdAt: at });
    await apply(t, { event: 'subscription.pending', status: 'pending', createdAt: at + 10 });
    // An older activation delivered late: ignored for status.
    await apply(t, { event: 'subscription.activated', status: 'active', createdAt: at - 10 });
    const state = await subscription(t);
    assert.deepEqual([state.status, state.provider_status], ['past_due', 'pending']);
    // An older charge with an earlier cycle end: the period stays.
    await apply(t, { event: 'subscription.charged', currentEnd: at + 10 * DAY, chargeAt: at + 10 * DAY, createdAt: at - 20 });
    assert.equal(new Date((await subscription(t)).current_period_end).getTime() / 1000, end);
  }));

  test('CT-RZP-05 events for a subscription no business owns are kept but change nothing', () => withDb(async (t) => {
    const before = await subscription(t);
    assert.equal(await apply(t, { eventId: 'evt_stray', event: 'subscription.charged', subscriptionId: 'sub_SOMEONEELSE01',
      currentEnd: nowSec() + 90 * DAY }), 'unknown subscription');
    assert.deepEqual(await subscription(t), before);
    const [row] = await inspect(t, `SELECT result, tenant_id FROM public.billing_events WHERE event_id = 'evt_stray'`);
    assert.deepEqual(row, { result: 'unknown subscription', tenant_id: null });
    await rejects(inspect(t, 'SELECT public.apply_razorpay_event($1)', [{ eventId: 'e', event: 'payment.captured', subscriptionId: SUB, createdAt: 1 }]),
      /^Invalid billing event$/, '22023');
  }));

  test('CT-RZP-06 a lapsed business that pays can sell again', () => withDb(async (t) => {
    await inspect(t, `UPDATE public.tenant_subscriptions SET status = 'past_due', current_period_end = now() - interval '20 days' WHERE tenant_id = $1`, [ids.tenant]);
    await link(t);
    await rejects(checkout(t, 'cashier'), /^Billing is paused/);
    const end = nowSec() + 30 * DAY;
    await apply(t, { event: 'subscription.charged', currentEnd: end, chargeAt: end });
    assert.ok((await checkout(t, 'cashier')).id);
  }));

  test('CT-RZP-07 the owner billing page data', () => withDb(async (t) => {
    await link(t);
    await t.as('owner');
    const billing = await t.one('public.get_owner_billing($1)', [ids.outlet]);
    assert.equal(billing.tenantId, ids.tenant);
    assert.equal(billing.providerStatus, 'created');
    assert.equal(billing.checkoutUrl, 'https://rzp.io/i/test');
    assert.deepEqual(billing.plans.map((plan: any) => plan.code), ['starter', 'growth', 'enterprise']);
    assert.equal(billing.plan, 'growth');
    for (const user of ['cashier', 'manager'] as const) {
      await t.as(user);
      await rejects(t.one('public.get_owner_billing($1)', [ids.outlet]), /^Only the business owner can manage billing$/, '42501');
    }
  }));
});
