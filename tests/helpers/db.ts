// Shared PGlite database for database-function tests.
//
//   const base = await createTestDatabase();   // once per file: migrations + fixtures
//   const t = await base.fresh();              // per test: an isolated copy
//   await t.as('cashier');
//   const order = await t.one('public.pos_checkout($1,$2)', [request, ids.outlet]);
//
// Users are linked to the demo fixture profiles. `admin` is a platform super admin with no
// profile. With { secondTenant: true } a separate tenant B is added (see ids.tenantB...).
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';

const root = new URL('../../supabase/', import.meta.url);

export const ids = {
  tenant: 'a0000000-0000-0000-0000-000000000001',
  outlet: 'b0000000-0000-0000-0000-000000000001',
  // Second outlet in the same tenant; the cashier and the manager also work here.
  outlet2: 'b0000000-0000-4000-8000-000000000002',
  tenantB: 'a0000000-0000-4000-8000-00000000000b',
  outletB: 'b0000000-0000-4000-8000-00000000000b',
  categoryB: '10000000-0000-4000-8000-00000000000b',
  productB: '20000000-0000-4000-8000-00000000000b',
  profile: {
    cashier: 'f0000000-0000-0000-0000-000000000001',
    kitchen: 'f0000000-0000-0000-0000-000000000002',
    kitchen2: 'f0000000-0000-0000-0000-000000000003',
    manager: 'f0000000-0000-0000-0000-000000000004',
    owner: 'f0000000-0000-0000-0000-000000000005',
    ownerB: 'f0000000-0000-4000-8000-0000000000b5',
    cashierB: 'f0000000-0000-4000-8000-0000000000b1',
  },
  user: {
    cashier: '90000000-0000-0000-0000-000000000001',
    manager: '90000000-0000-0000-0000-000000000002',
    kitchen: '90000000-0000-0000-0000-000000000003',
    owner: '90000000-0000-0000-0000-000000000004',
    kitchen2: '90000000-0000-0000-0000-000000000005',
    admin: '90000000-0000-0000-0000-000000000006',
    ownerB: '90000000-0000-0000-0000-0000000000b5',
    cashierB: '90000000-0000-0000-0000-0000000000b1',
    stranger: '90000000-0000-0000-0000-0000000000ff',
  },
} as const;

export type UserKey = keyof typeof ids.user;

export interface TestDb {
  db: PGlite;
  /** Act as a signed-in user, as the anonymous role (`'anon'`), or as the database owner (`null`). */
  as(user: UserKey | 'anon' | null): Promise<void>;
  /** `SELECT <expression> AS value` and return the value. */
  one<T = any>(expression: string, params?: unknown[]): Promise<T>;
  /** Run a full statement and return its rows. */
  rows<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** An independent copy of this database, in its current state. */
  fresh(): Promise<TestDb>;
  close(): Promise<void>;
}

function wrap(db: PGlite): TestDb {
  const t: TestDb = {
    db,
    async as(user) {
      await db.exec('RESET ROLE');
      if (user === null) {
        await db.query("SELECT set_config('request.jwt.claim.sub','',false)");
        return;
      }
      if (user === 'anon') {
        await db.query("SELECT set_config('request.jwt.claim.sub','',false)");
        await db.exec('SET ROLE anon');
        return;
      }
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [ids.user[user]]);
      await db.exec('SET ROLE authenticated');
    },
    async one(expression, params = []) {
      return ((await db.query(`SELECT ${expression} AS value`, params)).rows[0] as { value: any }).value;
    },
    async rows(sql, params = []) {
      return (await db.query(sql, params)).rows as any[];
    },
    async fresh() {
      return wrap((await db.clone()) as PGlite);
    },
    close: () => db.close(),
  };
  return t;
}

const AUTH_AND_STORAGE_STUBS = `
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
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
`;

async function linkUser(db: PGlite, user: string, profile: string | null, email: string) {
  await db.query('INSERT INTO auth.users(id, email, email_confirmed_at) VALUES ($1, $2, now())', [user, email]);
  if (profile) await db.query('UPDATE public.profiles SET auth_user_id = $1 WHERE id = $2', [user, profile]);
}

async function addSecondTenant(db: PGlite) {
  const p = ids.profile;
  await db.query(
    `INSERT INTO public.tenants (id, slug, name, legal_name, brand_name, category, status)
     VALUES ($1, 'tenant-b', 'Tenant B', 'Tenant B Foods Pvt Ltd', 'Tenant B', 'QSR', 'active')`,
    [ids.tenantB],
  );
  await db.query(
    `INSERT INTO public.tenant_subscriptions (tenant_id, plan_id, status)
     SELECT $1, plan_id, 'active' FROM public.tenant_subscriptions WHERE tenant_id = $2`,
    [ids.tenantB, ids.tenant],
  );
  await db.query(
    `INSERT INTO public.outlets (id, tenant_id, name, code, is_default, address_line1, city, state_id, pincode, phone, email)
     VALUES ($1, $2, 'Tenant B Andheri', 'B-01', true, '1 Link Rd', 'Mumbai',
             (SELECT id FROM public.states WHERE code = '27' LIMIT 1), '400053', '+91 22 4000 0000', 'b@tenant-b.test')`,
    [ids.outletB, ids.tenantB],
  );
  await db.query(
    `INSERT INTO public.profiles (id, email, name) VALUES ($1, 'owner@tenant-b.test', 'Owner B'), ($2, 'cashier@tenant-b.test', 'Cashier B')`,
    [p.ownerB, p.cashierB],
  );
  await db.query(
    `INSERT INTO public.tenant_memberships (tenant_id, profile_id, is_owner) VALUES ($1, $2, true), ($1, $3, false)`,
    [ids.tenantB, p.ownerB, p.cashierB],
  );
  await db.query(
    `INSERT INTO public.outlet_memberships (outlet_id, profile_id, role_id, is_primary)
     SELECT $1::uuid, $2::uuid, id, true FROM public.roles WHERE code = 'owner' AND tenant_id IS NULL
     UNION ALL
     SELECT $1::uuid, $3::uuid, id, true FROM public.roles WHERE code = 'cashier' AND tenant_id IS NULL`,
    [ids.outletB, p.ownerB, p.cashierB],
  );
  await db.query(
    `INSERT INTO public.categories (id, tenant_id, outlet_id, name, slug, display_order)
     VALUES ($1, $2, $3, 'B Drinks', 'b-drinks', 1)`,
    [ids.categoryB, ids.tenantB, ids.outletB],
  );
  await db.query(
    `INSERT INTO public.products (id, tenant_id, outlet_id, category_id, name, price)
     VALUES ($1, $2, $3, $4, 'B Chai', 30)`,
    [ids.productB, ids.tenantB, ids.outletB, ids.categoryB],
  );
}

export async function createTestDatabase(options: { secondTenant?: boolean } = {}): Promise<TestDb> {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
  await db.exec(AUTH_AND_STORAGE_STUBS);
  const migrations = new URL('migrations/', root);
  for (const file of (await readdir(migrations)).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  for (const fixture of ['demo_outlet.sql', 'demo_catalog.sql']) {
    await db.exec(await readFile(new URL('fixtures/' + fixture, root), 'utf8'));
  }

  const u = ids.user;
  const p = ids.profile;
  await linkUser(db, u.cashier, p.cashier, 'priya@signlaban.in');
  await linkUser(db, u.kitchen, p.kitchen, 'jesselyn@signlaban.in');
  await linkUser(db, u.kitchen2, p.kitchen2, 'marcus@signlaban.in');
  await linkUser(db, u.manager, p.manager, 'alex@signlaban.in');
  await linkUser(db, u.owner, p.owner, 'vikram@signlaban.in');
  await linkUser(db, u.admin, null, 'admin@platform.test');
  await linkUser(db, u.stranger, null, 'stranger@example.test');
  await db.query(
    `INSERT INTO public.platform_admins (user_id, email, name, is_super_admin) VALUES ($1, 'admin@platform.test', 'Platform Admin', true)`,
    [u.admin],
  );

  // Second outlet in tenant A, reachable by the cashier and the manager.
  await db.query(
    `INSERT INTO public.outlets (id, tenant_id, name, code, address_line1, city, state_id, pincode, phone, email)
     SELECT $1, tenant_id, 'Second outlet', 'OUTLET-2', address_line1, city, state_id, pincode, phone, email
     FROM public.outlets WHERE id = $2`,
    [ids.outlet2, ids.outlet],
  );
  await db.query(
    `INSERT INTO public.outlet_memberships (outlet_id, profile_id, role_id, is_primary)
     SELECT $1, profile_id, role_id, false FROM public.outlet_memberships
     WHERE outlet_id = $2 AND profile_id IN ($3, $4)`,
    [ids.outlet2, ids.outlet, p.cashier, p.manager],
  );

  if (options.secondTenant) {
    await addSecondTenant(db);
    await linkUser(db, u.ownerB, p.ownerB, 'owner@tenant-b.test');
    await linkUser(db, u.cashierB, p.cashierB, 'cashier@tenant-b.test');
  }
  return wrap(db);
}

/** A cart line as `calculateCheckoutTotals` and the store expect it. */
export function cartLine(product: { id: string; price: number } & Record<string, unknown>, quantity: number, addOns: { id: string; price: number }[] = []) {
  const unitPrice = product.price + addOns.reduce((sum, a) => sum + a.price, 0);
  return {
    cartItemId: crypto.randomUUID(),
    product,
    quantity,
    selectedAddOns: addOns,
    unitPrice,
    lineTotal: unitPrice * quantity,
  };
}
