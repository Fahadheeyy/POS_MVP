import bcrypt from 'bcryptjs';
import { z } from 'zod';

export const GENERIC_STAFF_CREATE_ERROR =
  'Unable to create this staff account. Verify the details or use a different work email.';

export const createStaffSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  password: z.string().min(6).max(200),
  phone: z.string().trim().max(20).optional().default(''),
  title: z.string().trim().max(80).optional().default(''),
  role: z.enum(['manager', 'cashier', 'kitchen']),
  pin: z.string().regex(/^[0-9]{4}$/).optional().default('1234'),
});

export type CreateStaffInput = z.input<typeof createStaffSchema>;

export interface StaffProvisionAccess {
  role: string;
  title?: string;
  tenantId: string;
  outletId: string;
}

export interface StaffAdminClient {
  auth: {
    admin: {
      createUser: (attrs: {
        email: string;
        password: string;
        email_confirm: boolean;
        user_metadata: { name: string };
      }) => Promise<{ data: { user: { id: string } | null } | null; error: { message?: string } | null }>;
      deleteUser?: (id: string) => Promise<unknown>;
    };
  };
  from: (table: string) => any;
}

/**
 * Provision a brand-new outlet staff Auth account, profile, memberships, and terminal PIN.
 * Existing Auth accounts and profiles are never looked up or overwritten on email conflict.
 */
export async function provisionOutletStaff(
  rawInput: CreateStaffInput,
  access: StaffProvisionAccess,
  admin: StaffAdminClient
): Promise<{ success: boolean; error?: string }> {
  const parsed = createStaffSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || 'Check all staff details.' };
  }

  const d = parsed.data;
  const canCreateManager = access.role === 'owner' || access.title === 'Platform Super Admin';
  if (d.role === 'manager' && !canCreateManager) {
    return { success: false, error: 'Only an outlet owner can add a Store Manager.' };
  }

  const normalizedEmail = d.email.trim().toLowerCase();

  // Require a fresh Auth user; reject failures without inspecting or modifying existing users.
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: normalizedEmail,
    password: d.password,
    email_confirm: true,
    user_metadata: { name: d.name },
  });

  if (createErr || !created?.user?.id) {
    return { success: false, error: GENERIC_STAFF_CREATE_ERROR };
  }

  const authUserId = created.user.id;
  const cleanupAuthUser = async () => {
    try {
      await admin.auth.admin.deleteUser?.(authUserId);
    } catch {
      // Best-effort rollback of the newly created auth user.
    }
  };

  const { data: roleRow } = await admin
    .from('roles')
    .select('id')
    .eq('code', d.role)
    .is('tenant_id', null)
    .single();
  if (!roleRow) {
    await cleanupAuthUser();
    return { success: false, error: 'Role definition not found.' };
  }

  const defaultTitle =
    d.title || (d.role === 'manager' ? 'Store Manager' : d.role === 'kitchen' ? 'Kitchen Staff' : 'Cashier');
  const initials = d.name.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase() || 'ST';

  // Insert rather than upsert so pre-existing profiles can never be reassigned on email collision.
  const { data: profile, error: profErr } = await admin
    .from('profiles')
    .insert({
      auth_user_id: authUserId,
      email: normalizedEmail,
      name: d.name,
      phone: d.phone || null,
      avatar_initials: initials,
      title: defaultTitle,
      is_active: true,
    })
    .select('id')
    .single();

  if (profErr || !profile) {
    await cleanupAuthUser();
    return { success: false, error: GENERIC_STAFF_CREATE_ERROR };
  }

  // Every write after the profile must succeed, or the half-made account is removed: deleting the
  // profile also removes its memberships and PIN (ON DELETE CASCADE). The plan's staff limit
  // (migration 00034) refuses the outlet membership; its message is shown as is.
  const rollback = async (error: { message?: string } | null) => {
    await admin.from('profiles').delete().eq('id', profile.id);
    await cleanupAuthUser();
    const message = error?.message ?? '';
    return { success: false, error: message.includes('plan allows') ? message : GENERIC_STAFF_CREATE_ERROR };
  };

  const tenantMembership = await admin.from('tenant_memberships').upsert(
    {
      tenant_id: access.tenantId,
      profile_id: profile.id,
      is_owner: false,
    },
    { onConflict: 'tenant_id,profile_id' }
  );
  if (tenantMembership.error) return rollback(tenantMembership.error);

  const outletMembership = await admin.from('outlet_memberships').upsert(
    {
      outlet_id: access.outletId,
      profile_id: profile.id,
      role_id: roleRow.id,
      is_primary: true,
      status: 'active',
    },
    { onConflict: 'outlet_id,profile_id' }
  );
  if (outletMembership.error) return rollback(outletMembership.error);

  const pinHash = await bcrypt.hash(d.pin, 10);
  const pin = await admin.from('staff_pins').upsert(
    {
      profile_id: profile.id,
      outlet_id: access.outletId,
      pin_hash: pinHash,
    },
    { onConflict: 'profile_id,outlet_id' }
  );
  if (pin.error) return rollback(pin.error);

  const audit = await admin.from('audit_logs').insert({
    tenant_id: access.tenantId,
    outlet_id: access.outletId,
    action: 'staff.created',
    entity_type: 'profile',
    entity_id: profile.id,
    new_values: { email: normalizedEmail, role: d.role, name: d.name },
    metadata: { actor_role: access.role },
  });
  if (audit.error) return rollback(audit.error);

  return { success: true };
}
