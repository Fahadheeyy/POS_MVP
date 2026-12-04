-- Razorpay subscriptions: owners pay for their plan; Razorpay webhooks keep the subscription
-- that 00034 enforces up to date.
--
-- The app talks to Razorpay (lib/billing/razorpay.ts) and calls these functions with the
-- service role key only:
--   record_razorpay_checkout  links a newly created Razorpay subscription to a business
--   apply_razorpay_event      applies one verified webhook event, once
-- The app strips customer details (email, phone, card, UPI ID) from events before they reach
-- the database; billing_events keeps only what is needed to audit a billing change.
--
-- Event handling (webhooks can arrive twice and out of order):
--   subscription.charged                   status active; paid period moves forward to the
--                                          later of current_end and charge_at (never back)
--   subscription.activated / resumed       status active
--   subscription.pending / halted          status past_due (00034's 7-day grace then applies)
--   subscription.paused                    status suspended
--   subscription.cancelled / completed     no status change: the paid period runs out normally
--   subscription.authenticated / updated   recorded only
-- A status change older than the last one applied is ignored; the plan follows the Razorpay
-- plan the app maps back to a plan code.

ALTER TABLE public.tenant_subscriptions
  ADD COLUMN provider text CHECK (provider IN ('razorpay')),
  ADD COLUMN provider_subscription_id text UNIQUE,
  ADD COLUMN provider_status text,
  ADD COLUMN provider_checkout_url text,
  ADD COLUMN provider_event_at timestamptz;

CREATE TABLE public.billing_events (
  event_id text PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('razorpay')),
  event text NOT NULL,
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  provider_subscription_id text,
  details jsonb NOT NULL,
  result text NOT NULL DEFAULT 'pending',
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.billing_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_events FROM PUBLIC, anon, authenticated;
CREATE POLICY "Super admins can read billing events" ON public.billing_events
  FOR SELECT TO authenticated USING (public.is_platform_super_admin());
GRANT SELECT ON public.billing_events TO authenticated;

CREATE OR REPLACE FUNCTION public.record_razorpay_checkout(p_tenant uuid, p_subscription_id text, p_checkout_url text, p_actor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  before jsonb;
BEGIN
  IF coalesce(p_subscription_id, '') !~ '^sub_[A-Za-z0-9]{6,40}$' OR coalesce(p_checkout_url, '') !~ '^https://' THEN
    RAISE EXCEPTION 'Invalid Razorpay subscription' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object('provider_subscription_id', provider_subscription_id, 'provider_status', provider_status)
    INTO before FROM public.tenant_subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assign a plan before recording billing' USING ERRCODE = '22023';
  END IF;
  UPDATE public.tenant_subscriptions
  SET provider = 'razorpay', provider_subscription_id = p_subscription_id, provider_status = 'created',
    provider_checkout_url = p_checkout_url, provider_event_at = NULL, updated_at = now()
  WHERE tenant_id = p_tenant;
  INSERT INTO public.audit_logs (tenant_id, actor_profile_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (p_tenant, p_actor, 'subscription.checkout_started', 'tenant', p_tenant::text, before,
    jsonb_build_object('provider_subscription_id', p_subscription_id));
END;
$$;

REVOKE ALL ON FUNCTION public.record_razorpay_checkout(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_razorpay_checkout(uuid, text, text, uuid) TO service_role;

-- p_event: {eventId, event, createdAt (unix s), subscriptionId, status, planCode, currentEnd,
-- chargeAt (unix s), paymentId, amount (paise), currency}
CREATE OR REPLACE FUNCTION public.apply_razorpay_event(p_event jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_event_id text := p_event->>'eventId';
  v_event_name text := p_event->>'event';
  v_sub_id text := p_event->>'subscriptionId';
  v_event_at timestamptz := to_timestamp((p_event->>'createdAt')::double precision);
  v_sub public.tenant_subscriptions%ROWTYPE;
  v_new_status text;
  v_paid_until timestamptz;
  v_new_plan uuid;
  v_outcome text;
BEGIN
  IF coalesce(v_event_id, '') = '' OR coalesce(v_event_name, '') !~ '^subscription\.' OR coalesce(v_sub_id, '') = ''
     OR v_event_at IS NULL THEN
    RAISE EXCEPTION 'Invalid billing event' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.billing_events (event_id, provider, event, provider_subscription_id, details)
  VALUES (v_event_id, 'razorpay', v_event_name, v_sub_id, p_event)
  ON CONFLICT ON CONSTRAINT billing_events_pkey DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;

  SELECT * INTO v_sub FROM public.tenant_subscriptions WHERE provider_subscription_id = v_sub_id FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.billing_events SET result = 'unknown subscription' WHERE billing_events.event_id = v_event_id;
    RETURN 'unknown subscription';
  END IF;

  IF v_event_name = 'subscription.charged' THEN
    v_paid_until := greatest(v_sub.current_period_end, to_timestamp(greatest(
      coalesce((p_event->>'currentEnd')::double precision, 0), coalesce((p_event->>'chargeAt')::double precision, 0))));
  ELSE
    v_paid_until := v_sub.current_period_end;
  END IF;

  v_new_status := CASE
    WHEN v_sub.provider_event_at IS NOT NULL AND v_event_at < v_sub.provider_event_at THEN v_sub.status
    WHEN v_event_name IN ('subscription.charged', 'subscription.activated', 'subscription.resumed') THEN 'active'
    WHEN v_event_name IN ('subscription.pending', 'subscription.halted') THEN 'past_due'
    WHEN v_event_name = 'subscription.paused' THEN 'suspended'
    ELSE v_sub.status
  END;

  SELECT id INTO v_new_plan FROM public.subscription_plans WHERE code = p_event->>'planCode' AND is_active;

  UPDATE public.tenant_subscriptions SET
    status = v_new_status,
    current_period_start = CASE WHEN v_paid_until > v_sub.current_period_end THEN greatest(v_sub.current_period_end, v_event_at) ELSE current_period_start END,
    current_period_end = v_paid_until,
    plan_id = coalesce(v_new_plan, plan_id),
    provider_status = CASE WHEN v_sub.provider_event_at IS NOT NULL AND v_event_at < v_sub.provider_event_at
      THEN provider_status ELSE coalesce(p_event->>'status', provider_status) END,
    provider_event_at = greatest(v_sub.provider_event_at, v_event_at),
    updated_at = now()
  WHERE id = v_sub.id;

  v_outcome := 'applied';
  UPDATE public.billing_events SET tenant_id = v_sub.tenant_id, result = v_outcome
    WHERE billing_events.event_id = v_event_id;
  INSERT INTO public.audit_logs (tenant_id, action, entity_type, entity_id, old_values, new_values, metadata)
  VALUES (v_sub.tenant_id, 'subscription.provider_event', 'tenant', v_sub.tenant_id::text,
    jsonb_build_object('status', v_sub.status, 'periodEnd', v_sub.current_period_end, 'plan_id', v_sub.plan_id),
    jsonb_build_object('status', v_new_status, 'periodEnd', v_paid_until, 'plan_id', coalesce(v_new_plan, v_sub.plan_id)),
    jsonb_build_object('event', v_event_name, 'event_id', v_event_id, 'payment_id', p_event->>'paymentId'));
  RETURN v_outcome;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_razorpay_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_razorpay_event(jsonb) TO service_role;

-- The owner's billing page: the 00034 billing state plus the Razorpay link, owners only.
CREATE OR REPLACE FUNCTION public.get_owner_billing(p_outlet uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  session jsonb := public.get_pos_session(p_outlet);
  tenant uuid := (session->>'tenantId')::uuid;
BEGIN
  IF session IS NULL OR session->>'role' <> 'owner' THEN
    RAISE EXCEPTION 'Only the business owner can manage billing' USING ERRCODE = '42501';
  END IF;
  RETURN public.tenant_billing_state(tenant) || coalesce((
    SELECT jsonb_build_object('tenantId', tenant, 'provider', s.provider, 'providerStatus', s.provider_status,
      'checkoutUrl', CASE WHEN s.provider_status = 'created' THEN s.provider_checkout_url END,
      'plans', (SELECT jsonb_agg(jsonb_build_object('code', p.code, 'name', p.name, 'priceMonthly', p.price_monthly,
        'maxOutlets', p.max_outlets, 'maxUsers', p.max_users) ORDER BY p.display_order)
        FROM public.subscription_plans p WHERE p.is_active))
    FROM public.tenant_subscriptions s WHERE s.tenant_id = tenant), jsonb_build_object('tenantId', tenant));
END;
$$;

REVOKE ALL ON FUNCTION public.get_owner_billing(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_owner_billing(uuid) TO authenticated;

DROP POLICY "Super admins can read tenant configuration audit" ON public.audit_logs;
CREATE POLICY "Super admins can read tenant configuration audit"
ON public.audit_logs FOR SELECT TO authenticated
USING (
  action IN ('outlet.created', 'outlet.status_changed', 'subscription.plan_changed', 'subscription.updated',
    'subscription.checkout_started', 'subscription.provider_event', 'feature.override_changed')
  AND public.is_platform_super_admin()
);
