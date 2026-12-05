// CT-RLS: what signed-in staff can reach with plain SQL (what PostgREST would send), bypassing
// the database functions. Each "zero rows" check also counts the same rows as the database owner,
// so a test cannot pass just because there was nothing to find.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutTotals } from '../../lib/tax/checkoutTotals';
import { cartLine, createTestDatabase, ids, type TestDb, type UserKey } from '../helpers/db';

const OUTLET2_CATEGORY = '10000000-0000-4000-8000-0000000000a2';
/** A kitchen cook who works only at outlet 2 of tenant A. */
const OUTLET2_COOK = 'f0000000-0000-4000-8000-0000000000a2';

const SALES_TABLES = ['orders', 'order_items', 'payments', 'invoices', 'credit_notes', 'kds_tickets', 'kds_ticket_items'] as const;
const STAFF: UserKey[] = ['cashier', 'kitchen', 'manager', 'owner'];
const PERMISSION_DENIED = (table: string) => (error: any) => {
  assert.equal(error.code, '42501', `${table}: ${error.code} ${error.message}`);
  assert.match(error.message, new RegExp(`permission denied for table ${table}`));
  return true;
};

/** Primary keys of the sales rows that belong to the given outlets (read as the database owner). */
async function salesRowIds(t: TestDb, outlets: string[]): Promise<Record<string, string[]>> {
  await t.as(null);
  const byOutlet: Record<string, string> = {
    orders: 'outlet_id = ANY($1)', payments: 'outlet_id = ANY($1)', invoices: 'outlet_id = ANY($1)',
    credit_notes: 'outlet_id = ANY($1)', kds_tickets: 'outlet_id = ANY($1)',
    order_items: 'order_id IN (SELECT id FROM public.orders WHERE outlet_id = ANY($1))',
    kds_ticket_items: 'ticket_id IN (SELECT id FROM public.kds_tickets WHERE outlet_id = ANY($1))',
  };
  const result: Record<string, string[]> = {};
  for (const table of SALES_TABLES) {
    result[table] = (await t.rows<{ id: string }>(`SELECT id FROM public.${table} WHERE ${byOutlet[table]}`, [outlets])).map((r) => r.id);
  }
  return result;
}

/** How many of `rowIds` in `table` the current user can see. */
async function visible(t: TestDb, table: string, rowIds: string[]): Promise<number> {
  return t.one(`(SELECT count(*)::int FROM public.${table} WHERE id = ANY($1::uuid[]))`, [rowIds]);
}

async function sale(t: TestDb, user: UserKey, outlet: string) {
  await t.as(user);
  const ws = await t.one('public.get_register_workspace($1,$2)', [outlet, 'counter']);
  const product = ws.products.find((p: any) => p.isAvailable && p.price > 0 && !p.addOnGroupIds?.length);
  const client = calculateCheckoutTotals([cartLine(product, 2)] as any, 0, ws.settings, ws.settings.stateCode);
  return t.one('public.pos_checkout($1,$2)', [{
    id: crypto.randomUUID(), orderType: 'takeaway', paymentMode: 'cash', discountPercent: 0,
    expectedTotal: client.grandTotal, cashTendered: client.grandTotal + 100,
    items: [{ productId: product.id, quantity: 2, addOns: [] }],
  }, outlet]);
}

describe('CT-RLS row-level security', () => {
  let base: TestDb;

  before(async () => {
    base = await createTestDatabase({ secondTenant: true });
    await base.as(null);
    // Outlet 2 and tenant B need something to sell and a GST registration, so their sales get invoices.
    await base.rows(
      `INSERT INTO public.categories (id, tenant_id, outlet_id, name, slug, display_order) VALUES ($1, $2, $3, 'O2 Drinks', 'o2-drinks', 1)`,
      [OUTLET2_CATEGORY, ids.tenant, ids.outlet2],
    );
    await base.rows(`INSERT INTO public.products (tenant_id, outlet_id, category_id, name, price) VALUES ($1, $2, $3, 'O2 Chai', 40)`,
      [ids.tenant, ids.outlet2, OUTLET2_CATEGORY]);
    await base.rows(
      `INSERT INTO public.outlet_gst_registrations (outlet_id, gstin, trade_name, legal_name, state_code, registered_address)
       SELECT $1, gstin, trade_name, legal_name, state_code, registered_address FROM public.outlet_gst_registrations WHERE outlet_id = $2`,
      [ids.outlet2, ids.outlet],
    );
    await base.rows(
      `INSERT INTO public.outlet_gst_registrations (outlet_id, gstin, trade_name, legal_name, state_code, registered_address)
       VALUES ($1, '27AABCT1234B1Z5', 'Tenant B', 'Tenant B Foods Pvt Ltd', '27', '1 Link Rd, Mumbai')`,
      [ids.outletB],
    );
    // A cook who works only at outlet 2.
    await base.rows(`INSERT INTO public.profiles (id, email, name, phone) VALUES ($1, 'cook2@outlet2.test', 'Outlet Two Cook', '+919800000002')`, [OUTLET2_COOK]);
    await base.rows('INSERT INTO public.tenant_memberships (tenant_id, profile_id, is_owner) VALUES ($1, $2, false)', [ids.tenant, OUTLET2_COOK]);
    await base.rows(
      `INSERT INTO public.outlet_memberships (outlet_id, profile_id, role_id, is_primary)
       SELECT $1, $2, id, true FROM public.roles WHERE code = 'kitchen' AND tenant_id IS NULL`,
      [ids.outlet2, OUTLET2_COOK],
    );

    // Two sales at each outlet; refund one of them, so there are credit notes everywhere.
    for (const [cashier, supervisor, outlet] of [
      ['cashier', 'manager', ids.outlet], ['cashier', 'manager', ids.outlet2], ['cashierB', 'ownerB', ids.outletB],
    ] as [UserKey, UserKey, string][]) {
      const refunded = await sale(base, cashier, outlet);
      await sale(base, cashier, outlet);
      await base.as(supervisor);
      await base.one('public.pos_refund($1,$2,$3,$4)', [refunded.id, 'RLS test refund', '', outlet]);
    }
    await base.as(null);

    const all = await salesRowIds(base, [ids.outlet, ids.outlet2, ids.outletB]);
    for (const table of SALES_TABLES) assert.ok(all[table].length >= 3, `setup: ${table} has rows at every outlet`);
  });
  after(() => base.close());

  test('CT-RLS-01 tenant B staff see none of tenant A\'s orders, items, payments, invoices, credit notes, tickets', async () => {
    const t = await base.fresh();
    try {
      const tenantA = await salesRowIds(t, [ids.outlet, ids.outlet2]);
      for (const table of SALES_TABLES) assert.ok(tenantA[table].length > 0, `owner sees tenant A ${table}`);
      for (const user of ['ownerB', 'cashierB', 'stranger'] as UserKey[]) {
        await t.as(user);
        for (const table of SALES_TABLES) {
          assert.equal(await visible(t, table, tenantA[table]), 0, `${user} reads tenant A ${table}`);
        }
      }
      // Control: tenant B's owner does see tenant B's own orders, so the user is set up correctly.
      const tenantB = await salesRowIds(t, [ids.outletB]);
      await t.as('ownerB');
      assert.equal(await visible(t, 'orders', tenantB.orders), tenantB.orders.length);
    } finally { await t.close(); }
  });

  test('CT-RLS-02 tenant B staff see none of tenant A\'s profiles, products, categories, outlets', async () => {
    const t = await base.fresh();
    try {
      await t.as(null);
      const queries: Record<string, string> = {
        profiles: 'SELECT count(*)::int FROM public.profiles WHERE id IN (SELECT profile_id FROM public.tenant_memberships WHERE tenant_id = $1)',
        products: 'SELECT count(*)::int FROM public.products WHERE tenant_id = $1',
        categories: 'SELECT count(*)::int FROM public.categories WHERE tenant_id = $1',
        outlets: 'SELECT count(*)::int FROM public.outlets WHERE tenant_id = $1',
        tenants: 'SELECT count(*)::int FROM public.tenants WHERE id = $1',
      };
      // Profile ids are passed in, because tenant_memberships is itself filtered for the reader.
      const profileIds = (await t.rows<{ profile_id: string }>('SELECT profile_id FROM public.tenant_memberships WHERE tenant_id = $1', [ids.tenant])).map((r) => r.profile_id);
      const ownerCounts: Record<string, number> = {};
      for (const [table, sql] of Object.entries(queries)) {
        ownerCounts[table] = (await t.rows(sql, [ids.tenant]))[0].count;
        assert.ok(ownerCounts[table] > 0, `owner sees tenant A ${table}`);
      }
      for (const user of ['ownerB', 'cashierB', 'stranger'] as UserKey[]) {
        await t.as(user);
        assert.equal(await visible(t, 'profiles', profileIds), 0, `${user} reads tenant A profiles`);
        for (const [table, sql] of Object.entries(queries)) {
          assert.equal((await t.rows(sql, [ids.tenant]))[0].count, 0, `${user} reads tenant A ${table}`);
        }
      }
    } finally { await t.close(); }
  });

  // Every table with a tenant_id or outlet_id column, swept generically, so a new table is covered.
  test('CT-RLS-02b tenant B staff see no tenant A row in any tenant- or outlet-scoped table', async () => {
    const t = await base.fresh();
    try {
      await t.as(null);
      const scoped = await t.rows<{ table_name: string; has_tenant: boolean }>(`
        SELECT table_name, bool_or(column_name = 'tenant_id') AS has_tenant
        FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('tenant_id', 'outlet_id')
          AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')
        GROUP BY table_name ORDER BY table_name`);
      const where = (s: { has_tenant: boolean }) => (s.has_tenant ? 'tenant_id = $1' : 'outlet_id = ANY($1::uuid[])');
      const param = (s: { has_tenant: boolean }) => (s.has_tenant ? ids.tenant : [ids.outlet, ids.outlet2]);
      let tablesWithData = 0;
      for (const s of scoped) {
        await t.as(null);
        const sql = `SELECT count(*)::int AS count FROM public.${s.table_name} WHERE ${where(s)}`;
        const ownerCount = (await t.rows(sql, [param(s)]))[0].count;
        if (ownerCount > 0) tablesWithData++;
        for (const user of ['ownerB', 'cashierB'] as UserKey[]) {
          await t.as(user);
          let count = 0;
          try {
            count = (await t.rows(sql, [param(s)]))[0].count;
          } catch (error: any) {
            assert.equal(error.code, '42501', `${user} ${s.table_name}: ${error.message}`);
          }
          assert.equal(count, 0, `${user} reads ${count} of ${ownerCount} tenant A rows in ${s.table_name}`);
        }
      }
      assert.ok(tablesWithData >= 15, `only ${tablesWithData} scoped tables had tenant A rows`);
    } finally { await t.close(); }
  });

  test('CT-RLS-02c tenant B staff cannot update tenant A rows through the UPDATE policies', async () => {
    const t = await base.fresh();
    try {
      await t.as(null);
      const table = (await t.rows('SELECT id FROM public.dining_tables WHERE tenant_id = $1 LIMIT 1', [ids.tenant]))[0]?.id;
      const updates: [string, unknown[]][] = [
        ['UPDATE public.tenants SET name = name WHERE id = $1 RETURNING id', [ids.tenant]],
        ['UPDATE public.profiles SET name = name WHERE id = $1 RETURNING id', [ids.profile.owner]],
        ...(table ? [['UPDATE public.dining_tables SET status = status WHERE id = $1 RETURNING id', [table]] as [string, unknown[]]] : []),
      ];
      for (const [sql, params] of updates) {
        await t.as(null);
        assert.equal((await t.rows(sql, params)).length, 1, `owner: ${sql}`);
        await t.as('ownerB');
        assert.equal((await t.rows(sql, params)).length, 0, `ownerB: ${sql}`);
      }
    } finally { await t.close(); }
  });

  test('CT-RLS-03 outlet A cashier sees none of outlet B\'s orders and invoices in the same tenant', async () => {
    const t = await base.fresh();
    try {
      // In the fixture the cashier also works at outlet 2; take that away.
      await t.as(null);
      await t.rows('DELETE FROM public.outlet_memberships WHERE outlet_id = $1 AND profile_id = $2', [ids.outlet2, ids.profile.cashier]);
      const outlet2 = await salesRowIds(t, [ids.outlet2]);
      const outlet1 = await salesRowIds(t, [ids.outlet]);
      for (const user of ['cashier', 'kitchen'] as UserKey[]) {
        await t.as(user);
        for (const table of ['orders', 'invoices', 'order_items', 'kds_tickets'] as const) {
          assert.ok(outlet2[table].length > 0);
          assert.equal(await visible(t, table, outlet2[table]), 0, `${user} reads outlet 2 ${table}`);
        }
        // Control: the same user sees their own outlet's orders.
        assert.equal(await visible(t, 'orders', outlet1.orders), outlet1.orders.length, `${user} reads own outlet orders`);
      }
    } finally { await t.close(); }
  });

  // SEC-05 says the profiles SELECT policy (00005_rls_and_security.sql:274-283) exposes every
  // profile in the tenant. It does not: the policy's subquery reads tenant_memberships as the
  // caller, and tenant_memberships has RLS on and no SELECT policy, so staff see only themselves.
  test('CT-RLS-03b outlet A cashier sees no profile of staff who work only at outlet B (staff see only their own profile)', async () => {
    const t = await base.fresh();
    try {
      await t.as(null);
      await t.rows('DELETE FROM public.outlet_memberships WHERE outlet_id = $1 AND profile_id = $2', [ids.outlet2, ids.profile.cashier]);
      assert.equal(await visible(t, 'profiles', [OUTLET2_COOK]), 1);
      await t.as('cashier');
      assert.equal(await visible(t, 'profiles', [OUTLET2_COOK]), 0, 'cashier reads the outlet 2 cook\'s name, email and phone');
      for (const user of ['cashier', 'kitchen', 'manager', 'owner'] as UserKey[]) {
        await t.as(user);
        assert.deepEqual((await t.rows('SELECT id FROM public.profiles')).map((r) => r.id), [ids.profile[user as keyof typeof ids.profile]], `${user} profiles`);
      }
    } finally { await t.close(); }
  });

  // Fixed in 00036 (SEC-06): reading invoices needs pos.access, reports.view or settings.manage.
  test('CT-RLS-03c kitchen staff cannot read invoices (customer and tax details) at their own outlet', async () => {
    const t = await base.fresh();
    try {
      const outlet1 = await salesRowIds(t, [ids.outlet]);
      assert.ok(outlet1.invoices.length > 0);
      await t.as('kitchen');
      assert.equal(await visible(t, 'invoices', outlet1.invoices), 0);
      for (const user of ['cashier', 'manager', 'owner'] as UserKey[]) {
        await t.as(user);
        assert.equal(await visible(t, 'invoices', outlet1.invoices), outlet1.invoices.length, `${user} still reads invoices`);
      }
    } finally { await t.close(); }
  });

  test('CT-RLS-04 no staff role can INSERT, UPDATE or DELETE sales tables directly', async () => {
    const t = await base.fresh();
    try {
      const own = await salesRowIds(t, [ids.outlet]);
      for (const user of STAFF) {
        await t.as(user);
        for (const table of SALES_TABLES) {
          const id = own[table][0];
          await assert.rejects(t.rows(`INSERT INTO public.${table} SELECT * FROM public.${table} WHERE id = $1`, [id]), PERMISSION_DENIED(table), `${user} insert ${table}`);
          await assert.rejects(t.rows(`UPDATE public.${table} SET id = id WHERE id = $1`, [id]), PERMISSION_DENIED(table), `${user} update ${table}`);
          await assert.rejects(t.rows(`DELETE FROM public.${table} WHERE id = $1`, [id]), PERMISSION_DENIED(table), `${user} delete ${table}`);
        }
      }
      await t.as(null);
      assert.deepEqual(await salesRowIds(t, [ids.outlet]), own);
    } finally { await t.close(); }
  });

  // 00012_pos_operations.sql:26-28 revokes INSERT, UPDATE, DELETE but not TRUNCATE, and the
  // default privileges (GRANT ALL ON TABLES, as on Supabase) give authenticated TRUNCATE on every
  // public table. TRUNCATE is not subject to row-level security, so it empties the table for every
  // tenant. PostgREST cannot send TRUNCATE, so this needs SQL access as `authenticated`.
  test('CT-RLS-04b no staff role can TRUNCATE a public table (or hold REFERENCES or TRIGGER)', async () => {
    const t = await base.fresh();
    try {
      await t.as(null);
      const truncatable = await t.rows<{ relname: string }>(`
        SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND (has_table_privilege('authenticated', c.oid, 'TRUNCATE, REFERENCES, TRIGGER')
          OR has_table_privilege('anon', c.oid, 'TRUNCATE, REFERENCES, TRIGGER'))
        ORDER BY 1`);
      const before = await t.one('(SELECT count(*)::int FROM public.credit_notes WHERE tenant_id = $1)', [ids.tenant]);
      await t.as('cashierB');
      let truncated = false;
      try {
        await t.rows('TRUNCATE public.credit_notes, public.audit_logs');
        truncated = true;
      } catch (error: any) {
        assert.equal(error.code, '42501');
      }
      await t.as(null);
      const afterCount = await t.one('(SELECT count(*)::int FROM public.credit_notes WHERE tenant_id = $1)', [ids.tenant]);
      assert.deepEqual(
        { truncatable: truncatable.map((r) => r.relname), truncated, tenantACreditNotes: afterCount },
        { truncatable: [], truncated: false, tenantACreditNotes: before },
      );
    } finally { await t.close(); }
  });

  test('CT-RLS-05 no staff role can read staff_pins, staff_invitations, platform_admins, invoice_sequences', async () => {
    const t = await base.fresh();
    try {
      for (const user of [...STAFF, 'kitchen2', 'ownerB', 'cashierB', 'stranger'] as UserKey[]) {
        await t.as(user);
        for (const table of ['staff_pins', 'staff_invitations', 'platform_admins', 'invoice_sequences']) {
          await assert.rejects(t.rows(`SELECT * FROM public.${table}`), PERMISSION_DENIED(table), `${user} ${table}`);
        }
      }
    } finally { await t.close(); }
  });

  test('CT-RLS-06 staff cannot change their own profile\'s is_active, email or auth_user_id', async () => {
    const t = await base.fresh();
    try {
      const changes: Record<string, string> = {
        is_active: 'is_active = false',
        email: `email = 'someone-else@example.test'`,
        auth_user_id: `auth_user_id = '${ids.user.stranger}'`,
      };
      for (const user of STAFF) {
        await t.as(user);
        for (const [column, assignment] of Object.entries(changes)) {
          await assert.rejects(
            t.rows(`UPDATE public.profiles SET ${assignment} WHERE auth_user_id = auth.uid()`),
            PERMISSION_DENIED('profiles'),
            `${user} ${column}`,
          );
        }
        // Control: the columns staff may edit still work, so the refusal above is column-specific.
        assert.equal((await t.rows('UPDATE public.profiles SET name = name WHERE auth_user_id = auth.uid() RETURNING id')).length, 1, `${user} name`);
      }
      await t.as(null);
      assert.equal(await t.one('(SELECT count(*)::int FROM public.profiles WHERE NOT is_active)'), 0);
    } finally { await t.close(); }
  });

  test('CT-RLS-07 every table in public has row-level security enabled', async () => {
    const tables = await base.rows<{ relname: string; relrowsecurity: boolean }>(`
      SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1`);
    assert.ok(tables.length >= 30, `only ${tables.length} tables found`);
    assert.deepEqual(tables.filter((r) => !r.relrowsecurity).map((r) => r.relname), []);
  });

  // Application functions only: extension members (pgcrypto, uuid-ossp) and trigger functions
  // (which cannot be called directly) are left out.
  const APP_FUNCTIONS = `
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.prorettype <> 'trigger'::regtype
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`;

  // PostgreSQL stores SET search_path = '' as the proconfig entry search_path="".
  test('CT-RLS-08 every SECURITY DEFINER function in public sets an empty search_path', async () => {
    const definers = await base.rows<{ fn: string; proconfig: string[] | null }>(
      `SELECT p.oid::regprocedure::text AS fn, p.proconfig ${APP_FUNCTIONS} AND p.prosecdef ORDER BY 1`,
    );
    assert.ok(definers.length >= 25, `only ${definers.length} SECURITY DEFINER functions found`);
    assert.deepEqual(definers.filter((r) => !(r.proconfig ?? []).includes('search_path=""')).map((r) => r.fn), []);
  });

  // get_current_profile_id, is_platform_admin, get_user_tenant_ids, get_user_outlet_ids and
  // has_permission (00005_rls_and_security.sql:7-84) were never revoked from PUBLIC.
  test('CT-RLS-08b anon can execute no function in public except pickup_queue', async () => {
    const executable = await base.rows<{ fn: string }>(
      `SELECT p.oid::regprocedure::text AS fn ${APP_FUNCTIONS} AND has_function_privilege('anon', p.oid, 'EXECUTE') ORDER BY 1`,
    );
    assert.deepEqual(executable.map((r) => r.fn), ['pickup_queue(uuid)']);
  });

  test('CT-RLS-08c anon can execute pickup_queue and none of the SECURITY DEFINER operations', async () => {
    const rows = await base.rows<{ fn: string; anon: boolean }>(
      `SELECT p.oid::regprocedure::text AS fn, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon ${APP_FUNCTIONS} AND p.prosecdef ORDER BY 1`,
    );
    assert.equal(rows.find((r) => r.fn === 'pickup_queue(uuid)')?.anon, true, 'pickup_queue is open to anon');
    // The helpers of CT-RLS-08b are covered there; everything else must be closed.
    const helpers = new Set(['get_current_profile_id()', 'is_platform_admin()', 'get_user_tenant_ids()', 'get_user_outlet_ids()', 'has_permission(uuid,text)']);
    assert.deepEqual(rows.filter((r) => r.anon && r.fn !== 'pickup_queue(uuid)' && !helpers.has(r.fn)).map((r) => r.fn), []);
  });
});
