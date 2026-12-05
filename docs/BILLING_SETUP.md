# Billing: plans, limits and Razorpay

How a TIKKIT business pays for its plan, and what happens when it does not. Database side:
migrations `00034_plan_limits_and_subscription_status.sql` and `00035_razorpay_subscriptions.sql`.
App side: `lib/billing/`, `app/owner/billing/`, `app/api/webhooks/razorpay/route.ts`.

## What the plan controls

| | Starter | Growth | Enterprise |
|---|---|---|---|
| Outlets (not archived) | 1 | 3 | 100 |
| Staff accounts (active, counted once per person) | 4 | 15 | 200 |

Prices and limits live in `subscription_plans`. New sales stop when a trial ends, 7 days after a
paid period ends, or when the subscription is suspended or cancelled. Refunds, the kitchen
display and reports keep working.

## Two ways to renew

1. **Razorpay (automatic).** The owner opens Owner dashboard → Billing, picks a plan and pays by
   card or UPI AutoPay on Razorpay's page. Razorpay charges every month and tells TIKKIT through
   a webhook; each successful charge moves "Paid until" forward. If the business is still paid
   up or on a free trial, the first charge waits until that period ends.
2. **By hand.** The platform admin records a payment on the tenant page ("Subscription and
   billing" → status and "Paid until"). Use this for bank transfers and for anyone not on
   Razorpay.

## Setting up Razorpay

Do this in Test mode first, then repeat in Live mode with live keys.

1. **Enable Subscriptions** on the Razorpay Dashboard.
2. **Create one plan per TIKKIT plan** (Dashboard → Subscriptions → Plans): monthly period,
   interval 1. The amount is what the customer is charged, so it must match `price_monthly` in
   `subscription_plans` plus GST on the subscription fee (18% for software services; confirm
   with your accountant). Copy each `plan_...` id.
3. **Create API keys** (Dashboard → Account & Settings → API Keys).
4. **Add a webhook** (Dashboard → Account & Settings → Webhooks):
   - URL: `https://<your domain>/api/webhooks/razorpay`. It must be public; Razorpay refuses
     localhost and tunnels such as ngrok (their docs suggest zrok for local testing).
   - Secret: a long random value. It is stored only in `RAZORPAY_WEBHOOK_SECRET`.
   - Events: all `subscription.*` events (authenticated, activated, charged, pending, halted,
     paused, resumed, cancelled, completed, updated).
5. **Set the environment variables** on the server (see `.env.example`): `RAZORPAY_KEY_ID`,
   `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PLAN_STARTER`,
   `RAZORPAY_PLAN_GROWTH`, `RAZORPAY_PLAN_ENTERPRISE`, and `SUPABASE_SERVICE_ROLE_KEY`. Keys and
   plans must come from the same mode (test with test).
6. **Apply migrations** `00034` and `00035` to Supabase.

With the keys missing, the Billing page says online payment is not set up and the webhook
answers 503; nothing else changes.

## How webhook events change a subscription

| Razorpay event | TIKKIT subscription |
|---|---|
| `subscription.charged` | Active; "Paid until" moves to the later of the cycle end and next charge date (never backwards) |
| `subscription.activated`, `subscription.resumed` | Active |
| `subscription.pending`, `subscription.halted` | Payment overdue; the 7-day grace starts when the paid period ends |
| `subscription.paused` | Suspended (sales stop) |
| `subscription.cancelled`, `subscription.completed` | No change; the paid period runs out |
| `subscription.authenticated`, `subscription.updated` | Recorded only |

The plan follows the Razorpay plan the event names. Each event is applied once (Razorpay's
`x-razorpay-event-id` header), events older than the last one applied cannot undo it, and
`billing_events` keeps a copy without customer details (email, phone, card, UPI ID). Events for
a subscription no business owns are kept and marked `unknown subscription`.

## Testing in Razorpay test mode

1. As an owner on a trial or a lapsed business, open Billing → pick a plan → Continue to
   Razorpay.
2. Pay with a test card from Razorpay's docs (for example `4718 6091 0820 4366`, any future
   expiry, any CVV).
3. Within a minute "Paid until" moves forward on the Billing page and the tenant page, and the
   register banner clears. The tenant page's Recent activity lists `subscription.provider_event`.
4. On the Razorpay Dashboard, cancel the subscription: the Billing page says automatic renewal
   has ended, and "Paid until" does not change.

Still to check against a real test account (Razorpay's docs do not say): whether
`current_end` on `subscription.charged` is the end of the cycle just paid. The code takes the
later of `current_end` and `charge_at`, so either reading gives the right date.

## Not built yet

- Changing plan or cancelling from inside TIKKIT (do it on the Razorpay Dashboard; the plan
  follows the next event).
- Annual billing.
- GST invoices for the subscription fee itself (Razorpay can issue invoices; TIKKIT does not).
