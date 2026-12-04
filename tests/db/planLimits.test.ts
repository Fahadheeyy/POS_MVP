// CT-PLAN: plan limits and subscription status
// (supabase/migrations/00034_plan_limits_and_subscription_status.sql).
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, ids, type TestDb } from '../helpers/db';
import { checkout, checkoutRequest, inspect, rejects } from './posFlows';

const STARTER = 'c0000000-0000-0000-0000-000000000001'; // 1 outlet, 4 staff
const GROWTH = 'c0000000-0000-0000-0000-000000000002'; // 3 outlets, 15 staff (the fixture's plan)
const PAUSED = /^Billing is paused because this business's subscription has ended\. Ask the owner to renew it\.$/;

describe('CT-PLAN plan limits and subscription status', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
  });
  after(() => base.close());

  async function withDb(fn: (t: TestDb) => Promise<void>) {
    const t = await base.fresh();
    try { await fn(t); } finally { await t.close(); }
  }

  const billing = async (t: TestDb, tenant = ids.tenant) =>
    (await inspect(t, 'SELECT public.tenant_billing_state($1) AS b', [tenant]))[0].b;

  const setSubscription = (t: TestDb, values: { status?: string; end?: string; plan?: string }, tenant = ids.tenant) =>
    inspect(t, `UPDATE public.tenant_subscriptions SET status = coalesce($2, status),
      current_period_end = coalesce($3::timestamptz, current_period_end), plan_id = coalesce($4::uuid, plan_id)
      WHERE tenant_id = $1`, [tenant, values.status ?? null, values.end ?? null, values.plan ?? null]);

  const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  const addOutlet = (t: TestDb, code: string, status = 'active') => inspect(t,
    `INSERT INTO public.outlets (tenant_id, name, code, status, address_line1, city, pincode, phone, email)
     VALUES ($1, $2, $2, $3, 'Road', 'Bengaluru', '560001', '9999999999', 'qa@example.test') RETURNING id`,
    [ids.tenant, code, status]);

  /** A new person with an active membership at `outlet`. */
  async function addStaff(t: TestDb, email: string, outlet: string = ids.outlet) {
    const [profile] = await inspect(t, 'INSERT INTO public.profiles (email, name) VALUES ($1, $1) ON CONFLICT (email) DO UPDATE SET name = excluded.name RETURNING id', [email]);
    await inspect(t, `INSERT INTO public.outlet_memberships (outlet_id, profile_id, role_id, status)
      SELECT $1, $2, id, 'active' FROM public.roles WHERE code = 'cashier' AND tenant_id IS NULL`, [outlet, profile.id]);
    return profile.id as string;
  }

  test('CT-PLAN-01 billing state of the fixture business', () => withDb(async (t) => {
    const state = await billing(t);
    assert.equal(state.state, 'active');
    assert.equal(state.canSell, true);
    assert.equal(state.plan, 'growth');
    assert.equal(state.maxOutlets, 3);
    assert.equal(state.maxUsers, 15);
    assert.equal(state.outlets, 2);
    assert.equal(typeof state.users, 'number');
    // Staff see their own business's state; nobody else can read it directly.
    await t.as('cashier');
    assert.equal((await t.one('public.get_pos_billing($1)', [ids.outlet])).plan, 'growth');
    await rejects(t.one('public.tenant_billing_state($1)', [ids.tenant]), /permission denied/);
    await rejects(t.one('public.get_platform_tenant_billing($1)', [ids.tenant]), /^Platform super admin access required$/, '42501');
    await t.as('admin');
    assert.equal((await t.one('public.get_platform_tenant_billing($1)', [ids.tenantB])).state, 'active');
  }));

  test('CT-PLAN-02 outlet limit counts outlets that are not archived', () => withDb(async (t) => {
    await addOutlet(t, 'QA-3');
    await rejects(addOutlet(t, 'QA-4'), /^The Growth Multi-Branch plan allows 3 outlets\. Archive an outlet or upgrade the plan\.$/);
    // An archived outlet takes no slot, and cannot be reopened while the plan is full.
    const [archived] = await addOutlet(t, 'QA-5', 'archived');
    await rejects(inspect(t, `UPDATE public.outlets SET status = 'active' WHERE id = $1`, [archived.id]), /plan allows 3 outlets/);
    await inspect(t, `UPDATE public.outlets SET status = 'archived' WHERE code = 'QA-3'`);
    await inspect(t, `UPDATE public.outlets SET status = 'temporarily_closed' WHERE id = $1`, [archived.id]);
    assert.equal((await billing(t)).outlets, 3);
  }));

  test('CT-PLAN-03 staff limit counts people, not memberships', () => withDb(async (t) => {
    const before = (await billing(t)).users;
    await setSubscription(t, { plan: STARTER });
    await inspect(t, `UPDATE public.subscription_plans SET max_users = $1 WHERE id = $2`, [before + 1, STARTER]);
    const extra = await addStaff(t, 'seat@example.test');
    await rejects(addStaff(t, 'one-too-many@example.test'),
      new RegExp(`^The Starter QSR plan allows ${before + 1} staff accounts\\. Disable a staff account or upgrade the plan\\.$`));
    // The same person at a second outlet takes no new seat.
    await inspect(t, `INSERT INTO public.outlet_memberships (outlet_id, profile_id, role_id, status)
      SELECT $1, $2, id, 'active' FROM public.roles WHERE code = 'cashier' AND tenant_id IS NULL`, [ids.outlet2, extra]);
    // Disabling someone frees the seat.
    await inspect(t, `UPDATE public.outlet_memberships SET status = 'inactive' WHERE profile_id = $1`, [extra]);
    await addStaff(t, 'one-too-many@example.test');
    assert.equal((await billing(t)).users, before + 1);
  }));

  test('CT-PLAN-04 an invitation is refused when every seat is taken', () => withDb(async (t) => {
    const used = (await billing(t)).users;
    await inspect(t, 'UPDATE public.subscription_plans SET max_users = $1 WHERE id = $2', [used, GROWTH]);
    await t.as('owner');
    await rejects(t.one('public.invite_outlet_staff($1,$2,$3,$4)', [ids.outlet, 'new@example.test', 'New Person', 'cashier']),
      new RegExp(`^The Growth Multi-Branch plan allows ${used} staff accounts`));
    await inspect(t, 'UPDATE public.subscription_plans SET max_users = $1 WHERE id = $2', [used + 1, GROWTH]);
    await t.as('owner');
    assert.match(await t.one('public.invite_outlet_staff($1,$2,$3,$4)', [ids.outlet, 'new@example.test', 'New Person', 'cashier']), /^[0-9a-f-]{36}$/);
  }));

  test('CT-PLAN-05 which subscription states allow sales', () => withDb(async (t) => {
    const cases: Array<[{ status: string; end: string }, string, boolean]> = [
      [{ status: 'active', end: daysFromNow(10) }, 'active', true],
      [{ status: 'past_due', end: daysFromNow(2) }, 'past_due', true],
      [{ status: 'trialing', end: daysFromNow(3) }, 'trial', true],
      [{ status: 'active', end: daysFromNow(-3) }, 'grace', true],
      [{ status: 'past_due', end: daysFromNow(-6) }, 'grace', true],
      [{ status: 'active', end: daysFromNow(-8) }, 'lapsed', false],
      [{ status: 'trialing', end: daysFromNow(-1) }, 'trial_ended', false],
      [{ status: 'suspended', end: daysFromNow(30) }, 'suspended', false],
      [{ status: 'canceled', end: daysFromNow(30) }, 'canceled', false],
    ];
    for (const [values, state, canSell] of cases) {
      await setSubscription(t, values);
      const result = await billing(t);
      assert.deepEqual([result.state, result.canSell], [state, canSell], JSON.stringify(values));
      if (canSell) assert.ok((await checkout(t, 'cashier')).id);
      else await rejects(checkout(t, 'cashier'), PAUSED);
    }
    await inspect(t, 'DELETE FROM public.tenant_subscriptions WHERE tenant_id = $1', [ids.tenant]);
    assert.deepEqual(await billing(t), { state: 'none', canSell: false, outlets: 2, users: (await billing(t)).users });
    await rejects(checkout(t, 'cashier'), PAUSED);
    // Another business is unaffected.
    assert.ok((await checkout(t, 'cashierB', { outlet: ids.outletB, lines: [{ productId: ids.productB }] })).id);
  }));

  test('CT-PLAN-06 a lapsed business keeps its records: retries, refunds and reports', () => withDb(async (t) => {
    const { request, outlet } = await checkoutRequest(t, 'cashier');
    const order = await t.one('public.pos_checkout($1,$2)', [request, outlet]);
    await setSubscription(t, { status: 'suspended' });
    await t.as('cashier');
    assert.equal((await t.one('public.pos_checkout($1,$2)', [request, outlet])).id, order.id, 'a retry still gets its receipt');
    await t.as('manager');
    await t.one('public.pos_refund($1,$2,$3,$4,$5)', [order.id, 'Customer changed mind', null, ids.outlet, false]);
    const [row] = await inspect(t, 'SELECT status FROM public.orders WHERE id = $1', [order.id]);
    assert.equal(row.status, 'refunded');
    await t.as('manager');
    const workspace = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'reports']);
    assert.ok(workspace.orders.length >= 1);
  }));

  test('CT-PLAN-07 the platform admin records a renewal', () => withDb(async (t) => {
    await setSubscription(t, { status: 'past_due', end: daysFromNow(-9) });
    await t.as('owner');
    await rejects(t.one('public.configure_platform_tenant($1,$2,$3,$4)',
      [ids.tenant, 'subscription.updated', { status: 'active', periodEnd: '2099-01-01' }, 'Paid']), /super admin/, '42501');
    await t.as('admin');
    for (const values of [{ status: 'paid', periodEnd: '2027-01-31' }, { status: 'active', periodEnd: '31/01/2027' }, { status: 'active', periodEnd: '2099-01-01' }]) {
      await rejects(t.one('public.configure_platform_tenant($1,$2,$3,$4)', [ids.tenant, 'subscription.updated', values, 'Paid']),
        /^Invalid subscription status or date$/, '22023');
    }
    const lastDay = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    await t.one('public.configure_platform_tenant($1,$2,$3,$4)',
      [ids.tenant, 'subscription.updated', { status: 'active', periodEnd: lastDay }, 'UPI payment received']);
    const [row] = await inspect(t, 'SELECT status, current_period_end FROM public.tenant_subscriptions WHERE tenant_id = $1', [ids.tenant]);
    assert.equal(row.status, 'active');
    // The paid period runs to the end of the last day in India time (18:30 UTC).
    assert.equal(new Date(row.current_period_end).toISOString(), `${lastDay}T18:30:00.000Z`);
    assert.equal((await billing(t)).canSell, true);
    const [audit] = await inspect(t, `SELECT old_values, new_values, metadata FROM public.audit_logs
      WHERE action = 'subscription.updated' AND tenant_id = $1`, [ids.tenant]);
    assert.equal(audit.old_values.status, 'past_due');
    assert.equal(audit.metadata.reason, 'UPI payment received');
    // The admin can read the audit row through the tenant page's policy.
    await t.as('admin');
    const visible = await t.rows(`SELECT 1 FROM public.audit_logs WHERE action = 'subscription.updated'`);
    assert.equal(visible.length, 1);
  }));

  test('CT-PLAN-08 a plan the business has outgrown is refused', () => withDb(async (t) => {
    await t.as('admin');
    await rejects(t.one('public.configure_platform_tenant($1,$2,$3,$4)', [ids.tenant, 'subscription.plan_changed', { plan: 'starter' }, 'Downgrade']),
      /^This business has 2 outlets and \d+ staff accounts; the Starter QSR plan allows 1 and 4\./, '22023');
    await t.one('public.configure_platform_tenant($1,$2,$3,$4)', [ids.tenant, 'subscription.plan_changed', { plan: 'enterprise' }, 'Upgrade']);
    assert.equal((await billing(t)).plan, 'enterprise');
  }));

  test('CT-PLAN-09 editing an outlet in the admin console keeps the billing status', () => withDb(async (t) => {
    await setSubscription(t, { status: 'suspended' });
    await t.as('admin');
    await t.one('public.update_platform_outlet($1,$2)', [ids.outlet, { name: 'Renamed', planTier: 'growth' }]);
    const [row] = await inspect(t, 'SELECT status FROM public.tenant_subscriptions WHERE tenant_id = $1', [ids.tenant]);
    assert.equal(row.status, 'suspended');
  }));

  test('CT-PLAN-10 existing businesses get a plan and 30 days when the migration runs', () => withDb(async (t) => {
    const sql = await readFile(new URL('../../supabase/migrations/00034_plan_limits_and_subscription_status.sql', import.meta.url), 'utf8');
    const start = sql.indexOf('-- Existing businesses (see 7 above).');
    const end = sql.indexOf('-- (end of existing businesses)');
    assert.ok(start > 0 && end > start);
    await inspect(t, 'DELETE FROM public.tenant_subscriptions WHERE tenant_id = $1', [ids.tenantB]);
    await setSubscription(t, { status: 'active', end: daysFromNow(-20) });
    for (const statement of sql.slice(start, end).split(';').map((s) => s.trim()).filter((s) => s.replace(/--.*$/gm, '').trim())) {
      await inspect(t, statement);
    }
    const rows = await inspect(t, `SELECT s.tenant_id, p.code, s.status, s.current_period_end FROM public.tenant_subscriptions s
      JOIN public.subscription_plans p ON p.id = s.plan_id ORDER BY s.tenant_id`);
    const byTenant = Object.fromEntries(rows.map((r: any) => [r.tenant_id, r]));
    // Tenant B (one outlet, few staff) gets the smallest plan that fits it.
    assert.equal(byTenant[ids.tenantB].code, 'starter');
    assert.equal(byTenant[ids.tenantB].status, 'active');
    for (const tenant of [ids.tenant, ids.tenantB]) {
      const days = (new Date(byTenant[tenant].current_period_end).getTime() - Date.now()) / 86_400_000;
      assert.ok(days > 29.9 && days <= 30, `${tenant}: ${days} days`);
    }
    assert.equal(byTenant[ids.tenant].code, 'growth', 'an existing plan is kept');
  }));
});
