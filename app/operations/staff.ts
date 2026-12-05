'use server';

import { revalidatePath } from 'next/cache';
import { requireOperationalAccess } from '@/lib/auth/operationalAccess';
import { createAdminClient } from '@/lib/supabase/admin';
import { provisionOutletStaff, type CreateStaffInput } from '@/lib/operations/provisionStaff';

export async function createOutletStaffAction(
  rawInput: CreateStaffInput
): Promise<{ success: boolean; error?: string }> {
  const access = await requireOperationalAccess('staff.manage');

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { success: false, error: 'Direct account creation requires SUPABASE_SERVICE_ROLE_KEY on the server. Use the invite link instead.' };
  }

  const admin = createAdminClient();
  const result = await provisionOutletStaff(rawInput, access, admin);
  if (result.success) {
    revalidatePath('/manager');
  }
  return result;
}
