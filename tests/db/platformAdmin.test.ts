// CT-ADM: the six platform admin functions. Only an active platform super admin may call them,
// every write leaves one audit row naming the actor and the reason, and outlets are archived,
// never deleted.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';
import { cartLine, createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';

const SUPER_ADMIN_ONLY = /Platform super admin access required/;

/** One call per admin function, with arguments that would succeed for the platform admin. */
const ADMIN_CALLS: { name: string; expression: string; params: unknown[] }[] = [
  { name: 'get_platform_admin_workspace', expression: 'public.get_platform_admin_workspace()', params: [] },
  { name: 'manage_platform_tenant', expression: 'public.manage_platform_tenant($1,$2,$3,$4,$5)', params: [ids.tenant, null, null, 'suspended', 'Owner test'] },
  { name: 'configure_platform_tenant', expression: 'public.configure_platform_tenant($1,$2,$3,$4)', params: [ids.tenant, 'subscription.plan_changed', { plan: 'growth' }, 'Owner test'] },
  { name: 'update_platform_outlet', expression: 'public.update_platform_outlet($1,$2)', params: [ids.outlet, { name: 'Taken over' }] },
  { name: 'delete_platform_outlet', expression: 'public.delete_platform_outlet($1)', params: [ids.outlet] },
  { name: 'seed_platform_demo_orders', expression: 'public.seed_platform_demo_orders($1)', params: [ids.outlet] },
];

async function auditIds(t: TestDb): Promise<string[]> {
  await t.as(null);
  return (await t.rows<{ id: string }>('SELECT id FROM public.audit_logs')).map((r) => r.id);
}

/** Runs `call` as the platform admin and returns the audit rows it added. */
async function auditRowsOf(t: TestDb, call: () => Promise<unknown>) {
  const beforeIds = await auditIds(t);
  await t.as('admin');
  await call();
  await t.as(null);
  return t.rows('SELECT * FROM public.audit_logs WHERE NOT (id = ANY($1::uuid[]))', [beforeIds]);
}

function assertOneAuditRowWithActorAndReason(rows: any[], action: string, reason: string) {
  assert.equal(rows.length, 1, `expected one audit row, got ${rows.map((r) => r.action).join(', ') || 'none'}`);
  assert.equal(rows[0].action, action);
  // The admin has no profile, so actor_profile_id is null; the actor is the auth user in metadata.
  assert.equal(rows[0].metadata?.auth_user_id, ids.user.admin, 'actor');
  assert.equal(rows[0].metadata?.reason, reason, 'reason');
}

describe('CT-ADM platform admin functions', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
  });
  after(() => base.close());

  test('CT-ADM-01 owner (and other non-admins) get 42501 from each of the six admin functions', async () => {
    const t = await base.fresh();
    try {
      for (const user of ['owner', 'manager', 'ownerB', 'stranger'] as UserKey[]) {
        for (const call of ADMIN_CALLS) {
          await t.as(user);
          await assert.rejects(t.one(call.expression, call.params), (error: any) => {
            assert.equal(error.code, '42501', `${user} ${call.name}`);
            assert.match(error.message, SUPER_ADMIN_ONLY);
            return true;
          }, `${user} ${call.name}`);
        }
      }
      await t.as(null);
      assert.equal(await t.one('(SELECT status FROM public.tenants WHERE id = $1)', [ids.tenant]), 'active');
      assert.equal(await t.one('(SELECT status FROM public.outlets WHERE id = $1)', [ids.outlet]), 'active');
    } finally { await t.close(); }
  });

  test('CT-ADM-02 configure_platform_tenant with no reason: "An audit reason is required"', async () => {
    const t = await base.fresh();
    try {
      const beforeIds = await auditIds(t);
      await t.as('admin');
      for (const reason of [null, '', '   ', 'x'.repeat(501)]) {
        await assert.rejects(
          t.one('public.configure_platform_tenant($1,$2,$3,$4)', [ids.tenant, 'subscription.plan_changed', { plan: 'growth' }, reason]),
          (error: any) => {
            assert.equal(error.code, '22023');
            assert.match(error.message, /An audit reason is required/);
            return true;
          },
          `reason ${JSON.stringify(reason)?.slice(0, 20)}`,
        );
      }
      // The sibling lifecycle function refuses too, with its own wording.
      await assert.rejects(
        t.one('public.manage_platform_tenant($1,$2,$3,$4,$5)', [ids.tenant, null, null, 'suspended', ' ']),
        /A reason of 1–500 characters is required/,
      );
      await t.as(null);
      assert.equal(await t.one('(SELECT count(*)::int FROM public.audit_logs WHERE NOT (id = ANY($1::uuid[])))', [beforeIds]), 0);
      assert.equal(await t.one('(SELECT status FROM public.tenants WHERE id = $1)', [ids.tenant]), 'active');
    } finally { await t.close(); }
  });

  test('CT-ADM-03a manage_platform_tenant writes one audit row with actor and reason', async () => {
    const t = await base.fresh();
    try {
      const rows = await auditRowsOf(t, () => t.one('public.manage_platform_tenant($1,$2,$3,$4,$5)', [ids.tenantB, null, null, 'suspended', 'Unpaid invoice']));
      assertOneAuditRowWithActorAndReason(rows, 'tenant.status_changed', 'Unpaid invoice');
      assert.deepEqual(rows[0].old_values, { status: 'active' });
      assert.deepEqual(rows[0].new_values, { status: 'suspended' });

      const created = await auditRowsOf(t, () => t.one('public.manage_platform_tenant($1,$2,$3,$4,$5)', [null, 'New Cafe', 'new-cafe', null, 'Signed contract']));
      assertOneAuditRowWithActorAndReason(created, 'tenant.created', 'Signed contract');
    } finally { await t.close(); }
  });

  test('CT-ADM-03b configure_platform_tenant writes one audit row with actor and reason', async () => {
    const t = await base.fresh();
    try {
      const plan = await auditRowsOf(t, () => t.one('public.configure_platform_tenant($1,$2,$3,$4)', [ids.tenantB, 'subscription.plan_changed', { plan: 'growth' }, 'Upgrade']));
      assertOneAuditRowWithActorAndReason(plan, 'subscription.plan_changed', 'Upgrade');

      const status = await auditRowsOf(t, () => t.one('public.configure_platform_tenant($1,$2,$3,$4)', [ids.tenant, 'outlet.status_changed', { outletId: ids.outlet2, status: 'temporarily_closed' }, 'Renovation']));
      assertOneAuditRowWithActorAndReason(status, 'outlet.status_changed', 'Renovation');
      assert.equal(status[0].outlet_id, ids.outlet2);
    } finally { await t.close(); }
  });

  // update_platform_outlet(uuid, jsonb) takes no reason (00024_platform_admin_workspace.sql:226) and
  // its audit row carries only auth_user_id in metadata (00024:355-356).
  test('CT-ADM-03c update_platform_outlet writes one audit row with actor and reason', { todo: 'NEW: update_platform_outlet takes no audit reason; metadata has no reason' }, async () => {
    const t = await base.fresh();
    try {
      const rows = await auditRowsOf(t, () => t.one('public.update_platform_outlet($1,$2)', [ids.outletB, { name: 'Tenant B Bandra', reason: 'Rename' }]));
      assertOneAuditRowWithActorAndReason(rows, 'outlet.configured', 'Rename');
    } finally { await t.close(); }
  });

  // delete_platform_outlet(uuid) takes no reason (00024:361) and logs only auth_user_id (00024:379-380).
  test('CT-ADM-03d delete_platform_outlet writes one audit row with actor and reason', { todo: 'NEW: delete_platform_outlet takes no audit reason; metadata has no reason' }, async () => {
    const t = await base.fresh();
    try {
      const rows = await auditRowsOf(t, () => t.one('public.delete_platform_outlet($1)', [ids.outlet2]));
      assert.equal(rows.length, 1);
      assert.equal(rows[0].action, 'outlet.archived');
      assert.equal(rows[0].metadata?.auth_user_id, ids.user.admin, 'actor');
      assert.ok(rows[0].metadata?.reason, 'reason');
    } finally { await t.close(); }
  });

  // seed_platform_demo_orders (00024:385-521) inserts orders, payments and invoices but never
  // writes to audit_logs.
  test('CT-ADM-03e seed_platform_demo_orders writes one audit row with actor and reason', { todo: 'NEW: seed_platform_demo_orders writes no audit row and takes no reason' }, async () => {
    const t = await base.fresh();
    try {
      const rows = await auditRowsOf(t, () => t.one('public.seed_platform_demo_orders($1)', [ids.outletB]));
      assert.equal(rows.length, 1, 'expected one audit row for the seeded orders');
      assert.equal(rows[0].metadata?.auth_user_id, ids.user.admin, 'actor');
      assert.ok(rows[0].metadata?.reason, 'reason');
    } finally { await t.close(); }
  });

  test('CT-ADM-04 delete_platform_outlet archives the outlet, deletes nothing, archives the tenant with its last outlet', async () => {
    const t = await base.fresh();
    try {
      const counts = () => t.one(`(SELECT jsonb_build_object(
        'outlets', (SELECT count(*) FROM public.outlets), 'tenants', (SELECT count(*) FROM public.tenants),
        'memberships', (SELECT count(*) FROM public.outlet_memberships), 'products', (SELECT count(*) FROM public.products),
        'orders', (SELECT count(*) FROM public.orders), 'invoices', (SELECT count(*) FROM public.invoices)))`);
      const status = (table: 'outlets' | 'tenants', id: string) => t.one(`(SELECT status FROM public.${table} WHERE id = $1)`, [id]);

      await t.as('admin');
      await t.one('public.seed_platform_demo_orders($1)', [ids.outlet2]);
      await t.as(null);
      const before = await counts();
      assert.ok(before.orders > 0);

      // Tenant A keeps its first outlet, so it stays active.
      await t.as('admin');
      await t.one('public.delete_platform_outlet($1)', [ids.outlet2]);
      await t.as(null);
      assert.equal(await status('outlets', ids.outlet2), 'archived');
      assert.equal(await status('tenants', ids.tenant), 'active');
      assert.deepEqual(await counts(), before, 'no rows deleted');

      // Tenant B's only outlet: the tenant is archived with it.
      await t.as('admin');
      await t.one('public.delete_platform_outlet($1)', [ids.outletB]);
      await t.as(null);
      assert.equal(await status('outlets', ids.outletB), 'archived');
      assert.equal(await status('tenants', ids.tenantB), 'archived');

      // Archiving tenant A's last remaining outlet archives tenant A.
      await t.as('admin');
      await t.one('public.delete_platform_outlet($1)', [ids.outlet]);
      await t.as(null);
      assert.equal(await status('tenants', ids.tenant), 'archived');
      assert.deepEqual(await counts(), before, 'no rows deleted');
    } finally { await t.close(); }
  });

  // The only GSTIN check is the table constraint chk_gstin_format (00002_business_and_identity.sql:110);
  // update_platform_outlet (00024:302-319) inserts upper(btrim(gstin)) without validating it first.
  test('CT-ADM-05 update_platform_outlet with a bad GSTIN: a clear error, not a raw constraint message', { todo: 'NEW: raw check-constraint / varchar(15) error reaches the caller' }, async () => {
    const t = await base.fresh();
    try {
      await t.as('admin');
      for (const gstin of ['BADGSTIN', '29AABCS1429B1Z8X']) {
        await assert.rejects(t.one('public.update_platform_outlet($1,$2)', [ids.outlet, { gstin }]), (error: any) => {
          assert.equal(error.code, '22023', `${gstin}: ${error.code} ${error.message}`);
          assert.match(error.message, /GSTIN/i);
          assert.doesNotMatch(error.message, /constraint|character varying/);
          return true;
        });
      }
    } finally { await t.close(); }
  });

  test('CT-ADM-05b (pins current behaviour) a bad GSTIN raises the raw table error and saves nothing', async () => {
    const t = await base.fresh();
    try {
      await t.as('admin');
      await assert.rejects(t.one('public.update_platform_outlet($1,$2)', [ids.outlet, { gstin: 'BADGSTIN', name: 'Renamed' }]), (error: any) => {
        assert.equal(error.code, '23514');
        assert.match(error.message, /violates check constraint "chk_gstin_format"/);
        return true;
      });
      await assert.rejects(t.one('public.update_platform_outlet($1,$2)', [ids.outlet, { gstin: '29AABCS1429B1Z8X' }]), (error: any) => {
        assert.equal(error.code, '22001');
        assert.match(error.message, /value too long for type character varying\(15\)/);
        return true;
      });
      await t.as(null);
      assert.notEqual(await t.one('(SELECT name FROM public.outlets WHERE id = $1)', [ids.outlet]), 'Renamed', 'rolled back');
      assert.equal(await t.one('(SELECT gstin FROM public.outlet_gst_registrations WHERE outlet_id = $1)', [ids.outlet]), '29AABCS1429B1Z8');
    } finally { await t.close(); }
  });

  /** Makes one real sale, then seeds `times`; checks order count and the invoice series. */
  async function seedAfterSale(t: TestDb, times: number) {
    // One real sale first, so the seeded invoices must continue an existing series.
    await t.as('cashier');
    const ws = await t.one('public.get_register_workspace($1,$2)', [ids.outlet, 'counter']);
    const product = ws.products.find((p: any) => p.isAvailable && p.price > 0 && !p.addOnGroupIds?.length);
    const client = calculateCheckoutTotals([cartLine(product, 1)] as any, 0, ws.settings, ws.settings.stateCode);
    const sale = await t.one('public.pos_checkout($1,$2)', [{
      id: crypto.randomUUID(), orderType: 'takeaway', paymentMode: 'cash', discountPercent: 0,
      expectedTotal: client.grandTotal, cashTendered: client.grandTotal,
      items: [{ productId: product.id, quantity: 1, addOns: [] }],
    }, ids.outlet]);
    const prefix = sale.invoiceNumber.replace(/\d+$/, '');
    const first = Number(sale.invoiceNumber.slice(prefix.length));

    await t.as(null);
    const ordersBefore = await t.one('(SELECT count(*)::int FROM public.orders WHERE outlet_id = $1)', [ids.outlet]);

    await t.as('admin');
    for (let i = 0; i < times; i++) assert.equal(await t.one('public.seed_platform_demo_orders($1)', [ids.outlet]), 5);

    await t.as(null);
    assert.equal(await t.one('(SELECT count(*)::int FROM public.orders WHERE outlet_id = $1)', [ids.outlet]), ordersBefore + 5 * times);
    const seeded = (await t.rows<{ invoice_number: string }>(
      'SELECT invoice_number FROM public.invoices WHERE outlet_id = $1 AND order_id <> $2 ORDER BY invoice_number',
      [ids.outlet, sale.id],
    )).map((r) => r.invoice_number);
    const expected = Array.from({ length: 5 * times }, (_, i) => prefix + String(first + 1 + i).padStart(6, '0'));
    assert.deepEqual(seeded, expected);
    // The counter has moved past them: the next sale gets the following number.
    assert.equal(await t.one('(SELECT next_number::int FROM public.invoice_sequences WHERE outlet_id = $1)', [ids.outlet]), first + 1 + 5 * times);
  }

  // The second call fails: seed_platform_demo_orders gives the upi/card payments the fixed
  // references 'DEMO1'..'DEMO5' (00024_platform_admin_workspace.sql:513), which collide with the
  // first run on the unique index pos_payment_reference (outlet_id, payment_method, reference_number):
  // 23505 duplicate key ... Key (outlet_id, payment_method, reference_number)=(<outlet>, upi, DEMO1).
  test('CT-ADM-06 seed_platform_demo_orders twice: ten orders; invoice numbers continue the series', { todo: 'NEW: second seed fails on pos_payment_reference (fixed DEMO1..5 references)' }, async () => {
    const t = await base.fresh();
    try {
      await seedAfterSale(t, 2);
    } finally { await t.close(); }
  });

  test('CT-ADM-06b seed_platform_demo_orders once: five orders continuing the invoice series', async () => {
    const t = await base.fresh();
    try {
      await seedAfterSale(t, 1);
    } finally { await t.close(); }
  });
});
