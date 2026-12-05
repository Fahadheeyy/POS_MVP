// CT-ACC, CT-ACT, CT-CB: server-side modules with next/headers, next/navigation, next/cache and the
// Supabase clients replaced by fakes. Each test sets `fake.*` to describe what Supabase returns.
import { before, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

const OUTLET = 'b0000000-0000-0000-0000-000000000001';
const OTHER_OUTLET = 'b0000000-0000-4000-8000-000000000002';
const ORDER = '80000000-0000-4000-8000-000000000001';

class Redirect extends Error {
  constructor(public url: string) { super(`redirect ${url}`); }
}

type RpcResult = { data?: unknown; error?: { code?: string; message: string } | null };
type Call = { name: string; args?: any };

const fake = {
  // Server (cookie) client
  claims: null as { sub: string } | null,
  user: null as { id: string } | null,
  rpc: (_name: string, _args?: any): RpcResult | Promise<RpcResult> => ({ data: null, error: null }),
  exchangeError: null as { message: string } | null,
  serverCalls: [] as Call[],
  // Cookie jar
  cookies: new Map<string, string>(),
  cookieSets: [] as { name: string; value: string; options?: any }[],
  // Ephemeral supervisor client (approveRefund)
  supervisorSignInError: null as { message: string } | null,
  supervisorRpc: (_name: string, _args?: any): RpcResult | Promise<RpcResult> => ({ error: null }),
  supervisorCalls: [] as Call[],
  // Service-role admin client
  adminCreated: 0,
  adminCalls: [] as { table: string; op: string; payload?: any }[],
  adminAuthCalls: [] as Call[],
  adminCreateUserError: null as { message: string } | null,
  adminExistingUsers: [] as { id: string; email: string }[],
  adminFailOn: null as null | ((table: string, op: string) => boolean),
};

function resetFake() {
  fake.claims = null;
  fake.user = null;
  fake.rpc = () => ({ data: null, error: null });
  fake.exchangeError = null;
  fake.serverCalls = [];
  fake.cookies = new Map();
  fake.cookieSets = [];
  fake.supervisorSignInError = null;
  fake.supervisorRpc = () => ({ error: null });
  fake.supervisorCalls = [];
  fake.adminCreated = 0;
  fake.adminCalls = [];
  fake.adminAuthCalls = [];
  fake.adminCreateUserError = null;
  fake.adminExistingUsers = [];
  fake.adminFailOn = null;
}

function serverClient() {
  return {
    auth: {
      getClaims: async () => ({ data: fake.claims ? { claims: fake.claims } : null, error: null }),
      getUser: async () => ({ data: { user: fake.user }, error: null }),
      exchangeCodeForSession: async (code: string) => {
        fake.serverCalls.push({ name: 'exchangeCodeForSession', args: code });
        return { error: fake.exchangeError };
      },
      signOut: async () => ({ error: null }),
    },
    rpc: async (name: string, args?: any) => {
      fake.serverCalls.push({ name, args });
      const result = await fake.rpc(name, args);
      return { data: result.data ?? null, error: result.error ?? null };
    },
  };
}

function supervisorClient() {
  return {
    auth: {
      signInWithPassword: async (args: any) => {
        fake.supervisorCalls.push({ name: 'signInWithPassword', args });
        return { error: fake.supervisorSignInError };
      },
      signOut: async (args: any) => {
        fake.supervisorCalls.push({ name: 'signOut', args });
        return { error: null };
      },
    },
    rpc: async (name: string, args?: any) => {
      fake.supervisorCalls.push({ name, args });
      const result = await fake.supervisorRpc(name, args);
      return { data: result.data ?? null, error: result.error ?? null };
    },
  };
}

function adminClient() {
  fake.adminCreated++;
  const from = (table: string) => {
    let op = 'select';
    const result = () => {
      if (fake.adminFailOn?.(table, op)) return { data: null, error: { message: `${table} ${op} failed` } };
      if (op === 'select' && table === 'states') return { data: { id: 'state-29', code: '29' }, error: null };
      if (op === 'select' && table === 'subscription_plans') return { data: [{ id: 'plan-growth', code: 'growth' }], error: null };
      if (op === 'select' && table === 'roles') return { data: { id: 'role-owner' }, error: null };
      return { data: { id: crypto.randomUUID() }, error: null };
    };
    const builder: any = {
      select: () => builder, eq: () => builder, is: () => builder,
      insert: (payload: any) => { op = 'insert'; fake.adminCalls.push({ table, op, payload }); return builder; },
      upsert: (payload: any) => { op = 'upsert'; fake.adminCalls.push({ table, op, payload }); return builder; },
      update: (payload: any) => { op = 'update'; fake.adminCalls.push({ table, op, payload }); return builder; },
      delete: () => { op = 'delete'; fake.adminCalls.push({ table, op }); return builder; },
      single: async () => result(),
      maybeSingle: async () => result(),
      then: (resolve: any, reject: any) => Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  };
  return {
    from,
    auth: {
      admin: {
        createUser: async (args: any) => {
          fake.adminAuthCalls.push({ name: 'createUser', args });
          return fake.adminCreateUserError
            ? { data: { user: null }, error: fake.adminCreateUserError }
            : { data: { user: { id: crypto.randomUUID() } }, error: null };
        },
        listUsers: async () => ({ data: { users: fake.adminExistingUsers }, error: null }),
        deleteUser: async (id: string) => {
          fake.adminAuthCalls.push({ name: 'deleteUser', args: { id } });
          return { data: {}, error: null };
        },
        updateUserById: async (id: string, args: any) => {
          fake.adminAuthCalls.push({ name: 'updateUserById', args: { id, ...args } });
          return { data: {}, error: null };
        },
      },
    },
  };
}

const cookieStore = {
  get: (name: string) => (fake.cookies.has(name) ? { name, value: fake.cookies.get(name)! } : undefined),
  getAll: () => [...fake.cookies].map(([name, value]) => ({ name, value })),
  set: (name: string, value: string, options?: any) => { fake.cookieSets.push({ name, value, options }); fake.cookies.set(name, value); },
  delete: (name: string) => { fake.cookies.delete(name); },
};

const mockOptions = (exports: Record<string, unknown>) => ({ namedExports: exports });
mock.module('next/headers', mockOptions({ cookies: async () => cookieStore }));
mock.module('next/navigation', mockOptions({ redirect: (url: string) => { throw new Redirect(url); } }));
mock.module('next/cache', mockOptions({ revalidatePath: () => undefined }));
mock.module('../../lib/supabase/server.ts', mockOptions({ createClient: async () => serverClient() }));
mock.module('../../lib/supabase/admin.ts', mockOptions({ createAdminClient: () => adminClient() }));
mock.module('@supabase/supabase-js', mockOptions({ createClient: () => supervisorClient() }));

let access: typeof import('../../lib/auth/operationalAccess');
let supervisor: typeof import('../../app/operations/supervisor');
let outlet: typeof import('../../app/operations/outlet');
let admin: typeof import('../../app/admin/actions');
let callback: typeof import('../../app/auth/callback/route');

const env = process.env as Record<string, string | undefined>;
const originalNodeEnv = env.NODE_ENV;

async function redirectOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Redirect) return error.url;
    throw error;
  }
  return null;
}

function session(permissions: string[], outletId = OUTLET) {
  return { userId: 'p1', role: 'cashier', outletId, tenantId: 't1', effectivePermissions: permissions };
}

before(async () => {
  env.NEXT_PUBLIC_SUPABASE_URL = 'http://supabase.test';
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
  access = await import('../../lib/auth/operationalAccess');
  supervisor = await import('../../app/operations/supervisor');
  outlet = await import('../../app/operations/outlet');
  admin = await import('../../app/admin/actions');
  callback = await import('../../app/auth/callback/route');
});
beforeEach(() => {
  resetFake();
  env.NODE_ENV = originalNodeEnv;
  delete env.SUPABASE_SERVICE_ROLE_KEY;
});

describe('CT-ACC getOperationalAccess and requireOperationalAccess', () => {
  test('CT-ACC-00 signed out returns null without calling any RPC', async () => {
    assert.equal(await access.getOperationalAccess(), null);
    assert.deepEqual(fake.serverCalls, []);
  });

  test('CT-ACC-01 an outlet cookie that is not a UUID is ignored', async () => {
    fake.claims = { sub: 'u1' };
    fake.cookies.set(access.OUTLET_COOKIE, "x' OR 1=1 --");
    fake.rpc = (name) => (name === 'get_pos_session' ? { data: session(['pos.access']) } : { data: [] });
    const result = await access.getOperationalAccess();
    assert.equal(result?.outletId, OUTLET);
    const sessionCall = fake.serverCalls.find((c) => c.name === 'get_pos_session');
    assert.deepEqual(sessionCall?.args, {});
  });

  test('CT-ACC-02 an outlet cookie that is no longer valid falls back to the default outlet', async () => {
    fake.claims = { sub: 'u1' };
    fake.cookies.set(access.OUTLET_COOKIE, OTHER_OUTLET);
    fake.rpc = (name, args) => {
      if (name === 'get_pos_outlets') return { data: [{ id: OUTLET, name: 'Main' }] };
      return { data: args?.p_outlet ? null : session(['pos.access']) };
    };
    const result = await access.getOperationalAccess();
    assert.equal(result?.outletId, OUTLET);
    assert.deepEqual(result?.availableOutlets, [{ id: OUTLET, name: 'Main' }]);
    const calls = fake.serverCalls.filter((c) => c.name === 'get_pos_session').map((c) => c.args);
    assert.deepEqual(calls, [{ p_outlet: OTHER_OUTLET }, undefined]);
  });

  test('CT-ACC-03 an RPC error throws "Outlet access could not be loaded."', async () => {
    fake.claims = { sub: 'u1' };
    fake.rpc = (name) => (name === 'get_pos_outlets' ? { error: { message: 'boom' } } : { data: session([]) });
    await assert.rejects(access.getOperationalAccess(), /Outlet access could not be loaded\./);
  });

  test('CT-ACC-04 requireOperationalAccess redirects without a session or a permission', async () => {
    assert.equal(await redirectOf(access.requireOperationalAccess('pos.access')), '/login?error=outlet');
    fake.claims = { sub: 'u1' };
    fake.rpc = (name) => (name === 'get_pos_session' ? { data: session(['kds.access']) } : { data: [] });
    assert.equal(await redirectOf(access.requireOperationalAccess('pos.access')), '/access-denied');
    const granted = await access.requireOperationalAccess('kds.access');
    assert.equal(granted.outletId, OUTLET);
  });
});

describe('CT-ACT approveRefund (supervisor step-up)', () => {
  const valid = {
    orderId: ORDER, email: 'manager@tikkit.test', password: 'secret', reason: 'Customer changed mind',
    reference: '', cancelTicket: false,
  };
  const signedInAs = (permissions: string[]) => {
    fake.claims = { sub: 'u1' };
    fake.rpc = (name) => (name === 'get_pos_session' ? { data: session(permissions) } : { data: [] });
  };

  test('CT-ACT-01 invalid input is refused with the credentials message', async () => {
    signedInAs(['orders.view']);
    const message = 'Enter the supervisor credentials and a refund reason.';
    for (const input of [
      { ...valid, orderId: 'not-a-uuid' }, { ...valid, email: 'nope' }, { ...valid, password: '' },
      { ...valid, reason: '   ' }, { ...valid, reason: 'x'.repeat(501) }, { ...valid, reference: 'r'.repeat(81) },
    ]) {
      assert.deepEqual(await supervisor.approveRefund(input), { error: message });
    }
    assert.deepEqual(fake.supervisorCalls, []);
  });

  test('CT-ACT-02 an operator without orders.view (or kds.access to cancel a ticket) is refused before sign-in', async () => {
    signedInAs(['pos.access']);
    const refused = { error: 'This workspace does not grant access to this operation.' };
    assert.deepEqual(await supervisor.approveRefund(valid), refused);
    signedInAs(['orders.view']);
    assert.deepEqual(await supervisor.approveRefund({ ...valid, cancelTicket: true }), refused);
    assert.deepEqual(fake.supervisorCalls, []);
  });

  test('CT-ACT-03 a wrong supervisor password never reaches pos_refund', async () => {
    signedInAs(['orders.view']);
    fake.supervisorSignInError = { message: 'Invalid login credentials' };
    const result = await supervisor.approveRefund(valid);
    assert.match(result.error ?? '', /^Supervisor sign-in failed/);
    assert.ok(!fake.supervisorCalls.some((c) => c.name === 'pos_refund'));
  });

  test('CT-ACT-04 the temporary supervisor session is signed out even when the refund RPC throws', async () => {
    signedInAs(['orders.view']);
    fake.supervisorRpc = () => { throw new Error('network down'); };
    await assert.rejects(supervisor.approveRefund(valid), /network down/);
    assert.deepEqual(fake.supervisorCalls.at(-1), { name: 'signOut', args: { scope: 'local' } });
  });

  test('CT-ACT-04b database refusals pass through; other errors are generic; success signs out', async () => {
    signedInAs(['orders.view']);
    fake.supervisorRpc = () => ({ error: { code: '42501', message: 'Refund approval requires a supervisor assigned to this outlet' } });
    assert.deepEqual(await supervisor.approveRefund(valid), { error: 'Refund approval requires a supervisor assigned to this outlet' });
    fake.supervisorRpc = () => ({ error: { code: 'XX000', message: 'internal detail' } });
    assert.deepEqual(await supervisor.approveRefund(valid), { error: 'Could not record the refund. Check the order before retrying.' });
    fake.supervisorRpc = () => ({ error: null });
    assert.deepEqual(await supervisor.approveRefund(valid), {});
    assert.equal(fake.supervisorCalls.filter((c) => c.name === 'signOut').length, 3);
  });

  test('CT-ACT-05 the outlet comes from the operator session, never from the request', async () => {
    signedInAs(['orders.view']);
    await supervisor.approveRefund({ ...valid, outletId: OTHER_OUTLET, p_outlet: OTHER_OUTLET } as any);
    const refund = fake.supervisorCalls.find((c) => c.name === 'pos_refund');
    assert.equal(refund?.args.p_outlet, OUTLET);
    assert.equal(refund?.args.p_order, ORDER);
  });
});

describe('CT-ACT switchOutlet', () => {
  const form = (value: string) => { const f = new FormData(); f.set('outlet', value); return f; };

  test('CT-ACT-06 a non-UUID or an outlet the user does not belong to is refused and no cookie is set', async () => {
    fake.user = { id: 'u1' };
    assert.equal(await redirectOf(outlet.switchOutlet(form('../admin'))), '/access-denied');
    fake.rpc = () => ({ data: null });
    assert.equal(await redirectOf(outlet.switchOutlet(form(OTHER_OUTLET))), '/access-denied');
    fake.user = null;
    assert.equal(await redirectOf(outlet.switchOutlet(form(OTHER_OUTLET))), '/login');
    assert.deepEqual(fake.cookieSets, []);
  });

  test('CT-ACT-07 a valid switch sets an HttpOnly, SameSite=lax cookie, Secure in production', async () => {
    fake.user = { id: 'u1' };
    fake.rpc = () => ({ data: session(['pos.access'], OTHER_OUTLET) });
    env.NODE_ENV = 'production';
    assert.equal(await redirectOf(outlet.switchOutlet(form(OTHER_OUTLET))), '/');
    assert.deepEqual(fake.cookieSets, [{
      name: 'tikkit_outlet', value: OTHER_OUTLET,
      options: { httpOnly: true, sameSite: 'lax', secure: true, path: '/' },
    }]);
  });
});

describe('CT-ACT platform admin actions', () => {
  const onboardInput = {
    name: 'QA Outlet', brandName: 'QA Brand', slug: 'qa-brand', address: '1 Test Rd', city: 'Bengaluru',
    phone: '+91 80 0000 0000', email: 'outlet@qa.test', features: {},
    ownerName: 'QA Owner', ownerEmail: 'owner@qa.test', ownerPassword: 'new-password-123',
  };
  const asSuperAdmin = (allowed: boolean) => {
    fake.user = { id: 'admin-user' };
    fake.rpc = (name) => (name === 'is_platform_super_admin' ? { data: allowed } : { data: null });
  };

  test('CT-ACT-08 a caller who is not a super admin is refused by every admin action', async () => {
    asSuperAdmin(false);
    env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
    const refused = { success: false, error: 'Platform super admin access required' };
    assert.deepEqual(await admin.onboardOwnerAndOutletAction(onboardInput as any), refused);
    assert.deepEqual(await admin.addOutletToTenantAction({ ...onboardInput, tenantId: OUTLET } as any), refused);
    assert.deepEqual(await admin.updateOutletConfigAction(OUTLET, {}), refused);
    assert.deepEqual(await admin.deleteOutletAction(OUTLET), refused);
    assert.deepEqual(await admin.seedDemoOrdersAction(OUTLET), refused);
    assert.deepEqual(await admin.switchAdminOutletAction(OUTLET), refused);
    assert.equal(fake.adminCreated, 0, 'the service-role client is never created');
    assert.deepEqual(fake.cookieSets, []);
    // Tenant create/update rely on the database function's own check (42501) and send the caller away.
    fake.rpc = (name) => (name === 'manage_platform_tenant' ? { error: { code: '42501', message: 'denied' } } : { data: null });
    const tenantForm = new FormData();
    tenantForm.set('name', 'X'); tenantForm.set('slug', 'x'); tenantForm.set('reason', 'test');
    assert.equal(await redirectOf(admin.createTenant(tenantForm)), '/access-denied');
  });

  test('CT-ACT-09 onboarding with an email that already has a login is refused', async () => {
    asSuperAdmin(true);
    env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
    fake.adminCreateUserError = { message: 'A user with this email address has already been registered' };
    fake.adminExistingUsers = [{ id: 'existing-user', email: 'owner@qa.test' }];
    const result = await admin.onboardOwnerAndOutletAction(onboardInput as any);
    assert.ok(!fake.adminAuthCalls.some((c) => c.name === 'updateUserById'), 'the existing password must not be changed');
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /A login already exists for this email/);
    assert.ok(!fake.adminCalls.some((c) => c.op === 'insert'), 'nothing is created');
  });

  test('CT-ACT-10 a failed outlet insert leaves no tenant behind', async () => {
    asSuperAdmin(true);
    env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
    fake.adminFailOn = (table, op) => table === 'outlets' && op === 'insert';
    const result = await admin.onboardOwnerAndOutletAction(onboardInput as any);
    assert.equal(result.success, false);
    const tenantInserted = fake.adminCalls.some((c) => c.table === 'tenants' && c.op === 'insert');
    const tenantRemoved = fake.adminCalls.some((c) => c.table === 'tenants' && c.op === 'delete');
    assert.ok(!tenantInserted || tenantRemoved, 'tenant (and subscription) must be rolled back');
    assert.ok(fake.adminAuthCalls.some((c) => c.name === 'deleteUser'), 'the new owner login is removed');
    assert.equal(result.error, 'Could not create the outlet. Try again.', 'no raw database message');
  });

  test('CT-ACT-10b a failure after the outlet exists removes the outlet settings, the business and the login', async () => {
    asSuperAdmin(true);
    env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
    fake.adminFailOn = (table, op) => table === 'staff_pins' && op === 'upsert';
    const result = await admin.onboardOwnerAndOutletAction(onboardInput as any);
    assert.deepEqual(result, { success: false, error: 'Could not save the owner PIN.' });
    const deletes = fake.adminCalls.filter((c) => c.op === 'delete').map((c) => c.table);
    assert.deepEqual(deletes, ['pos_preferences', 'tenants', 'profiles']);
    assert.ok(fake.adminAuthCalls.some((c) => c.name === 'deleteUser'));
    assert.ok(!fake.adminCalls.some((c) => c.table === 'audit_logs'), 'no onboarding audit row for a failed onboarding');
  });

  test('CT-ACT-11 a malformed GSTIN or FSSAI is reported, not silently dropped', async () => {
    asSuperAdmin(true);
    env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
    for (const [field, value, message] of [
      ['gstin', '29ABCDE', /valid 15-character GSTIN/],
      ['gstin', '29AABCS1429B1Z8X', /valid 15-character GSTIN/],
      ['fssai', '123', /14-digit FSSAI/],
      ['stateCode', '27', /state code/],
    ] as const) {
      const result = await admin.onboardOwnerAndOutletAction({ ...onboardInput, gstin: '29AABCS1429B1Z8', [field]: value } as any);
      assert.equal(result.success, false, `${field} ${value}`);
      assert.match(result.error ?? '', message);
    }
    assert.equal(fake.adminAuthCalls.length, 0, 'refused before any login is created');
    // A lower-case GSTIN with spaces around it is accepted and saved upper-case.
    const ok = await admin.onboardOwnerAndOutletAction({ ...onboardInput, gstin: ' 29aabcs1429b1z8 ', fssai: '12345678901234' } as any);
    assert.equal(ok.success, true);
    assert.equal(fake.adminCalls.find((c) => c.table === 'outlet_gst_registrations')?.payload.gstin, '29AABCS1429B1Z8');
    assert.equal(fake.adminCalls.find((c) => c.table === 'outlet_business_profiles')?.payload.fssai_number, '12345678901234');
  });
});

describe('CT-CB /auth/callback', () => {
  const get = (query: string) => callback.GET(new NextRequest(new URL('/auth/callback' + query, 'http://pos.localhost')));
  const locationOf = async (query: string) => {
    const response = await get(query);
    assert.equal(response.status, 303);
    return response.headers.get('location');
  };

  test('CT-CB-01 no code, or a failed exchange, goes to /login?error=recovery', async () => {
    assert.equal(await locationOf(''), '/login?error=recovery');
    fake.exchangeError = { message: 'expired' };
    assert.equal(await locationOf('?code=abc'), '/login?error=recovery');
  });

  test('CT-CB-02 an accepted invitation goes to /auth/reset', async () => {
    fake.rpc = () => ({ data: null, error: null });
    assert.equal(await locationOf('?code=abc&invite=token-1'), '/auth/reset');
    assert.deepEqual(fake.serverCalls.find((c) => c.name === 'accept_staff_invitation')?.args, { p_token: 'token-1' });
  });

  test('CT-CB-03 a rejected invitation goes to /join?expired=1', async () => {
    fake.rpc = () => ({ error: { code: 'P0001', message: 'Invitation expired or email does not match' } });
    assert.equal(await locationOf('?code=abc&invite=token-1'), '/join?expired=1');
  });

  test('CT-CB-04 next and redirect parameters are ignored', async () => {
    const allowed = new Set(['/auth/reset', '/join?expired=1', '/login?error=recovery']);
    for (const query of [
      '?code=abc&next=https://evil.test', '?code=abc&redirect=//evil.test', '?next=/admin',
      '?code=abc&invite=t&redirect_to=https://evil.test',
    ]) {
      assert.ok(allowed.has((await locationOf(query))!), query);
    }
  });
});
