// CT-PICK: manage_pickup_display and the anonymous pickup_queue RPC.
// CT-STF: invite_outlet_staff, accept_staff_invitation, disable_outlet_staff.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';
import { cartLine, createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';

async function rejects(promise: Promise<unknown>, message: RegExp, code?: string) {
  await assert.rejects(promise, (error: any) => {
    assert.match(error.message, message);
    if (code) assert.equal(error.code, code);
    return true;
  });
}

/** One paid takeaway sale. Leaves the session as the database owner. */
async function makeSale(t: TestDb, user: UserKey = 'cashier') {
  await t.as(user);
  const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
  const product = ws.products.find((p: any) => p.isAvailable && Number.isInteger(p.price) && p.price > 0 && !p.addOnGroupIds.length);
  const totals = calculateCheckoutTotals([cartLine(product, 1)] as any, 0, ws.settings, ws.settings.stateCode);
  const order = await t.one('public.pos_checkout($1,$2)', [{
    id: crypto.randomUUID(), orderType: 'takeaway', paymentMode: 'cash', discountPercent: 0,
    expectedTotal: totals.grandTotal, cashTendered: totals.grandTotal,
    items: [{ productId: product.id, quantity: 1, addOns: [] }],
  }, ids.outlet]);
  await t.as(null);
  const ticketId = await t.one('(SELECT id FROM public.kds_tickets WHERE order_id = $1)', [order.id]);
  return { orderId: order.id as string, ticketId: ticketId as string, token: order.orderNumber as string };
}

async function advance(t: TestDb, ticketId: string, times: number) {
  await t.as('kitchen');
  for (let i = 0; i < times; i++) await t.one('public.pos_ticket($1,$2,$3,$4)', [ticketId, 'advance', null, ids.outlet]);
  await t.as(null);
}

async function display(t: TestDb, action: 'open' | 'disable', user: UserKey = 'manager') {
  await t.as(user);
  const key = await t.one('public.manage_pickup_display($1,$2)', [ids.outlet, action]);
  await t.as(null);
  return key as string | null;
}

async function queue(t: TestDb, key: string) {
  await t.as('anon');
  const value = await t.one('public.pickup_queue($1)', [key]);
  await t.as(null);
  return value;
}

/** A signed-in account that is not linked to any profile yet. */
async function newAccount(t: TestDb, email: string, confirmed = true) {
  await t.as(null);
  const id = crypto.randomUUID();
  await t.rows('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, $3)', [id, email, confirmed ? new Date() : null]);
  return id;
}

/** Act as any auth user id (the helper only knows the fixture users). */
async function actAs(t: TestDb, userId: string) {
  await t.db.exec('RESET ROLE');
  await t.db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [userId]);
  await t.db.exec('SET ROLE authenticated');
}

async function invite(t: TestDb, user: UserKey, email: string, role: string, name = 'New Starter', outlet: string = ids.outlet) {
  await t.as(user);
  try {
    return (await t.one('public.invite_outlet_staff($1,$2,$3,$4)', [outlet, email, name, role])) as string;
  } finally {
    await t.as(null);
  }
}

async function accept(t: TestDb, userId: string, token: string) {
  await actAs(t, userId);
  try {
    await t.one('public.accept_staff_invitation($1)', [token]);
  } finally {
    await t.as(null);
  }
}

async function disable(t: TestDb, user: UserKey, profile: string, outlet: string = ids.outlet) {
  await t.as(user);
  try {
    await t.one('public.disable_outlet_staff($1,$2)', [outlet, profile]);
  } finally {
    await t.as(null);
  }
}

async function membership(t: TestDb, email: string, outlet: string = ids.outlet) {
  const rows = await t.rows(
    `SELECT r.code AS role, m.status FROM public.outlet_memberships m JOIN public.profiles p ON p.id = m.profile_id
     JOIN public.roles r ON r.id = m.role_id WHERE p.email = $1 AND m.outlet_id = $2`,
    [email, outlet],
  );
  return rows[0] ?? null;
}

describe('CT-PICK pickup display', () => {
  let base: TestDb;
  before(async () => {
    base = await createTestDatabase();
    await base.as(null);
  });
  after(() => base.close());

  test('CT-PICK-01 open twice: same key both times', async () => {
    const t = await base.fresh();
    try {
      const first = await display(t, 'open');
      assert.match(first!, /^[0-9a-f-]{36}$/);
      assert.equal(await display(t, 'open'), first);
      assert.equal(await display(t, 'open', 'owner'), first);
      await t.as('cashier');
      await rejects(t.one('public.manage_pickup_display($1,$2)', [ids.outlet, 'open']), /Outlet settings access required/, '42501');
    } finally { await t.close(); }
  });

  test('CT-PICK-02 disable, then open: new key; the old key returns null', async () => {
    const t = await base.fresh();
    try {
      const old = (await display(t, 'open'))!;
      assert.notEqual(await queue(t, old), null);
      assert.equal(await display(t, 'disable'), null);
      assert.equal(await queue(t, old), null, 'disabled');
      const fresh = (await display(t, 'open'))!;
      assert.notEqual(fresh, old);
      assert.equal(await queue(t, old), null, 'old key stays dead');
      assert.notEqual(await queue(t, fresh), null);
      assert.equal(await queue(t, crypto.randomUUID()), null, 'unknown key');
    } finally { await t.close(); }
  });

  test('CT-PICK-03 queue contents: only outlet, and token + ready per ticket', async () => {
    const t = await base.fresh();
    try {
      const key = (await display(t, 'open'))!;
      const waiting = await makeSale(t);
      const cooking = await makeSale(t);
      const ready = await makeSale(t);
      await advance(t, cooking.ticketId, 1);
      await advance(t, ready.ticketId, 2);
      const q = await queue(t, key);
      assert.deepEqual(Object.keys(q).sort(), ['outlet', 'tickets']);
      assert.equal(q.outlet, await t.one('(SELECT name FROM public.outlets WHERE id = $1)', [ids.outlet]));
      for (const entry of q.tickets) assert.deepEqual(Object.keys(entry).sort(), ['ready', 'token']);
      assert.deepEqual(q.tickets, [
        { token: waiting.token, ready: false },
        { token: cooking.token, ready: false },
        { token: ready.token, ready: true },
      ]);
      assert.match(waiting.token, /^Token #\d+$/);
      // Nothing personal leaks: no customer names, totals or IDs anywhere in the payload.
      const text = JSON.stringify(q);
      for (const secret of ['Guest', waiting.orderId, waiting.ticketId, 'total']) assert.ok(!text.includes(secret), secret);
    } finally { await t.close(); }
  });

  test('CT-PICK-04 refunded and bumped tickets are not in the queue', async () => {
    const t = await base.fresh();
    try {
      const key = (await display(t, 'open'))!;
      const open = await makeSale(t);
      const refunded = await makeSale(t);
      const bumped = await makeSale(t);
      await t.as('manager');
      await t.one('public.pos_refund($1,$2,$3,$4)', [refunded.orderId, 'Wrong order', null, ids.outlet]);
      await advance(t, bumped.ticketId, 3);
      const tokens = (await queue(t, key)).tickets.map((k: any) => k.token);
      assert.deepEqual(tokens, [open.token]);
    } finally { await t.close(); }
  });

  test('CT-PICK-05 outlet archived or tenant suspended: null', async () => {
    const cases: [string, string, string[]][] = [
      ['archived outlet', 'UPDATE public.outlets SET status = $1 WHERE id = $2', ['archived', ids.outlet]],
      ['temporarily closed outlet', 'UPDATE public.outlets SET status = $1 WHERE id = $2', ['temporarily_closed', ids.outlet]],
      ['suspended tenant', 'UPDATE public.tenants SET status = $1 WHERE id = $2', ['suspended', ids.tenant]],
      ['archived tenant', 'UPDATE public.tenants SET status = $1 WHERE id = $2', ['archived', ids.tenant]],
    ];
    for (const [label, sql, params] of cases) {
      const t = await base.fresh();
      try {
        const key = (await display(t, 'open'))!;
        await makeSale(t);
        assert.notEqual(await queue(t, key), null, `${label}: control`);
        await t.rows(sql, params);
        assert.equal(await queue(t, key), null, label);
      } finally { await t.close(); }
    }
  });

  // Extension functions (pgcrypto, uuid-ossp) are left out: PGlite installs them in `public`, while the
  // hosted project keeps them in `extensions`. Trigger functions are left out because they cannot be
  // called directly.
  test('CT-PICK-06 anon cannot execute any public function except pickup_queue', {
    todo: 'NEW: anon can EXECUTE get_current_profile_id, get_user_outlet_ids, get_user_tenant_ids, has_permission, is_platform_admin (00005, 00010, 00011; never revoked from PUBLIC)',
  }, async () => {
    const t = await base.fresh();
    try {
      const rows = await t.rows<{ fn: string }>(`
        SELECT p.oid::regprocedure::text AS fn
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.prorettype <> 'trigger'::regtype
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
          AND has_function_privilege('anon', p.oid, 'EXECUTE')
        ORDER BY 1`);
      assert.deepEqual(rows.map((r) => r.fn), ['pickup_queue(uuid)']);
    } finally { await t.close(); }
  });

  test('CT-PICK-06b anon is refused by every business RPC', async () => {
    const t = await base.fresh();
    try {
      const all = await t.rows<{ fn: string }>(`
        SELECT p.oid::regprocedure::text AS fn FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype <> 'trigger'::regtype
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`);
      const helpers = new Set(['get_current_profile_id()', 'get_user_outlet_ids()', 'get_user_tenant_ids()', 'has_permission(uuid,text)', 'is_platform_admin()']);
      const business = all.map((r) => r.fn).filter((fn) => fn !== 'pickup_queue(uuid)' && !helpers.has(fn));
      assert.ok(business.length >= 20, `found ${business.length}`);
      for (const fn of business) {
        assert.equal(await t.one(`has_function_privilege('anon', $1::regprocedure, 'EXECUTE')`, [fn]), false, fn);
      }
      assert.equal(await t.one(`has_function_privilege('anon', 'public.pickup_queue(uuid)'::regprocedure, 'EXECUTE')`), true);
      // And a real call is refused.
      await t.as('anon');
      await rejects(t.one('public.get_pos_session($1)', [ids.outlet]), /permission denied/, '42501');
    } finally { await t.close(); }
  });
});

describe('CT-STF staff invitations', () => {
  let base: TestDb;
  const otherManager = 'f0000000-0000-4000-8000-0000000000a2';
  before(async () => {
    base = await createTestDatabase();
    await base.as(null);
    // A second manager at the outlet, for CT-STF-07.
    await base.rows("INSERT INTO public.profiles (id, email, name) VALUES ($1, 'sam@signlaban.in', 'Sam Manager')", [otherManager]);
    await base.rows('INSERT INTO public.tenant_memberships (tenant_id, profile_id) VALUES ($1, $2)', [ids.tenant, otherManager]);
    await base.rows(
      `INSERT INTO public.outlet_memberships (outlet_id, profile_id, role_id, is_primary)
       SELECT $1, $2, id, true FROM public.roles WHERE code = 'manager' AND tenant_id IS NULL`,
      [ids.outlet, otherManager],
    );
  });
  after(() => base.close());

  test('CT-STF-01 manager invites a manager or an owner: refused', async () => {
    const t = await base.fresh();
    try {
      for (const role of ['manager', 'owner']) {
        await rejects(invite(t, 'manager', `new-${role}@example.test`, role), /Staff invitation permission required/, '42501');
      }
      for (const role of ['cashier', 'kitchen']) {
        assert.match(await invite(t, 'manager', `new-${role}@example.test`, role), /^[0-9a-f-]{36}$/, role);
      }
      for (const [user, role] of [['cashier', 'cashier'], ['kitchen', 'kitchen']] as const) {
        await rejects(invite(t, user, 'x@example.test', role), /Staff invitation permission required/, '42501');
      }
      // The owner has no membership at outlet 2.
      await rejects(invite(t, 'owner', 'x@example.test', 'cashier', 'X', ids.outlet2), /Staff invitation permission required/, '42501');
      assert.equal(await t.one('(SELECT count(*)::int FROM public.staff_invitations)'), 2);
    } finally { await t.close(); }
  });

  test('CT-STF-02 owner invites a manager: allowed', async () => {
    const t = await base.fresh();
    try {
      const token = await invite(t, 'owner', '  New.Manager@Example.test ', 'manager', ' Nia Manager ');
      assert.deepEqual(
        await t.rows('SELECT i.email, i.name, r.code FROM public.staff_invitations i JOIN public.roles r ON r.id = i.role_id WHERE token = $1', [token]),
        [{ email: 'new.manager@example.test', name: 'Nia Manager', code: 'manager' }],
      );
      const user = await newAccount(t, 'new.manager@example.test');
      await accept(t, user, token);
      assert.deepEqual(await membership(t, 'new.manager@example.test'), { role: 'manager', status: 'active' });
      assert.equal(await t.one('(SELECT count(*)::int FROM public.staff_invitations WHERE token = $1)', [token]), 0, 'invitation used up');
      await actAs(t, user);
      assert.equal((await t.one('public.get_pos_session($1)', [ids.outlet])).role, 'manager');
    } finally { await t.close(); }
  });

  // Since 00025 only a platform super admin can invite an owner.
  test('CT-STF-02b owner cannot invite another owner; the super admin can', async () => {
    const t = await base.fresh();
    try {
      await rejects(invite(t, 'owner', 'co-owner@example.test', 'owner'), /Staff invitation permission required/, '42501');
      assert.ok(await invite(t, 'admin', 'co-owner@example.test', 'owner'));
    } finally { await t.close(); }
  });

  test('CT-STF-03 accept with a different email, or an unconfirmed email', async () => {
    const t = await base.fresh();
    try {
      const token = await invite(t, 'manager', 'invited@example.test', 'cashier');
      const someoneElse = await newAccount(t, 'someone-else@example.test');
      await rejects(accept(t, someoneElse, token), /Invitation expired or email does not match/);
      const unconfirmed = await newAccount(t, 'invited@example.test', false);
      await rejects(accept(t, unconfirmed, token), /Invitation expired or email does not match/);
      // An existing staff member cannot take someone else's invitation either.
      await rejects(accept(t, ids.user.kitchen, token), /Invitation expired or email does not match/);
      assert.equal(await membership(t, 'invited@example.test'), null);
      // Control: once the address is confirmed the same token works (email compared case-insensitively).
      await t.rows("UPDATE auth.users SET email_confirmed_at = now(), email = 'Invited@Example.test' WHERE id = $1", [unconfirmed]);
      await accept(t, unconfirmed, token);
      assert.deepEqual(await membership(t, 'invited@example.test'), { role: 'cashier', status: 'active' });
    } finally { await t.close(); }
  });

  test('CT-STF-04 accept after 48 hours', async () => {
    const t = await base.fresh();
    try {
      const token = await invite(t, 'manager', 'late@example.test', 'kitchen');
      const hours = await t.one("(SELECT round(extract(epoch FROM expires_at - now()) / 3600)::int FROM public.staff_invitations WHERE token = $1)", [token]);
      assert.equal(hours, 48);
      await t.rows("UPDATE public.staff_invitations SET expires_at = now() - interval '1 second' WHERE token = $1", [token]);
      const user = await newAccount(t, 'late@example.test');
      await rejects(accept(t, user, token), /Invitation expired or email does not match/);
      assert.equal(await membership(t, 'late@example.test'), null);
    } finally { await t.close(); }
  });

  test('CT-STF-05 re-invite the same email: old token dead, new one works', async () => {
    const t = await base.fresh();
    try {
      const first = await invite(t, 'manager', 'again@example.test', 'cashier');
      await t.rows("UPDATE public.staff_invitations SET expires_at = now() + interval '1 hour' WHERE token = $1", [first]);
      const second = await invite(t, 'manager', 'AGAIN@example.test', 'kitchen', 'Second Name');
      assert.notEqual(second, first);
      assert.equal(await t.one('(SELECT count(*)::int FROM public.staff_invitations WHERE email = $1)', ['again@example.test']), 1);
      assert.equal(await t.one("(SELECT round(extract(epoch FROM expires_at - now()) / 3600)::int FROM public.staff_invitations WHERE token = $1)", [second]), 48, 'expiry renewed');
      const user = await newAccount(t, 'again@example.test');
      await rejects(accept(t, user, first), /Invitation expired or email does not match/);
      await accept(t, user, second);
      assert.deepEqual(await membership(t, 'again@example.test'), { role: 'kitchen', status: 'active' }, 'the newer role wins');
    } finally { await t.close(); }
  });

  test('CT-STF-06 accept when already a member of the outlet', async () => {
    const t = await base.fresh();
    try {
      for (const role of ['cashier', 'kitchen']) {
        const token = await invite(t, 'owner', 'priya@signlaban.in', role);
        await rejects(accept(t, ids.user.cashier, token), /This person already has an outlet assignment/);
        assert.equal(await t.one('(SELECT count(*)::int FROM public.staff_invitations WHERE token = $1)', [token]), 1, 'nothing changed');
      }
      assert.deepEqual(await membership(t, 'priya@signlaban.in'), { role: 'cashier', status: 'active' });
    } finally { await t.close(); }
  });

  test('CT-STF-07 manager disables a manager or an owner', async () => {
    const t = await base.fresh();
    try {
      for (const profile of [otherManager, ids.profile.owner, ids.profile.manager]) {
        await rejects(disable(t, 'manager', profile), /This staff assignment cannot be disabled/);
      }
      assert.deepEqual(await membership(t, 'sam@signlaban.in'), { role: 'manager', status: 'active' });
      assert.deepEqual(await membership(t, 'vikram@signlaban.in'), { role: 'owner', status: 'active' });
      // The owner may disable a manager (00025), but nobody can disable an owner.
      await disable(t, 'owner', otherManager);
      assert.deepEqual(await membership(t, 'sam@signlaban.in'), { role: 'manager', status: 'inactive' });
      await rejects(disable(t, 'owner', ids.profile.owner), /This staff assignment cannot be disabled/);
      await rejects(disable(t, 'cashier', ids.profile.kitchen), /Staff permission required/);
    } finally { await t.close(); }
  });

  test('CT-STF-08 disable the only outlet membership: tenant membership removed, pending invites deleted', async () => {
    const t = await base.fresh();
    try {
      const tenantMember = (profile: string) =>
        t.one('(SELECT count(*)::int FROM public.tenant_memberships WHERE profile_id = $1 AND tenant_id = $2)', [profile, ids.tenant]);
      const pending = await invite(t, 'owner', 'marcus@signlaban.in', 'kitchen', 'Marcus Chen');
      await disable(t, 'manager', ids.profile.kitchen2);
      assert.deepEqual(await membership(t, 'marcus@signlaban.in'), { role: 'kitchen', status: 'inactive' });
      assert.equal(await tenantMember(ids.profile.kitchen2), 0, 'tenant membership removed');
      assert.equal(await t.one('(SELECT count(*)::int FROM public.staff_invitations WHERE token = $1)', [pending]), 0, 'pending invite deleted');
      assert.equal(await t.one('(SELECT count(*)::int FROM public.profiles WHERE id = $1)', [ids.profile.kitchen2]), 1, 'profile kept');
      assert.equal(await t.one('(SELECT is_active FROM public.profiles WHERE id = $1)', [ids.profile.kitchen2]), true);
      await t.as('kitchen2');
      assert.equal(await t.one('public.get_pos_session()'), null, 'no access left');
      await t.as(null);

      // The cashier also works at outlet 2, so the tenant membership stays.
      await disable(t, 'manager', ids.profile.cashier);
      assert.equal(await tenantMember(ids.profile.cashier), 1);
      await t.as('cashier');
      assert.equal((await t.one('public.get_pos_session()')).outletId, ids.outlet2);
    } finally { await t.close(); }
  });
});
