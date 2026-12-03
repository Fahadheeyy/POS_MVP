// CT-WSP: get_register_workspace (views, date windows, staff list, Wi-Fi password).
// CT-SES: get_pos_session, get_pos_outlets, has_permission, get_user_tenant_ids, get_user_outlet_ids.
// "Today" is the Asia/Kolkata date; date windows are tested by backdating rows as the database owner.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';
import { cartLine, createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';

const DAY_START = "(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')";

async function rejects(promise: Promise<unknown>, message: RegExp, code?: string) {
  await assert.rejects(promise, (error: any) => {
    assert.match(error.message, message);
    if (code) assert.equal(error.code, code);
    return true;
  });
}

/** One paid takeaway sale of a single whole-rupee product. Leaves the session as the database owner. */
async function makeSale(t: TestDb, user: UserKey = 'cashier', outlet: string = ids.outlet) {
  await t.as(user);
  const ws = await t.one('public.get_register_workspace($1,$2)', [outlet, 'counter']);
  const product = ws.products.find((p: any) => p.isAvailable && Number.isInteger(p.price) && p.price > 0 && !p.addOnGroupIds.length);
  const totals = calculateCheckoutTotals([cartLine(product, 1)] as any, 0, ws.settings, ws.settings.stateCode);
  const order = await t.one('public.pos_checkout($1,$2)', [{
    id: crypto.randomUUID(), orderType: 'takeaway', paymentMode: 'cash', discountPercent: 0,
    expectedTotal: totals.grandTotal, cashTendered: totals.grandTotal,
    items: [{ productId: product.id, quantity: 1, addOns: [] }],
  }, outlet]);
  await t.as(null);
  const ticketId = await t.one('(SELECT id FROM public.kds_tickets WHERE order_id = $1)', [order.id]);
  return { orderId: order.id as string, ticketId: ticketId as string };
}

/** Move an order (and its ticket) to DAY_START + offset, e.g. '-1 minute' is the last minute of yesterday (IST). */
async function backdate(t: TestDb, orderId: string, offset: string) {
  await t.as(null);
  await t.rows(`UPDATE public.orders SET created_at = ${DAY_START} + $2::interval WHERE id = $1`, [orderId, offset]);
  await t.rows(`UPDATE public.kds_tickets SET created_at = ${DAY_START} + $2::interval WHERE order_id = $1`, [orderId, offset]);
}

async function ticket(t: TestDb, ticketId: string, action: string, value: string | null = null) {
  await t.as('kitchen');
  await t.one('public.pos_ticket($1,$2,$3,$4)', [ticketId, action, value, ids.outlet]);
  await t.as(null);
}

async function workspace(t: TestDb, user: UserKey, view: string, outlet: string = ids.outlet) {
  await t.as(user);
  const ws = await t.one('public.get_register_workspace($1,$2)', [outlet, view]);
  await t.as(null);
  return ws;
}

const orderIds = (ws: any) => new Set<string>(ws.orders.map((o: any) => o.id));
const ticketIds = (ws: any) => new Set<string>(ws.tickets.map((k: any) => k.id));

async function session(t: TestDb, user: UserKey, outlet: string | null = null) {
  await t.as(user);
  const value = await t.one('public.get_pos_session($1)', [outlet]);
  await t.as(null);
  return value;
}

async function permissionId(t: TestDb, code: string) {
  return t.one('(SELECT id FROM public.permissions WHERE code = $1)', [code]);
}

async function override(t: TestDb, profile: string, outlet: string, code: string, granted: boolean) {
  await t.as(null);
  await t.rows(
    `INSERT INTO public.user_permission_overrides (outlet_membership_id, permission_id, granted)
     SELECT m.id, $3, $4 FROM public.outlet_memberships m WHERE m.profile_id = $1 AND m.outlet_id = $2`,
    [profile, outlet, await permissionId(t, code), granted],
  );
}

describe('CT-WSP get_register_workspace', () => {
  let base: TestDb;
  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
  });
  after(() => base.close());

  test('CT-WSP-01 counter view: orders created today (IST), plus any refunded today', async () => {
    const t = await base.fresh();
    try {
      const today = await makeSale(t);
      const startOfToday = await makeSale(t);
      const yesterday = await makeSale(t);
      const refundedToday = await makeSale(t);
      const refundedYesterday = await makeSale(t);
      await backdate(t, startOfToday.orderId, '0');
      await backdate(t, yesterday.orderId, '-1 minute');
      for (const sale of [refundedToday, refundedYesterday]) {
        await backdate(t, sale.orderId, '-2 days');
        await t.as('manager');
        await t.one('public.pos_refund($1,$2,$3,$4)', [sale.orderId, 'Customer changed mind', null, ids.outlet]);
      }
      await t.as(null);
      await t.rows(`UPDATE public.orders SET cancelled_at = ${DAY_START} - interval '1 hour' WHERE id = $1`, [refundedYesterday.orderId]);

      for (const user of ['cashier', 'manager'] as const) {
        const seen = orderIds(await workspace(t, user, 'counter'));
        assert.ok(seen.has(today.orderId), `${user}: today's order`);
        assert.ok(seen.has(startOfToday.orderId), `${user}: order at 00:00 IST today`);
        assert.ok(seen.has(refundedToday.orderId), `${user}: old order refunded today`);
        assert.ok(!seen.has(yesterday.orderId), `${user}: order at 23:59 IST yesterday`);
        assert.ok(!seen.has(refundedYesterday.orderId), `${user}: order refunded yesterday`);
        assert.equal(seen.size, 3);
      }
    } finally { await t.close(); }
  });

  test('CT-WSP-02 owner view: the last 30 days', async () => {
    const t = await base.fresh();
    try {
      const today = await makeSale(t);
      const days29 = await makeSale(t);
      const days31 = await makeSale(t);
      await backdate(t, days29.orderId, '-29 days');
      await backdate(t, days31.orderId, '-31 days');
      for (const user of ['owner', 'manager'] as const) {
        const seen = orderIds(await workspace(t, user, 'owner'));
        assert.ok(seen.has(today.orderId), `${user}: today`);
        assert.ok(seen.has(days29.orderId), `${user}: 29 days ago`);
        assert.ok(!seen.has(days31.orderId), `${user}: 31 days ago`);
      }
    } finally { await t.close(); }
  });

  // The window is today plus 30 whole IST days before it (31 calendar days), not a rolling 30x24 h.
  test('CT-WSP-02b (pins current behaviour) owner window starts at 00:00 IST 30 days before today', async () => {
    const t = await base.fresh();
    try {
      const inside = await makeSale(t);
      const outside = await makeSale(t);
      await backdate(t, inside.orderId, '-30 days');
      await backdate(t, outside.orderId, '-30 days -1 minute');
      const seen = orderIds(await workspace(t, 'owner', 'owner'));
      assert.ok(seen.has(inside.orderId));
      assert.ok(!seen.has(outside.orderId));
    } finally { await t.close(); }
  });

  test('CT-WSP-03 reports view: all orders', async () => {
    const t = await base.fresh();
    try {
      const sales = [await makeSale(t), await makeSale(t), await makeSale(t)];
      await backdate(t, sales[1].orderId, '-45 days');
      await backdate(t, sales[2].orderId, '-800 days');
      const seen = orderIds(await workspace(t, 'owner', 'reports'));
      for (const sale of sales) assert.ok(seen.has(sale.orderId));
      const total = await t.one("(SELECT count(*)::int FROM public.orders WHERE outlet_id = $1 AND pos_snapshot IS NOT NULL)", [ids.outlet]);
      assert.equal(seen.size, total);
    } finally { await t.close(); }
  });

  test("CT-WSP-04 kitchen view: yesterday's order is included while still preparing or ready", async () => {
    const t = await base.fresh();
    try {
      const preparing = await makeSale(t);
      const ready = await makeSale(t);
      const completed = await makeSale(t);
      await ticket(t, ready.ticketId, 'advance');
      await ticket(t, ready.ticketId, 'advance');
      for (let i = 0; i < 3; i++) await ticket(t, completed.ticketId, 'advance');
      assert.equal(await t.one('(SELECT status FROM public.orders WHERE id = $1)', [ready.orderId]), 'ready');
      assert.equal(await t.one('(SELECT status FROM public.orders WHERE id = $1)', [completed.orderId]), 'completed');
      for (const sale of [preparing, ready, completed]) await backdate(t, sale.orderId, '-1 day');

      const kitchen = orderIds(await workspace(t, 'kitchen', 'kitchen'));
      assert.ok(kitchen.has(preparing.orderId), 'preparing');
      assert.ok(kitchen.has(ready.orderId), 'ready');
      assert.ok(!kitchen.has(completed.orderId), 'completed');
      const counter = orderIds(await workspace(t, 'manager', 'counter'));
      assert.ok(!counter.has(preparing.orderId), 'the counter view does not carry them over');
    } finally { await t.close(); }
  });

  test('CT-WSP-05 staff list only with staff.manage; PIN always empty', async () => {
    const t = await base.fresh();
    try {
      assert.ok(await t.one('(SELECT count(*)::int FROM public.staff_pins WHERE outlet_id = $1)', [ids.outlet]) > 0);
      for (const user of ['owner', 'manager'] as const) {
        const { users } = await workspace(t, user, 'counter');
        assert.equal(users.length, 5, `${user} sees the outlet's staff`);
        for (const u of users) assert.equal(u.pin, '', `${user}: pin of ${u.name}`);
      }
      for (const [user, view] of [['cashier', 'counter'], ['kitchen', 'kitchen']] as const) {
        assert.deepEqual((await workspace(t, user, view)).users, [], user);
      }
      await override(t, ids.profile.cashier, ids.outlet, 'staff.manage', true);
      const { users } = await workspace(t, 'cashier', 'counter');
      assert.equal(users.length, 5, 'an override granting staff.manage shows the list');
      await override(t, ids.profile.manager, ids.outlet, 'staff.manage', false);
      assert.deepEqual((await workspace(t, 'manager', 'counter')).users, [], 'an override revoking staff.manage hides it');
    } finally { await t.close(); }
  });

  test('CT-WSP-06 wifiPassword hidden unless settings.manage or Wi-Fi printing is on', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ wifiPassword: 'guest-secret', showWifiOnReceipt: false }, ids.outlet]);
      for (const [user, view] of [['owner', 'counter'], ['manager', 'counter']] as const) {
        assert.equal((await workspace(t, user, view)).settings.wifiPassword, 'guest-secret', user);
      }
      for (const [user, view] of [['cashier', 'counter'], ['kitchen', 'kitchen']] as const) {
        assert.ok(!('wifiPassword' in (await workspace(t, user, view)).settings), user);
      }
      await t.as('owner');
      await t.one('public.update_pos_preferences($1,$2)', [{ showWifiOnReceipt: true }, ids.outlet]);
      for (const [user, view] of [['cashier', 'counter'], ['kitchen', 'kitchen']] as const) {
        assert.equal((await workspace(t, user, view)).settings.wifiPassword, 'guest-secret', `${user} with Wi-Fi printing on`);
      }
    } finally { await t.close(); }
  });

  test('CT-WSP-07 unknown view', async () => {
    const t = await base.fresh();
    try {
      await t.as('owner');
      for (const view of ['admin', 'COUNTER', '', null]) {
        await rejects(t.one('public.get_register_workspace($1,$2)', [ids.outlet, view]), /Unknown workspace/);
      }
    } finally { await t.close(); }
  });

  test('CT-WSP-08 cashier asks for the owner or reports view', async () => {
    const t = await base.fresh();
    try {
      for (const user of ['cashier', 'kitchen'] as const) {
        await t.as(user);
        for (const view of ['owner', 'reports']) {
          await rejects(t.one('public.get_register_workspace($1,$2)', [ids.outlet, view]), /Reporting permission required/, '42501');
        }
      }
    } finally { await t.close(); }
  });

  test('CT-WSP-09 outlet the caller does not belong to', async () => {
    const t = await base.fresh();
    try {
      const cases: [UserKey, string][] = [
        ['kitchen', ids.outlet2], ['owner', ids.outlet2], ['cashier', ids.outletB], ['ownerB', ids.outlet], ['stranger', ids.outlet],
      ];
      for (const [user, outlet] of cases) {
        await t.as(user);
        await rejects(t.one('public.get_register_workspace($1,$2)', [outlet, 'counter']), /Active outlet access required/, '42501');
      }
    } finally { await t.close(); }
  });

  test('CT-WSP-10 bumped tickets: only those completed today', async () => {
    const t = await base.fresh();
    try {
      const bumpedToday = await makeSale(t);
      const bumpedYesterday = await makeSale(t);
      const open = await makeSale(t);
      for (const sale of [bumpedToday, bumpedYesterday]) for (let i = 0; i < 3; i++) await ticket(t, sale.ticketId, 'advance');
      await backdate(t, bumpedYesterday.orderId, '-1 day');
      await backdate(t, open.orderId, '-1 day');
      await t.rows(`UPDATE public.kds_tickets SET completed_at = ${DAY_START} - interval '1 minute' WHERE id = $1`, [bumpedYesterday.ticketId]);

      for (const [user, view] of [['kitchen', 'kitchen'], ['cashier', 'counter'], ['owner', 'owner']] as const) {
        const seen = ticketIds(await workspace(t, user, view));
        assert.ok(seen.has(bumpedToday.ticketId), `${view}: bumped today`);
        assert.ok(!seen.has(bumpedYesterday.ticketId), `${view}: bumped yesterday`);
        assert.ok(seen.has(open.ticketId), `${view}: yesterday's ticket still open`);
      }
      assert.ok(ticketIds(await workspace(t, 'owner', 'reports')).has(bumpedYesterday.ticketId), 'reports keep every ticket');
    } finally { await t.close(); }
  });
});

describe('CT-SES get_pos_session and the permission helpers', () => {
  let base: TestDb;
  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
  });
  after(() => base.close());

  test('CT-SES-01 inactive profile, inactive membership, inactive outlet, suspended tenant: null', async () => {
    // [label, sql, params, whole outlet affected (so the kitchen user loses it too)]
    const cases: [string, string, unknown[], boolean][] = [
      ['inactive profile', 'UPDATE public.profiles SET is_active = false WHERE id = $1', [ids.profile.cashier], false],
      ['inactive membership', 'UPDATE public.outlet_memberships SET status = $2 WHERE profile_id = $1 AND outlet_id = $3', [ids.profile.cashier, 'inactive', ids.outlet], false],
      ['invited membership', 'UPDATE public.outlet_memberships SET status = $2 WHERE profile_id = $1 AND outlet_id = $3', [ids.profile.cashier, 'invited', ids.outlet], false],
      ['temporarily closed outlet', 'UPDATE public.outlets SET status = $1 WHERE id = $2', ['temporarily_closed', ids.outlet], true],
      ['archived outlet', 'UPDATE public.outlets SET status = $1 WHERE id = $2', ['archived', ids.outlet], true],
      ['suspended tenant', 'UPDATE public.tenants SET status = $1 WHERE id = $2', ['suspended', ids.tenant], true],
      ['archived tenant', 'UPDATE public.tenants SET status = $1 WHERE id = $2', ['archived', ids.tenant], true],
    ];
    for (const [label, sql, params, wholeOutlet] of cases) {
      const t = await base.fresh();
      try {
        assert.notEqual(await session(t, 'cashier', ids.outlet), null, `${label}: control`);
        await t.rows(sql, params);
        assert.equal(await session(t, 'cashier', ids.outlet), null, label);
        assert.equal((await session(t, 'kitchen', ids.outlet)) === null, wholeOutlet, `${label}: kitchen`);
        if (label === 'inactive profile') assert.equal(await session(t, 'cashier'), null, `${label}: no outlet at all`);
      } finally { await t.close(); }
    }
  });

  test('CT-SES-02 an override grants a permission the role lacks', async () => {
    const t = await base.fresh();
    try {
      assert.ok(!(await session(t, 'cashier', ids.outlet)).effectivePermissions.includes('reports.view'));
      await override(t, ids.profile.cashier, ids.outlet, 'reports.view', true);
      assert.ok((await session(t, 'cashier', ids.outlet)).effectivePermissions.includes('reports.view'));
      assert.ok(!(await session(t, 'cashier', ids.outlet2)).effectivePermissions.includes('reports.view'), 'scoped to that membership');
      await t.as('cashier');
      assert.equal(await t.one('public.has_permission($1,$2)', [ids.outlet, 'reports.view']), true);
      assert.ok(await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'reports']));
    } finally { await t.close(); }
  });

  test('CT-SES-03 an override revokes a permission the role has', async () => {
    const t = await base.fresh();
    try {
      assert.ok((await session(t, 'manager', ids.outlet)).effectivePermissions.includes('orders.refund'));
      await override(t, ids.profile.manager, ids.outlet, 'orders.refund', false);
      const perms = (await session(t, 'manager', ids.outlet)).effectivePermissions;
      assert.ok(!perms.includes('orders.refund'));
      assert.equal(perms.length, 12);
      await t.as('manager');
      assert.equal(await t.one('public.has_permission($1,$2)', [ids.outlet, 'orders.refund']), false);
      await rejects(t.one('public.pos_refund($1,$2,$3,$4)', [crypto.randomUUID(), 'x', null, ids.outlet]), /Refund approval requires/, '42501');
    } finally { await t.close(); }
  });

  test('CT-SES-04 two memberships: primary first, the other reachable by ID', async () => {
    const t = await base.fresh();
    try {
      assert.equal((await session(t, 'cashier')).outletId, ids.outlet);
      assert.equal((await session(t, 'cashier', ids.outlet2)).outletId, ids.outlet2);
      await t.as('cashier');
      const outlets = await t.one('public.get_pos_outlets()');
      assert.deepEqual(outlets.map((o: any) => o.id).sort(), [ids.outlet, ids.outlet2].sort());
      // Swap which membership is primary: the default follows.
      await t.as(null);
      await t.rows('UPDATE public.outlet_memberships SET is_primary = (outlet_id = $2) WHERE profile_id = $1', [ids.profile.cashier, ids.outlet2]);
      assert.equal((await session(t, 'cashier')).outletId, ids.outlet2);
      // Not a member of tenant B's outlet.
      assert.equal(await session(t, 'cashier', ids.outletB), null);
    } finally { await t.close(); }
  });

  test('CT-SES-05 super admin with no membership: owner role, all 15 permissions, any active outlet', async () => {
    const t = await base.fresh();
    try {
      const all = (await t.rows('SELECT code FROM public.permissions ORDER BY code')).map((r) => r.code);
      assert.equal(all.length, 15);
      for (const outlet of [null, ids.outlet, ids.outlet2, ids.outletB]) {
        const s = await session(t, 'admin', outlet);
        assert.ok(s, `outlet ${outlet}`);
        if (outlet) assert.equal(s.outletId, outlet);
        assert.equal(s.role, 'owner');
        assert.deepEqual([...s.effectivePermissions].sort(), all);
      }
      await t.as('admin');
      const outlets = (await t.one('public.get_pos_outlets()')).map((o: any) => o.id).sort();
      assert.deepEqual(outlets, [ids.outlet, ids.outlet2, ids.outletB].sort());
      // Not an active outlet: no session.
      await t.as(null);
      await t.rows("UPDATE public.outlets SET status = 'temporarily_closed' WHERE id = $1", [ids.outlet2]);
      assert.equal(await session(t, 'admin', ids.outlet2), null);
    } finally { await t.close(); }
  });

  // A suspended tenant stays reachable for the super admin (only 'archived' is excluded).
  test('CT-SES-06 super admin, archived tenant: null', async () => {
    const t = await base.fresh();
    try {
      await t.rows("UPDATE public.tenants SET status = 'archived' WHERE id = $1", [ids.tenantB]);
      assert.equal(await session(t, 'admin', ids.outletB), null);
      await t.as('admin');
      assert.ok(!(await t.one('public.get_pos_outlets()')).some((o: any) => o.id === ids.outletB));
      await t.as(null);
      await t.rows("UPDATE public.tenants SET status = 'suspended' WHERE id = $1", [ids.tenantB]);
      assert.equal((await session(t, 'admin', ids.outletB)).outletId, ids.outletB, 'suspended tenant is still reachable');
    } finally { await t.close(); }
  });

  test('CT-SES-07 deactivated super admin: no fallback', async () => {
    for (const sql of [
      "UPDATE public.platform_admins SET status = 'suspended' WHERE user_id = $1",
      'UPDATE public.platform_admins SET is_super_admin = false WHERE user_id = $1',
      'DELETE FROM public.platform_admins WHERE user_id = $1',
    ]) {
      const t = await base.fresh();
      try {
        await t.rows(sql, [ids.user.admin]);
        assert.equal(await session(t, 'admin'), null, sql);
        assert.equal(await session(t, 'admin', ids.outlet), null, sql);
        await t.as('admin');
        assert.deepEqual(await t.one('public.get_pos_outlets()'), [], sql);
        assert.equal(await t.one('public.has_permission($1,$2)', [ids.outlet, 'pos.access']), false, sql);
      } finally { await t.close(); }
    }
  });

  async function assertHelpersAgree(t: TestDb, user: UserKey, label: string) {
    const permissions = (await t.rows('SELECT code FROM public.permissions ORDER BY code')).map((r) => r.code as string);
    const outlets = [ids.outlet, ids.outlet2, ids.outletB];
    const sessions = new Map<string, any>();
    for (const outlet of outlets) sessions.set(outlet, await session(t, user, outlet));
    await t.as(user);
    for (const outlet of outlets) {
      const granted = new Set<string>(sessions.get(outlet)?.effectivePermissions ?? []);
      for (const code of permissions) {
        assert.equal(await t.one('public.has_permission($1,$2)', [outlet, code]), granted.has(code), `${label}: ${user} ${code} at ${outlet}`);
      }
    }
    const outletIds = (await t.rows('SELECT outlet_id FROM public.get_user_outlet_ids()')).map((r) => r.outlet_id).sort();
    assert.deepEqual(outletIds, outlets.filter((o) => sessions.get(o)).sort(), `${label}: ${user} outlet ids`);
    const tenantIds = (await t.rows('SELECT tenant_id FROM public.get_user_tenant_ids()')).map((r) => r.tenant_id).sort();
    assert.deepEqual(tenantIds, [...new Set([...sessions.values()].filter(Boolean).map((s) => s.tenantId))].sort(), `${label}: ${user} tenant ids`);
    await t.as(null);
  }

  test('CT-SES-08 has_permission, get_user_tenant_ids, get_user_outlet_ids agree with get_pos_session', async () => {
    const t = await base.fresh();
    try {
      const users: UserKey[] = ['cashier', 'manager', 'kitchen', 'kitchen2', 'owner', 'ownerB', 'cashierB', 'stranger'];
      for (const user of users) await assertHelpersAgree(t, user, 'baseline');
      await override(t, ids.profile.cashier, ids.outlet, 'reports.view', true);
      await override(t, ids.profile.cashier, ids.outlet2, 'pos.access', false);
      await override(t, ids.profile.manager, ids.outlet, 'orders.refund', false);
      for (const user of ['cashier', 'manager'] as const) await assertHelpersAgree(t, user, 'overrides');
      await t.rows("UPDATE public.outlet_memberships SET status = 'inactive' WHERE profile_id = $1 AND outlet_id = $2", [ids.profile.cashier, ids.outlet]);
      await t.rows("UPDATE public.tenants SET status = 'suspended' WHERE id = $1", [ids.tenantB]);
      for (const user of ['cashier', 'ownerB'] as const) await assertHelpersAgree(t, user, 'deactivated');
    } finally { await t.close(); }
  });

  // The super admin's session comes from platform_admins, not memberships: has_permission says yes
  // everywhere (even for an archived tenant, where get_pos_session is null) while the RLS helpers return nothing.
  test('CT-SES-08b (pins current behaviour) super admin: has_permission is always true, membership helpers are empty', async () => {
    const t = await base.fresh();
    try {
      await t.rows("UPDATE public.tenants SET status = 'archived' WHERE id = $1", [ids.tenantB]);
      await t.as('admin');
      assert.equal(await t.one('public.has_permission($1,$2)', [ids.outlet, 'tax.manage']), true);
      assert.equal(await t.one('public.has_permission($1,$2)', [ids.outletB, 'pos.access']), true);
      assert.equal(await t.one('public.get_pos_session($1)', [ids.outletB]), null);
      assert.deepEqual(await t.rows('SELECT * FROM public.get_user_outlet_ids()'), []);
      assert.deepEqual(await t.rows('SELECT * FROM public.get_user_tenant_ids()'), []);
    } finally { await t.close(); }
  });
});
