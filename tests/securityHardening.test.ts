/**
 * Regression Tests for SEC-01 (Staff Provisioning) and SEC-08 (HTTP Security Headers & CSP)
 * Run via: node --import tsx tests/securityHardening.test.ts
 */

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import bcrypt from 'bcryptjs';
import {
  GENERIC_STAFF_CREATE_ERROR,
  provisionOutletStaff,
  type StaffAdminClient,
} from '../lib/operations/provisionStaff';
import {
  buildAppCsp,
  buildSecurityHeaderRules,
} from '../lib/security/securityHeaders.mjs';

function makeQueryMock(handlers: Record<string, (op: string, payload?: any) => any>) {
  return (table: string) => {
    const state: { op: string; payload?: any } = { op: 'select' };
    const builder: any = {
      select() { return builder; },
      eq() { return builder; },
      is() { return builder; },
      insert(payload: any) {
        state.op = 'insert';
        state.payload = payload;
        const res = handlers[table]?.('insert', payload) ?? { data: { id: `${table}-1` }, error: null };
        return Object.assign(Promise.resolve(res), {
          select: () => ({ single: async () => res }),
        });
      },
      upsert(payload: any) {
        state.op = 'upsert';
        state.payload = payload;
        const res = handlers[table]?.('upsert', payload) ?? { data: { id: `${table}-1` }, error: null };
        return Promise.resolve(res);
      },
      single() {
        return Promise.resolve(handlers[table]?.('single') ?? { data: { id: `${table}-role-id` }, error: null });
      },
    };
    return builder;
  };
}

async function runSec01Tests() {
  // 1. Static check: listUsers / updateUserById must not exist in staff provisioning modules.
  const staffActionSrc = await readFile(new URL('../app/operations/staff.ts', import.meta.url), 'utf8');
  const provisionSrc = await readFile(new URL('../lib/operations/provisionStaff.ts', import.meta.url), 'utf8');
  for (const src of [staffActionSrc, provisionSrc]) {
    assert.equal(src.includes('listUsers'), false, 'Staff provisioning must not call listUsers');
    assert.equal(src.includes('updateUserById'), false, 'Staff provisioning must not call updateUserById');
  }

  // 2. Existing auth email must fail with a generic error without resetting passwords or touching profiles.
  let profileWritten = false;
  const conflictAdmin: StaffAdminClient = {
    auth: {
      admin: {
        async createUser() {
          return {
            data: { user: null },
            error: { message: 'A user with this email address has already been registered' },
          };
        },
      },
    },
    from: makeQueryMock({
      profiles: () => {
        profileWritten = true;
        return { data: null, error: null };
      },
    }),
  };

  const duplicateResult = await provisionOutletStaff(
    {
      name: 'Mallory Attacker',
      email: 'superadmin@tikkit.test',
      password: 'attackerPassword999',
      role: 'cashier',
      pin: '4321',
    },
    { role: 'manager', tenantId: 't1', outletId: 'o1' },
    conflictAdmin
  );

  assert.equal(duplicateResult.success, false);
  assert.equal(duplicateResult.error, GENERIC_STAFF_CREATE_ERROR);
  assert.equal(
    duplicateResult.error?.toLowerCase().includes('already'),
    false,
    'Error must remain generic and avoid email existence details'
  );
  assert.equal(profileWritten, false, 'Profiles must not be touched when createUser fails');

  // 3. Orphan profile email conflict must reject cleanly and delete the newly created auth user.
  const deletedAuthIds: string[] = [];
  let membershipTouched = false;
  const orphanProfileAdmin: StaffAdminClient = {
    auth: {
      admin: {
        async createUser() {
          return { data: { user: { id: 'new-auth-uuid' } }, error: null };
        },
        async deleteUser(id: string) {
          deletedAuthIds.push(id);
        },
      },
    },
    from: makeQueryMock({
      roles: () => ({ data: { id: 'role-cashier' }, error: null }),
      profiles: (op) => {
        assert.equal(op, 'insert', 'Profiles must use insert instead of email upsert');
        return { data: null, error: { message: 'duplicate key value violates unique constraint' } };
      },
      tenant_memberships: () => {
        membershipTouched = true;
        return { data: null, error: null };
      },
    }),
  };

  const orphanResult = await provisionOutletStaff(
    {
      name: 'Seed Collision',
      email: 'vikram@signlaban.in',
      password: 'securePassword123',
      role: 'cashier',
      pin: '4321',
    },
    { role: 'manager', tenantId: 't1', outletId: 'o1' },
    orphanProfileAdmin
  );

  assert.equal(orphanResult.success, false);
  assert.equal(orphanResult.error, GENERIC_STAFF_CREATE_ERROR);
  assert.deepEqual(deletedAuthIds, ['new-auth-uuid'], 'Orphaned auth account must be rolled back');
  assert.equal(membershipTouched, false);

  // 4. Manager cannot create another manager even for a fresh email.
  let createCalledForManager = false;
  const managerGuardAdmin: StaffAdminClient = {
    auth: {
      admin: {
        async createUser() {
          createCalledForManager = true;
          return { data: { user: { id: 'should-not-create' } }, error: null };
        },
      },
    },
    from: makeQueryMock({}),
  };
  const managerEscalationResult = await provisionOutletStaff(
    {
      name: 'New Manager',
      email: 'fresh.manager@tikkit.test',
      password: 'securePassword123',
      role: 'manager',
      pin: '5555',
    },
    { role: 'manager', tenantId: 't1', outletId: 'o1' },
    managerGuardAdmin
  );
  assert.equal(managerEscalationResult.success, false);
  assert.equal(createCalledForManager, false);

  // 5. Valid owner provisioning a fresh staff account succeeds and hashes PIN.
  const recorded: Record<string, any> = {};
  const happyAdmin: StaffAdminClient = {
    auth: {
      admin: {
        async createUser(attrs) {
          recorded.authUser = attrs;
          return { data: { user: { id: 'auth-new-1' } }, error: null };
        },
      },
    },
    from: makeQueryMock({
      roles: () => ({ data: { id: 'role-manager-uuid' }, error: null }),
      profiles: (_op, payload) => {
        recorded.profile = payload;
        return { data: { id: 'profile-new-1' }, error: null };
      },
      tenant_memberships: (_op, payload) => {
        recorded.tenantMembership = payload;
        return { data: null, error: null };
      },
      outlet_memberships: (_op, payload) => {
        recorded.outletMembership = payload;
        return { data: null, error: null };
      },
      staff_pins: (_op, payload) => {
        recorded.staffPin = payload;
        return { data: null, error: null };
      },
      audit_logs: (_op, payload) => {
        recorded.auditLog = payload;
        return { data: null, error: null };
      },
    }),
  };

  const validResult = await provisionOutletStaff(
    {
      name: 'Ananya Rao',
      email: 'Ananya.Rao@signlaban.in',
      password: 'StrongPassword#2026',
      role: 'manager',
      pin: '7391',
    },
    { role: 'owner', tenantId: 'tenant-1', outletId: 'outlet-1' },
    happyAdmin
  );

  assert.equal(validResult.success, true);
  assert.equal(recorded.authUser.email, 'ananya.rao@signlaban.in');
  assert.equal(recorded.profile.auth_user_id, 'auth-new-1');
  assert.equal(recorded.tenantMembership.is_owner, false);
  assert.equal(recorded.outletMembership.role_id, 'role-manager-uuid');
  assert.equal(await bcrypt.compare('7391', recorded.staffPin.pin_hash), true);
  assert.equal(recorded.auditLog.action, 'staff.created');

  console.log('✅ PASS: SEC-01 staff provisioning checks');
}

function getHeader(headers: Array<{ key: string; value: string }>, key: string) {
  return headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
}

function runSec08Tests() {
  const prodRules = buildSecurityHeaderRules({
    isDev: false,
    supabaseUrl: 'https://customproj.supabase.co',
  });

  const baseRule = prodRules[0];
  assert.equal(baseRule.source, '/(.*)');
  assert.equal(getHeader(baseRule.headers, 'X-Frame-Options'), 'DENY');
  assert.equal(getHeader(baseRule.headers, 'X-Content-Type-Options'), 'nosniff');
  assert.equal(getHeader(baseRule.headers, 'Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.match(getHeader(baseRule.headers, 'Permissions-Policy') ?? '', /camera=\(\)/);

  const prodCsp = getHeader(baseRule.headers, 'Content-Security-Policy') ?? '';
  assert.equal(prodCsp.includes("'unsafe-eval'"), false, 'Production CSP must not include unsafe-eval');
  assert.match(prodCsp, /frame-ancestors 'none'/);
  assert.match(prodCsp, /object-src 'none'/);
  assert.match(prodCsp, /form-action 'self' https:\/\/rzp\.io https:\/\/\*\.razorpay\.com/);
  assert.match(prodCsp, /img-src [^;]*blob:[^;]*data:[^;]*https:\/\/customproj\.supabase\.co/);
  assert.match(prodCsp, /img-src [^;]*https:\/\/\*\.supabase\.co/);
  assert.match(prodCsp, /connect-src [^;]*https:\/\/customproj\.supabase\.co/);
  assert.match(prodCsp, /connect-src [^;]*wss:\/\/customproj\.supabase\.co/);
  assert.match(prodCsp, /connect-src [^;]*wss:\/\/\*\.supabase\.co/);
  assert.equal(prodCsp.includes('upgrade-insecure-requests'), false, 'HTTP rule must not force HTTPS upgrade on localhost');

  // HTTPS rule adds HSTS and upgrade-insecure-requests.
  const httpsRule = prodRules[1];
  assert.equal(httpsRule.has?.[0]?.key, 'x-forwarded-proto');
  assert.equal(httpsRule.has?.[0]?.value, 'https');
  assert.match(getHeader(httpsRule.headers, 'Strict-Transport-Security') ?? '', /max-age=31536000/);
  assert.match(getHeader(httpsRule.headers, 'Content-Security-Policy') ?? '', /upgrade-insecure-requests/);

  // UI Kit asset override permits same-origin sandbox iframe + Google Fonts while forbidding scripts.
  const uiKitRule = prodRules[2];
  assert.equal(uiKitRule.source, '/assets/design/:path*');
  assert.equal(getHeader(uiKitRule.headers, 'X-Frame-Options'), 'SAMEORIGIN');
  const uiKitCsp = getHeader(uiKitRule.headers, 'Content-Security-Policy') ?? '';
  assert.match(uiKitCsp, /script-src 'none'/);
  assert.match(uiKitCsp, /frame-ancestors 'self'/);
  assert.match(uiKitCsp, /https:\/\/fonts\.googleapis\.com/);
  assert.match(uiKitCsp, /https:\/\/fonts\.gstatic\.com/);

  // Static asset cache header preserved.
  const cacheRule = prodRules[3];
  assert.equal(cacheRule.source, '/assets/:path*');
  assert.equal(getHeader(cacheRule.headers, 'Cache-Control'), 'public, max-age=31536000, immutable');

  // Dev mode includes unsafe-eval and local Supabase ports; malformed URL falls back safely.
  const devCsp = buildAppCsp({ isDev: true, supabaseUrl: 'not-a-url' });
  assert.match(devCsp, /'unsafe-eval'/);
  assert.match(devCsp, /http:\/\/127\.0\.0\.1:54321/);
  assert.match(devCsp, /ws:\/\/127\.0\.0\.1:54321/);
  assert.match(devCsp, /https:\/\/\*\.supabase\.co/);

  console.log('✅ PASS: SEC-08 security headers & CSP builder checks');
}

async function runSec02AndSec03BeforeAfterTests() {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
  const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
  const fixturesDir = new URL('../supabase/fixtures/', import.meta.url);
  const outletId = 'b0000000-0000-0000-0000-000000000001';
  const tenantId = 'a0000000-0000-0000-0000-000000000001';
  const cashierAuthId = '90000000-0000-0000-0000-000000000001';
  const managerAuthId = '90000000-0000-0000-0000-000000000002';

  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets(
        id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
      );
      CREATE TABLE storage.objects(bucket_id text REFERENCES storage.buckets(id), name text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage TO anon, authenticated;
      GRANT INSERT ON storage.objects TO anon, authenticated;
      -- Simulate Supabase's default privileges before explicit REVOKE migrations.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    `);

    const allMigrations = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    const prePatchMigrations = allMigrations.filter((f) => f < '00027_');
    for (const file of prePatchMigrations) {
      await db.exec(await readFile(new URL(file, migrationsDir), 'utf8'));
    }
    for (const fixture of ['demo_outlet.sql', 'demo_catalog.sql']) {
      await db.exec(await readFile(new URL(fixture, fixturesDir), 'utf8'));
    }

    const linkRole = async (roleCode: string, authId: string) => {
      const res = await db.query(
        `SELECT p.id FROM public.profiles p
         JOIN public.outlet_memberships m ON m.profile_id = p.id
         JOIN public.roles r ON r.id = m.role_id
         WHERE m.outlet_id = $1 AND r.code = $2 LIMIT 1`,
        [outletId, roleCode]
      );
      assert.ok(res.rows[0]?.id, `Seed profile missing for role ${roleCode}`);
      await db.query('INSERT INTO auth.users VALUES ($1)', [authId]);
      await db.query('UPDATE public.profiles SET auth_user_id = $1 WHERE id = $2', [authId, res.rows[0].id]);
    };

    await linkRole('cashier', cashierAuthId);
    await linkRole('manager', managerAuthId);
    const catRow = await db.query('SELECT id FROM public.categories WHERE is_active LIMIT 1');
    const categoryId = catRow.rows[0].id as string;

    // BEFORE 00027: reproduce SEC-02 (cashier inserts Rs 0 tenant-wide product directly).
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [cashierAuthId]);
    await db.exec('SET ROLE authenticated');
    const exploitedProduct = await db.query(
      `INSERT INTO public.products (tenant_id, outlet_id, category_id, name, price, is_active)
       VALUES ($1, NULL, $2, 'Pre-Fix Free Item', 0, true) RETURNING id`,
      [tenantId, categoryId]
    );
    assert.ok(exploitedProduct.rows[0]?.id, 'Pre-fix cashier catalog insert should succeed (SEC-02 repro)');

    // BEFORE 00028: reproduce SEC-03 (anon tampers with states & subscription_plans).
    await db.exec('RESET ROLE; SET ROLE anon');
    const tamperedState = await db.query(
      "UPDATE public.states SET is_active = false WHERE code = '29' RETURNING code"
    );
    assert.equal(tamperedState.rows[0]?.code, '29', 'Pre-fix anon state update should succeed (SEC-03 repro)');
    const tamperedPlan = await db.query(
      "UPDATE public.subscription_plans SET price_monthly = 0 WHERE code = 'starter' RETURNING code"
    );
    assert.equal(tamperedPlan.rows[0]?.code, 'starter', 'Pre-fix anon plan update should succeed (SEC-03 repro)');

    // Restore pre-patch rows before applying split migrations 00027 and 00028.
    await db.exec('RESET ROLE');
    await db.query('DELETE FROM public.products WHERE id = $1', [exploitedProduct.rows[0].id]);
    await db.query("UPDATE public.states SET is_active = true WHERE code = '29'");

    // Apply 00027 only -> verify SEC-02 closed on its own.
    await db.exec(await readFile(new URL('00027_revoke_direct_catalog_writes.sql', migrationsDir), 'utf8'));
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [cashierAuthId]);
    await db.exec('SET ROLE authenticated');
    await assert.rejects(
      db.query(
        `INSERT INTO public.products (tenant_id, outlet_id, category_id, name, price, is_active)
         VALUES ($1, NULL, $2, 'Blocked Free Item', 0, true)`,
        [tenantId, categoryId]
      ),
      /permission denied/i
    );

    // Apply 00028 -> verify SEC-03 closed & SECURITY DEFINER RPCs still work.
    await db.exec('RESET ROLE');
    await db.exec(await readFile(new URL('00028_harden_reference_table_rls.sql', migrationsDir), 'utf8'));

    await db.exec('SET ROLE anon');
    await assert.rejects(db.query('SELECT code FROM public.states'), /permission denied/i);
    await assert.rejects(db.query("UPDATE public.states SET is_active = false WHERE code = '29'"), /permission denied/i);
    await assert.rejects(db.query('SELECT code FROM public.subscription_plans'), /permission denied/i);
    await assert.rejects(db.query('SELECT feature_key FROM public.plan_features'), /permission denied/i);

    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [managerAuthId]);
    await db.exec('SET ROLE authenticated');
    assert.ok((await db.query('SELECT code FROM public.states WHERE is_active')).rows.length > 0);
    assert.ok((await db.query('SELECT code FROM public.subscription_plans')).rows.length > 0);
    await assert.rejects(db.query("UPDATE public.states SET is_active = false WHERE code = '29'"), /permission denied/i);

    // Manager preference update + pos_catalog continue working cleanly via SECURITY DEFINER RPCs.
    await db.query('SELECT public.update_pos_preferences($1, $2)', [{ kdsTargetMinutes: 9 }, outletId]);
    await db.query('SELECT public.pos_catalog($1, $2, $3)', [
      'product',
      { name: 'Authorized RPC Item', price: 99, categoryId },
      outletId,
    ]);

    console.log('✅ PASS: SEC-02 & SEC-03 before/after reproduction and closure checks');
  } finally {
    await db.close();
  }
}

await runSec01Tests();
runSec08Tests();
await runSec02AndSec03BeforeAfterTests();
