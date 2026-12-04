import type { BillingState } from '@/lib/billing/notice';

/** What public.get_owner_billing (migration 00035) returns. */
export interface OwnerBilling extends BillingState {
  tenantId: string;
  provider?: 'razorpay' | null;
  providerStatus?: string | null;
  checkoutUrl?: string | null;
  plans?: Array<{ code: 'starter' | 'growth' | 'enterprise'; name: string; priceMonthly: number; maxOutlets: number; maxUsers: number }>;
}

/** One line on how the subscription renews, from Razorpay's subscription status. */
export function renewalSummary(providerStatus: string | null | undefined): string {
  switch (providerStatus) {
    case 'created': return 'Payment not finished. Continue to Razorpay to set up automatic renewal.';
    case 'authenticated': return 'Automatic renewal is set up; the first charge is due at the end of the current period.';
    case 'active': return 'Renews automatically through Razorpay.';
    case 'pending': return 'The last automatic payment failed. Razorpay is retrying; check the email or SMS from Razorpay.';
    case 'halted': return 'Automatic payments stopped after repeated failures. Update the payment method from the Razorpay email, or contact the TIKKIT team.';
    case 'paused': return 'Automatic renewal is paused.';
    case 'cancelled': case 'completed': case 'expired': return 'Automatic renewal has ended. Start a new subscription below to keep taking orders.';
    default: return 'Not set up for automatic renewal.';
  }
}
