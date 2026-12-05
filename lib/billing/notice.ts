/** What public.tenant_billing_state (migration 00034) returns. */
export interface BillingState {
  state: 'active' | 'past_due' | 'trial' | 'grace' | 'trial_ended' | 'lapsed' | 'suspended' | 'canceled' | 'none';
  canSell: boolean;
  status?: string;
  plan?: string;
  planName?: string;
  /** First instant after the paid (or trial) period, as a timestamp. */
  periodEnd?: string;
  graceEndsAt?: string | null;
  maxOutlets?: number;
  maxUsers?: number;
  outlets: number;
  users: number;
}

export interface BillingNotice {
  tone: 'warning' | 'blocked';
  title: string;
  detail: string;
}

const DAY = 86_400_000;
const WARN_DAYS = 7;
const RECORDS_STILL_OPEN = 'Orders, refunds, the kitchen display and reports still work.';

/** "12 Jan 2027" in India time for the last day covered by a period ending at `end`. */
export function lastDayCovered(end: string): string {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
    .format(new Date(new Date(end).getTime() - 1));
}

/** The same last day as YYYY-MM-DD (India time), for a date input. */
export function lastDayCoveredIso(end: string): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata' })
    .format(new Date(new Date(end).getTime() - 1));
}

export const BILLING_STATE_LABELS: Record<BillingState['state'], string> = {
  active: 'Active', past_due: 'Payment overdue', trial: 'Free trial', grace: 'Overdue, in 7-day grace period',
  trial_ended: 'Trial ended: sales paused', lapsed: 'Lapsed: sales paused', suspended: 'Suspended: sales paused',
  canceled: 'Cancelled: sales paused', none: 'No subscription: sales paused',
};

/** The banner the register shows for a subscription, or null when there is nothing to say. */
export function billingNotice(billing: BillingState | null, now = new Date()): BillingNotice | null {
  if (!billing) return null;
  const blocked = (title: string): BillingNotice => ({
    tone: 'blocked', title, detail: `New sales are paused. ${RECORDS_STILL_OPEN} Renew the subscription to start selling again.`,
  });
  switch (billing.state) {
    case 'none': return blocked('No subscription plan is set up for this business');
    case 'trial_ended': return blocked('Your free trial has ended');
    case 'lapsed': return blocked('Your subscription has lapsed');
    case 'suspended': return blocked('Your subscription is suspended');
    case 'canceled': return blocked('Your subscription was cancelled');
    case 'grace': return {
      tone: 'warning',
      title: `Payment overdue: billing stops after ${lastDayCovered(billing.graceEndsAt!)}`,
      detail: `Your paid period ended on ${lastDayCovered(billing.periodEnd!)}. Renew to keep taking orders.`,
    };
    case 'past_due': return {
      tone: 'warning',
      title: 'Payment overdue',
      detail: `Renew before ${lastDayCovered(billing.periodEnd!)} to keep taking orders without interruption.`,
    };
  }
  if (!billing.periodEnd || new Date(billing.periodEnd).getTime() - now.getTime() > WARN_DAYS * DAY) return null;
  return billing.state === 'trial'
    ? { tone: 'warning', title: `Your free trial ends on ${lastDayCovered(billing.periodEnd)}`, detail: 'Choose a plan to keep taking orders after that.' }
    : { tone: 'warning', title: `Your subscription is paid until ${lastDayCovered(billing.periodEnd)}`, detail: 'Renew to keep taking orders after that.' };
}
