import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import {
  provisionOutletStaff,
  type CreateStaffInput,
  type StaffAdminClient,
} from '../../lib/operations/provisionStaff';

type Handler = (op: string, payload?: unknown) => { data: unknown; error: unknown } | undefined;

// Fake Supabase query builder (same approach as tests/securityHardening.test.ts).
function makeQueryMock(handlers: Record<string, Handler>) {
  return (table: string) => {
    const builder: any = {
      select() { return builder; },
      eq() { return builder; },
      is() { return builder; },
      insert(payload: unknown) {
        const res = handlers[table]?.('insert', payload) ?? { data: { id: `${table}-1` }, error: null };
        return Object.assign(Promise.resolve(res), {
          select: () => ({ single: async () => res }),
        });
      },
      upsert(payload: unknown) {
        const res = handlers[table]?.('upsert', payload) ?? { data: { id: `${table}-1` }, error: null };
        return Promise.resolve(res);
      },
      delete() {
        handlers[table]?.('delete');
        return builder;
      },
      single() {
        return Promise.resolve(handlers[table]?.('single') ?? { data: { id: `${table}-role-id` }, error: null });
      },
    };
    return builder;
  };
}

interface Recorder {
  createUserCalls: number;
  deletedUsers: string[];
  writes: Array<{ table: string; op: string; payload: any }>;
}

function fakeAdmin(failTable?: string, failMessage?: string): { admin: StaffAdminClient; rec: Recorder } {
  const rec: Recorder = { createUserCalls: 0, deletedUsers: [], writes: [] };
  const record = (table: string): Handler => (op, payload) => {
    if (op !== 'single') rec.writes.push({ table, op, payload });
    if (table === failTable && op !== 'delete') return { data: null, error: { message: failMessage ?? `${table} write failed` } };
    if (table === 'profiles') return { data: { id: 'profile-1' }, error: null };
    if (table === 'roles') return { data: { id: 'role-cashier' }, error: null };
    return { data: null, error: null };
  };
  const admin: StaffAdminClient = {
    auth: {
      admin: {
        async createUser() {
          rec.createUserCalls += 1;
          return { data: { user: { id: 'auth-1' } }, error: null };
        },
        async deleteUser(id: string) {
          rec.deletedUsers.push(id);
        },
      },
    },
    from: makeQueryMock({
      roles: record('roles'),
      profiles: record('profiles'),
      tenant_memberships: record('tenant_memberships'),
      outlet_memberships: record('outlet_memberships'),
      staff_pins: record('staff_pins'),
      audit_logs: record('audit_logs'),
    }),
  };
  return { admin, rec };
}

const OWNER = { role: 'owner', tenantId: 'tenant-1', outletId: 'outlet-1' };

const valid: CreateStaffInput = {
  name: 'Ravi Kumar',
  email: 'ravi.kumar@example.test',
  password: 'secret1',
  role: 'cashier',
  pin: '4821',
};

test('CT-STAFF-01 invalid details are rejected before any account is created', async () => {
  const cases: Array<[string, Partial<CreateStaffInput>]> = [
    ['bad email', { email: 'not-an-email' }],
    ['5-character password', { password: 'abcde' }],
    ['3-digit PIN', { pin: '123' }],
    ['121-character name', { name: 'N'.repeat(121) }],
  ];
  for (const [label, override] of cases) {
    const { admin, rec } = fakeAdmin();
    const result = await provisionOutletStaff({ ...valid, ...override }, OWNER, admin);
    assert.equal(result.success, false, label);
    assert.ok(result.error, `${label}: has an error message`);
    assert.equal(rec.createUserCalls, 0, `${label}: createUser not called`);
    assert.deepEqual(rec.writes, [], `${label}: no table writes`);
  }

  // Boundaries that are allowed: 6-char password, 120-char name.
  const { admin, rec } = fakeAdmin();
  const ok = await provisionOutletStaff({ ...valid, password: 'abcdef', name: 'N'.repeat(120) }, OWNER, admin);
  assert.equal(ok.success, true);
  assert.equal(rec.createUserCalls, 1);
});

test('CT-STAFF-02 role owner is rejected', async () => {
  for (const actor of [OWNER, { ...OWNER, role: 'manager' }, { ...OWNER, role: 'admin', title: 'Platform Super Admin' }]) {
    const { admin, rec } = fakeAdmin();
    const result = await provisionOutletStaff({ ...valid, role: 'owner' as any }, actor, admin);
    assert.equal(result.success, false, `actor ${actor.role}`);
    assert.equal(rec.createUserCalls, 0);
    assert.deepEqual(rec.writes, []);
  }
});

test('CT-STAFF-03 membership, PIN or audit write failing after the profile is created is rolled back', async () => {
  for (const table of ['tenant_memberships', 'outlet_memberships', 'staff_pins', 'audit_logs']) {
    const { admin, rec } = fakeAdmin(table);
    const result = await provisionOutletStaff(valid, OWNER, admin);
    assert.equal(result.success, false, `${table} failure must not report success`);
    assert.ok(rec.writes.some((w) => w.table === 'profiles' && w.op === 'delete'), `${table}: profile removed`);
    assert.deepEqual(rec.deletedUsers, ['auth-1'], `${table}: auth user removed`);
  }
});

test('CT-STAFF-03b the plan staff limit message reaches the owner', async () => {
  const { admin } = fakeAdmin('outlet_memberships', 'The Starter QSR plan allows 4 staff accounts. Disable a staff account or upgrade the plan.');
  const result = await provisionOutletStaff(valid, OWNER, admin);
  assert.deepEqual(result, {
    success: false, error: 'The Starter QSR plan allows 4 staff accounts. Disable a staff account or upgrade the plan.',
  });
});

test('CT-STAFF-04 PIN is stored as a bcrypt hash with cost 10', async () => {
  const { admin, rec } = fakeAdmin();
  const result = await provisionOutletStaff(valid, OWNER, admin);
  assert.equal(result.success, true);
  const pinWrite = rec.writes.find((w) => w.table === 'staff_pins');
  assert.ok(pinWrite, 'staff_pins written');
  const hash: string = pinWrite.payload.pin_hash;
  assert.match(hash, /^\$2[ab]\$10\$/);
  assert.notEqual(hash, valid.pin);
  assert.equal(await bcrypt.compare('4821', hash), true);
  assert.equal(await bcrypt.compare('0000', hash), false);
});
