import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getOperationalAccess } from '@/lib/auth/operationalAccess';
import { razorpayConfig } from '@/lib/billing/razorpay';
import { BILLING_STATE_LABELS, lastDayCovered } from '@/lib/billing/notice';
import { formatINR } from '@/utils/formatters';
import { startRazorpayCheckout } from './actions';
import { renewalSummary, type OwnerBilling } from './billing';

const MESSAGES: Record<string, string> = {
  invalid: 'Choose a plan and try again.',
  unavailable: 'Online payment is not available right now. Contact the TIKKIT team to renew.',
  running: 'Automatic renewal is already set up for this business.',
  fit: 'That plan does not cover the outlets and staff accounts you already have. Choose a larger plan.',
  razorpay: 'Razorpay could not start the payment. Try again in a few minutes.',
};
const RUNNING = ['authenticated', 'active', 'pending', 'halted', 'paused'];

export default async function OwnerBillingPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const access = await getOperationalAccess();
  if (!access) redirect('/login');
  const supabase = await createClient();
  const [{ data, error }, feedback] = await Promise.all([
    supabase.rpc('get_owner_billing', { p_outlet: access.outletId }),
    searchParams,
  ]);
  if (error?.code === '42501') redirect('/access-denied');
  if (error || !data) throw new Error('Billing is unavailable.');
  const billing = data as OwnerBilling;
  const config = razorpayConfig();
  const payable = (billing.plans ?? []).filter((plan) =>
    config?.plans[plan.code] && billing.outlets <= plan.maxOutlets && billing.users <= plan.maxUsers);
  const canStart = payable.length > 0 && !(billing.providerStatus && RUNNING.includes(billing.providerStatus));
  const message = feedback.error ? MESSAGES[feedback.error] ?? MESSAGES.unavailable : null;

  return (
    <main className="mx-auto grid max-w-2xl gap-6 p-8 text-slate-900">
      <header>
        <Link href="/owner" className="text-sm underline">Owner dashboard</Link>
        <h1 className="mt-2 text-2xl font-semibold">Billing</h1>
      </header>
      {message && <p role="alert" className="text-red-700">{message}</p>}
      <section className="grid gap-2 tikkit-card p-5">
        <h2 className="text-lg font-semibold">{billing.planName ?? 'No plan'} · {BILLING_STATE_LABELS[billing.state]}</h2>
        {billing.periodEnd && (
          <p>{billing.state === 'trial' || billing.state === 'trial_ended' ? 'Free trial until' : 'Paid until'} {lastDayCovered(billing.periodEnd)}</p>
        )}
        <p>Outlets {billing.outlets}{billing.maxOutlets != null && ` of ${billing.maxOutlets}`} · Staff accounts {billing.users}{billing.maxUsers != null && ` of ${billing.maxUsers}`}</p>
        <p>{renewalSummary(billing.providerStatus)}</p>
        {billing.checkoutUrl && (
          <a href={billing.checkoutUrl} className="w-fit underline" rel="noopener noreferrer">Continue to Razorpay</a>
        )}
      </section>
      {canStart ? (
        <form action={startRazorpayCheckout} className="grid gap-3 tikkit-card p-5">
          <h2 className="text-lg font-semibold">Pay with Razorpay</h2>
          <p className="text-sm text-slate-600">
            Pay by card or UPI AutoPay; Razorpay then renews the plan every month. If you are already paid up or on a free trial,
            the first charge is made when that period ends.
          </p>
          <fieldset className="grid gap-2">
            <legend className="font-medium">Plan</legend>
            {payable.map((plan) => (
              <label key={plan.code} className="flex items-center gap-2">
                <input type="radio" name="plan" value={plan.code} required defaultChecked={plan.code === billing.plan} />
                {plan.name} · {formatINR(plan.priceMonthly)} a month · {plan.maxOutlets} outlets, {plan.maxUsers} staff accounts
              </label>
            ))}
          </fieldset>
          <button className="w-fit tikkit-button tikkit-button-primary">Continue to Razorpay</button>
        </form>
      ) : !config ? (
        <p className="tikkit-card p-5">Online payment is not set up yet. Contact the TIKKIT team to renew.</p>
      ) : null}
    </main>
  );
}
