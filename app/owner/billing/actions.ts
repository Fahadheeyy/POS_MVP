'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getOperationalAccess } from '@/lib/auth/operationalAccess';
import { createRazorpaySubscription, razorpayConfig } from '@/lib/billing/razorpay';
import type { OwnerBilling } from './billing';

const PATH = '/owner/billing';
// A Razorpay subscription in these states is already set up; a new one would charge twice.
const RUNNING = ['authenticated', 'active', 'pending', 'halted', 'paused'];

/** Starts a Razorpay subscription for the chosen plan and sends the owner to Razorpay to pay. */
export async function startRazorpayCheckout(formData: FormData) {
  const plan = z.enum(['starter', 'growth', 'enterprise']).safeParse(formData.get('plan'));
  if (!plan.success) redirect(`${PATH}?error=invalid`);

  const access = await getOperationalAccess();
  if (!access) redirect('/login');
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('get_owner_billing', { p_outlet: access.outletId });
  if (error?.code === '42501') redirect('/access-denied');
  if (error || !data) redirect(`${PATH}?error=unavailable`);
  const billing = data as OwnerBilling;

  const config = razorpayConfig();
  if (!config || !config.plans[plan.data] || !process.env.SUPABASE_SERVICE_ROLE_KEY) redirect(`${PATH}?error=unavailable`);
  if (billing.providerStatus && RUNNING.includes(billing.providerStatus)) redirect(`${PATH}?error=running`);
  const chosen = billing.plans?.find((item) => item.code === plan.data);
  if (!chosen || billing.outlets > chosen.maxOutlets || billing.users > chosen.maxUsers) redirect(`${PATH}?error=fit`);

  // Already paid or on trial: the first charge waits for that period to end.
  const paidUntil = billing.periodEnd && ['active', 'trial'].includes(billing.state) ? new Date(billing.periodEnd) : null;
  let checkoutUrl: string;
  try {
    const created = await createRazorpaySubscription(config, { plan: plan.data, tenantId: billing.tenantId, paidUntil });
    const { error: recordError } = await createAdminClient().rpc('record_razorpay_checkout', {
      p_tenant: billing.tenantId, p_subscription_id: created.id, p_checkout_url: created.shortUrl, p_actor: access.id,
    });
    if (recordError) throw recordError;
    checkoutUrl = created.shortUrl;
  } catch {
    redirect(`${PATH}?error=razorpay`);
  }
  redirect(checkoutUrl);
}
