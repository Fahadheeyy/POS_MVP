import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

/**
 * Razorpay Subscriptions, server side only (uses the key secret: never import from client code) (no SDK: plain fetch with HTTP Basic auth).
 * Setup: docs/BILLING_SETUP.md. The database side is migration 00035.
 */

export type PlanCode = 'starter' | 'growth' | 'enterprise';
const PLAN_CODES: PlanCode[] = ['starter', 'growth', 'enterprise'];

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  /** Our plan code → Razorpay plan_id (test and live mode have different plans). */
  plans: Partial<Record<PlanCode, string>>;
}

/** Reads the Razorpay settings, or null when payments are not configured. */
export function razorpayConfig(env: Record<string, string | undefined> = process.env): RazorpayConfig | null {
  const keyId = env.RAZORPAY_KEY_ID?.trim();
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!keyId || !keySecret || !webhookSecret) return null;
  const plans: Partial<Record<PlanCode, string>> = {};
  for (const code of PLAN_CODES) {
    const id = env[`RAZORPAY_PLAN_${code.toUpperCase()}`]?.trim();
    if (id && /^plan_[A-Za-z0-9]{6,40}$/.test(id)) plans[code] = id;
  }
  return { keyId, keySecret, webhookSecret, plans };
}

export function planCodeFor(config: Pick<RazorpayConfig, 'plans'>, razorpayPlanId: unknown): PlanCode | null {
  return PLAN_CODES.find((code) => config.plans[code] === razorpayPlanId) ?? null;
}

/** X-Razorpay-Signature: hex HMAC-SHA256 of the raw request body with the webhook secret. */
export function verifyWebhookSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

/** What apply_razorpay_event (00035) receives: no customer email, phone, card or UPI details. */
export interface BillingEvent {
  eventId: string;
  event: string;
  createdAt: number;
  subscriptionId: string;
  status: string | null;
  planCode: PlanCode | null;
  currentEnd: number | null;
  chargeAt: number | null;
  paymentId: string | null;
  amount: number | null;
  currency: string | null;
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown) => (typeof value === 'string' && value.length <= 200 ? value : null);

/** The billing-relevant part of a subscription webhook, or null for any other event. */
export function normalizeEvent(body: unknown, eventId: string, config: Pick<RazorpayConfig, 'plans'>): BillingEvent | null {
  if (!body || typeof body !== 'object') return null;
  const event = body as { event?: unknown; created_at?: unknown; payload?: any };
  const name = str(event.event);
  const subscription = event.payload?.subscription?.entity;
  const createdAt = num(event.created_at);
  if (!name?.startsWith('subscription.') || !subscription || createdAt === null) return null;
  const subscriptionId = str(subscription.id);
  if (!subscriptionId) return null;
  const payment = event.payload?.payment?.entity;
  return {
    eventId, event: name, createdAt, subscriptionId,
    status: str(subscription.status),
    planCode: planCodeFor(config, subscription.plan_id),
    currentEnd: num(subscription.current_end),
    chargeAt: num(subscription.charge_at),
    paymentId: str(payment?.id),
    amount: num(payment?.amount),
    currency: str(payment?.currency),
  };
}

/** Razorpay's event id header, or a hash of the body when it is missing (still unique per event). */
export function eventIdFor(header: string | null, rawBody: string): string {
  if (header && /^[A-Za-z0-9_-]{1,100}$/.test(header)) return header;
  return 'body_' + createHash('sha256').update(rawBody, 'utf8').digest('hex');
}

export interface WebhookDeps {
  config: RazorpayConfig | null;
  applyEvent: (event: BillingEvent) => Promise<{ error: unknown }>;
}

/** The webhook route's logic: 2xx tells Razorpay to stop retrying; 5xx asks it to retry. */
export async function handleRazorpayWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
  if (!deps.config) return new Response('Payments are not configured', { status: 503 });
  const rawBody = await request.text();
  if (!verifyWebhookSignature(rawBody, request.headers.get('x-razorpay-signature'), deps.config.webhookSecret)) {
    return new Response('Invalid signature', { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }
  const event = normalizeEvent(body, eventIdFor(request.headers.get('x-razorpay-event-id'), rawBody), deps.config);
  if (!event) return new Response('Ignored', { status: 200 });
  const { error } = await deps.applyEvent(event);
  if (error) return new Response('Could not record the event', { status: 500 });
  return new Response('OK', { status: 200 });
}

export interface CreatedSubscription {
  id: string;
  shortUrl: string;
}

/**
 * Creates a Razorpay subscription for one of our plans. When the business is already paid
 * (or on trial) beyond tomorrow, the first charge waits until then (start_at) so nothing is
 * charged twice.
 */
export async function createRazorpaySubscription(
  config: RazorpayConfig,
  options: { plan: PlanCode; tenantId: string; paidUntil: Date | null; now?: Date },
  fetcher: typeof fetch = fetch,
): Promise<CreatedSubscription> {
  const planId = config.plans[options.plan];
  if (!planId) throw new Error('This plan is not available for online payment yet.');
  const now = options.now ?? new Date();
  const startAt = options.paidUntil && options.paidUntil.getTime() > now.getTime() + 86_400_000
    ? Math.floor(options.paidUntil.getTime() / 1000) : undefined;
  const response = await fetcher('https://api.razorpay.com/v1/subscriptions', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${config.keyId}:${config.keySecret}`).toString('base64'),
      'Content-Type': 'application/json',
    },
    // 120 monthly cycles: Razorpay charges a subscription for up to 10 years.
    body: JSON.stringify({ plan_id: planId, total_count: 120, customer_notify: true, notes: { tenant_id: options.tenantId },
      ...(startAt && { start_at: startAt }) }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => null) as { id?: unknown; short_url?: unknown } | null;
  if (!response.ok || typeof data?.id !== 'string' || typeof data.short_url !== 'string' || !data.short_url.startsWith('https://')) {
    throw new Error('Razorpay could not start the subscription. Try again in a few minutes.');
  }
  return { id: data.id, shortUrl: data.short_url };
}
