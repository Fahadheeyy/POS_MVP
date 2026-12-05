-- Plan limits and subscription status (production-readiness item: billing and plan limits).
--
-- Until now the plan a business was on changed nothing: any number of outlets and staff could
-- be added, and a trial or an unpaid subscription never stopped the register.
--
-- 1. tenant_billing_state(tenant) works out where a subscription stands:
--      active / past_due  paid period not over yet                    sales allowed
--      trial              trialing and inside the trial               sales allowed
--      grace              active or past_due, period ended under 7 days ago   sales allowed
--      trial_ended, lapsed, suspended, canceled, none (no subscription)       sales stopped
--    with the plan's limits and current usage. get_pos_billing (staff, for the register
--    banner) and get_platform_tenant_billing (platform admin) expose it.
-- 2. Triggers on outlets and outlet_memberships refuse an outlet or an active staff account
--    beyond the plan's max_outlets / max_users, whatever path adds it (admin console, service
--    role, invitations, direct staff creation). Archived outlets and inactive staff do not count;
--    one person working at two outlets counts once.
-- 3. pos_checkout refuses new sales when sales are stopped. Refunds, kitchen tickets, reports
--    and exports keep working so a business can always reach its records.
-- 4. invite_outlet_staff refuses an invitation when every seat is taken.
-- 5. configure_platform_tenant: 'subscription.updated' records a renewal (status and last paid
--    day); 'subscription.plan_changed' refuses a plan the business has outgrown.
-- 6. update_platform_outlet (admin console outlet edit) no longer resets the billing status
--    on every save, which would have reactivated a suspended or lapsed business.
-- 7. Existing businesses: any without a subscription get the smallest plan that fits them, and
--    every running subscription is given at least 30 days from this deployment, so nobody is
--    locked out the day this ships.

CREATE OR REPLACE FUNCTION public.tenant_billing_state(p_tenant uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  sub public.tenant_subscriptions%ROWTYPE;
  plan public.subscription_plans%ROWTYPE;
  outlet_count integer;
  staff_count integer;
  grace_end timestamptz;
  state text;
BEGIN
  SELECT count(*) INTO outlet_count FROM public.outlets WHERE tenant_id = p_tenant AND status <> 'archived';
  SELECT count(DISTINCT m.profile_id) INTO staff_count
  FROM public.outlet_memberships m JOIN public.outlets o ON o.id = m.outlet_id
  WHERE o.tenant_id = p_tenant AND o.status <> 'archived' AND m.status = 'active';
  SELECT * INTO sub FROM public.tenant_subscriptions WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'none', 'canSell', false, 'outlets', outlet_count, 'users', staff_count);
  END IF;
  SELECT * INTO plan FROM public.subscription_plans WHERE id = sub.plan_id;
  grace_end := sub.current_period_end + interval '7 days';
  state := CASE
    WHEN sub.status IN ('suspended', 'canceled') THEN sub.status
    WHEN sub.status = 'trialing' THEN CASE WHEN now() <= sub.current_period_end THEN 'trial' ELSE 'trial_ended' END
    WHEN now() <= sub.current_period_end THEN sub.status
    WHEN now() <= grace_end THEN 'grace'
    ELSE 'lapsed'
  END;
  RETURN jsonb_build_object(
    'state', state, 'canSell', state IN ('active', 'past_due', 'trial', 'grace'),
    'status', sub.status, 'plan', plan.code, 'planName', plan.name,
    'periodEnd', sub.current_period_end,
    'graceEndsAt', CASE WHEN sub.status IN ('active', 'past_due') THEN grace_end END,
    'maxOutlets', plan.max_outlets, 'maxUsers', plan.max_users,
    'outlets', outlet_count, 'users', staff_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.tenant_billing_state(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_pos_billing(p_outlet uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  session jsonb := public.get_pos_session(p_outlet);
BEGIN
  IF session IS NULL THEN
    RAISE EXCEPTION 'Outlet access required' USING ERRCODE = '42501';
  END IF;
  RETURN public.tenant_billing_state((session->>'tenantId')::uuid);
END;
$$;

REVOKE ALL ON FUNCTION public.get_pos_billing(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_billing(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_platform_tenant_billing(p_tenant uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_platform_super_admin() THEN
    RAISE EXCEPTION 'Platform super admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN public.tenant_billing_state(p_tenant);
END;
$$;

REVOKE ALL ON FUNCTION public.get_platform_tenant_billing(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_platform_tenant_billing(uuid) TO authenticated;

-- Outlet limit. Locks the subscription row so two outlets added at once cannot both slip in.
CREATE OR REPLACE FUNCTION public.enforce_plan_outlet_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  plan public.subscription_plans%ROWTYPE;
  used integer;
BEGIN
  IF NEW.status = 'archived' OR (TG_OP = 'UPDATE' AND OLD.status <> 'archived') THEN
    RETURN NEW;
  END IF;
  SELECT p.* INTO plan FROM public.tenant_subscriptions s
    JOIN public.subscription_plans p ON p.id = s.plan_id
    WHERE s.tenant_id = NEW.tenant_id FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assign a subscription plan to this business before adding outlets';
  END IF;
  SELECT count(*) INTO used FROM public.outlets
    WHERE tenant_id = NEW.tenant_id AND status <> 'archived' AND id <> NEW.id;
  IF used >= plan.max_outlets THEN
    RAISE EXCEPTION 'The % plan allows % outlets. Archive an outlet or upgrade the plan.', plan.name, plan.max_outlets;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_plan_outlet_limit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER outlets_plan_limit
  BEFORE INSERT OR UPDATE OF status ON public.outlets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_outlet_limit();

-- Staff limit: distinct people with an active membership at a non-archived outlet.
CREATE OR REPLACE FUNCTION public.enforce_plan_staff_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  tenant uuid;
  plan public.subscription_plans%ROWTYPE;
  used integer;
BEGIN
  IF NEW.status <> 'active' OR (TG_OP = 'UPDATE' AND OLD.status = 'active'
      AND OLD.outlet_id = NEW.outlet_id AND OLD.profile_id = NEW.profile_id) THEN
    RETURN NEW;
  END IF;
  SELECT tenant_id INTO tenant FROM public.outlets WHERE id = NEW.outlet_id;
  SELECT p.* INTO plan FROM public.tenant_subscriptions s
    JOIN public.subscription_plans p ON p.id = s.plan_id
    WHERE s.tenant_id = tenant FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assign a subscription plan to this business before adding staff';
  END IF;
  -- Someone already working at another outlet of this business takes no new seat.
  IF EXISTS (
    SELECT 1 FROM public.outlet_memberships m JOIN public.outlets o ON o.id = m.outlet_id
    WHERE o.tenant_id = tenant AND o.status <> 'archived' AND m.status = 'active'
      AND m.profile_id = NEW.profile_id AND m.id <> NEW.id
  ) THEN
    RETURN NEW;
  END IF;
  SELECT count(DISTINCT m.profile_id) INTO used
  FROM public.outlet_memberships m JOIN public.outlets o ON o.id = m.outlet_id
  WHERE o.tenant_id = tenant AND o.status <> 'archived' AND m.status = 'active' AND m.id <> NEW.id;
  IF used >= plan.max_users THEN
    RAISE EXCEPTION 'The % plan allows % staff accounts. Disable a staff account or upgrade the plan.', plan.name, plan.max_users;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_plan_staff_limit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER outlet_memberships_plan_limit
  BEFORE INSERT OR UPDATE OF status, outlet_id, profile_id ON public.outlet_memberships
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_staff_limit();

-- Existing businesses (see 7 above).
INSERT INTO public.tenant_subscriptions (tenant_id, plan_id, status, current_period_end)
SELECT t.id, coalesce(
    (SELECT p.id FROM public.subscription_plans p
      WHERE p.is_active AND p.max_outlets >= (u.state->>'outlets')::integer AND p.max_users >= (u.state->>'users')::integer
      ORDER BY p.display_order LIMIT 1),
    (SELECT p.id FROM public.subscription_plans p WHERE p.is_active ORDER BY p.max_outlets DESC, p.max_users DESC LIMIT 1)),
  'active', now() + interval '30 days'
FROM public.tenants t CROSS JOIN LATERAL (SELECT public.tenant_billing_state(t.id) AS state) u
WHERE t.status <> 'archived' AND NOT EXISTS (SELECT 1 FROM public.tenant_subscriptions s WHERE s.tenant_id = t.id);

UPDATE public.tenant_subscriptions
SET current_period_end = now() + interval '30 days', updated_at = now()
WHERE status IN ('trialing', 'active', 'past_due') AND current_period_end < now() + interval '30 days';
-- (end of existing businesses)

-- configure_platform_tenant: as in 00009, plus 'subscription.updated' and the plan-fit check.
CREATE OR REPLACE FUNCTION public.configure_platform_tenant(
  p_tenant_id uuid,
  p_operation text,
  p_values jsonb,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_outlet_id uuid;
  v_outlet_code text;
  v_fssai text;
  v_plan_id uuid;
  v_feature text;
  v_enabled boolean;
  v_before jsonb;
  v_after jsonb;
  v_usage jsonb;
  v_plan public.subscription_plans%ROWTYPE;
  v_period_end timestamptz;
BEGIN
  IF NOT public.is_platform_super_admin() THEN
    RAISE EXCEPTION 'Platform super admin access required' USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'An audit reason is required' USING ERRCODE = '22023';
  END IF;

  -- Serialize changes for a single tenant and prevent races with tenant lifecycle updates.
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id AND status <> 'archived' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant is missing or archived' USING ERRCODE = '22023';
  END IF;

  CASE p_operation
    WHEN 'outlet.created' THEN
      v_outlet_code := p_values->>'code';
      v_fssai := p_values->>'fssai';
      IF coalesce(v_outlet_code, '') !~ '^[A-Z0-9][A-Z0-9-]{0,23}$'
         OR coalesce(v_fssai, '') !~ '^[0-9]{14}$'
         OR coalesce(p_values->>'pincode', '') !~ '^[1-9][0-9]{5}$'
         OR coalesce(p_values->>'phone', '') !~ '^\+?[0-9]{10,15}$'
         OR coalesce(p_values->>'email', '') !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
         OR char_length(btrim(coalesce(p_values->>'name', ''))) NOT BETWEEN 1 AND 120
         OR char_length(btrim(coalesce(p_values->>'city', ''))) NOT BETWEEN 1 AND 120
         OR char_length(btrim(coalesce(p_values->>'address', ''))) NOT BETWEEN 1 AND 240 THEN
        RAISE EXCEPTION 'Invalid outlet configuration' USING ERRCODE = '22023';
      END IF;

      INSERT INTO public.outlets (tenant_id, name, code, status, address_line1, city, state_id, pincode, phone, email)
      SELECT p_tenant_id, btrim(p_values->>'name'), v_outlet_code, 'temporarily_closed',
        btrim(p_values->>'address'), btrim(p_values->>'city'), id,
        p_values->>'pincode', p_values->>'phone', p_values->>'email'
      FROM public.states WHERE code = p_values->>'state' AND is_active
      RETURNING id INTO v_outlet_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown state code' USING ERRCODE = '22023';
      END IF;

      INSERT INTO public.outlet_business_profiles (outlet_id, fssai_number)
      VALUES (v_outlet_id, v_fssai);
      v_after := jsonb_build_object('code', v_outlet_code, 'status', 'temporarily_closed');

    WHEN 'outlet.status_changed' THEN
      v_outlet_id := (p_values->>'outletId')::uuid;
      IF coalesce(p_values->>'status', '') NOT IN ('active', 'temporarily_closed', 'archived') THEN
        RAISE EXCEPTION 'Invalid outlet status' USING ERRCODE = '22023';
      END IF;
      SELECT jsonb_build_object('status', status) INTO STRICT v_before
      FROM public.outlets WHERE id = v_outlet_id AND tenant_id = p_tenant_id FOR UPDATE;
      UPDATE public.outlets SET status = p_values->>'status', updated_at = now()
      WHERE id = v_outlet_id AND tenant_id = p_tenant_id;
      v_after := jsonb_build_object('status', p_values->>'status');

    WHEN 'subscription.plan_changed' THEN
      SELECT * INTO STRICT v_plan FROM public.subscription_plans
      WHERE code = p_values->>'plan' AND is_active;
      v_plan_id := v_plan.id;
      -- A smaller plan must still fit what the business already uses.
      v_usage := public.tenant_billing_state(p_tenant_id);
      IF (v_usage->>'outlets')::integer > v_plan.max_outlets OR (v_usage->>'users')::integer > v_plan.max_users THEN
        RAISE EXCEPTION 'This business has % outlets and % staff accounts; the % plan allows % and %. Archive outlets or disable staff first.',
          v_usage->>'outlets', v_usage->>'users', v_plan.name, v_plan.max_outlets, v_plan.max_users
          USING ERRCODE = '22023';
      END IF;

      SELECT jsonb_build_object('plan_id', plan_id) INTO v_before
      FROM public.tenant_subscriptions WHERE tenant_id = p_tenant_id;

      INSERT INTO public.tenant_subscriptions (tenant_id, plan_id, status)
      VALUES (p_tenant_id, v_plan_id, 'trialing')
      ON CONFLICT (tenant_id) DO UPDATE SET plan_id = excluded.plan_id, updated_at = now();
      v_after := jsonb_build_object('plan_id', v_plan_id, 'plan', p_values->>'plan');

    WHEN 'subscription.updated' THEN
      -- Record a renewal or a change of billing status. periodEnd is the last paid day (IST).
      IF coalesce(p_values->>'status', '') NOT IN ('trialing', 'active', 'past_due', 'suspended', 'canceled')
         OR coalesce(p_values->>'periodEnd', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RAISE EXCEPTION 'Invalid subscription status or date' USING ERRCODE = '22023';
      END IF;
      v_period_end := ((p_values->>'periodEnd')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata';
      IF v_period_end > now() + interval '5 years' THEN
        RAISE EXCEPTION 'Invalid subscription status or date' USING ERRCODE = '22023';
      END IF;
      SELECT jsonb_build_object('status', status, 'periodEnd', current_period_end) INTO v_before
      FROM public.tenant_subscriptions WHERE tenant_id = p_tenant_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Assign a plan before recording billing' USING ERRCODE = '22023';
      END IF;
      UPDATE public.tenant_subscriptions
      SET status = p_values->>'status', current_period_end = v_period_end, updated_at = now()
      WHERE tenant_id = p_tenant_id;
      v_after := jsonb_build_object('status', p_values->>'status', 'periodEnd', v_period_end);

    WHEN 'feature.override_changed' THEN
      v_feature := p_values->>'feature';
      IF NOT EXISTS (SELECT 1 FROM public.plan_features WHERE feature_key = v_feature)
         OR coalesce(p_values->>'mode', '') NOT IN ('enabled', 'disabled', 'inherit') THEN
        RAISE EXCEPTION 'Invalid feature or override mode' USING ERRCODE = '22023';
      END IF;

      SELECT jsonb_build_object('feature', v_feature, 'enabled', is_enabled) INTO v_before
      FROM public.tenant_feature_overrides WHERE tenant_id = p_tenant_id AND feature_key = v_feature;

      IF p_values->>'mode' = 'inherit' THEN
        DELETE FROM public.tenant_feature_overrides WHERE tenant_id = p_tenant_id AND feature_key = v_feature;
      ELSE
        v_enabled := p_values->>'mode' = 'enabled';
        INSERT INTO public.tenant_feature_overrides (tenant_id, feature_key, is_enabled, reason, granted_by)
        VALUES (p_tenant_id, v_feature, v_enabled, btrim(p_reason), auth.uid())
        ON CONFLICT (tenant_id, feature_key) DO UPDATE
        SET is_enabled = excluded.is_enabled, reason = excluded.reason,
          granted_by = excluded.granted_by, updated_at = now();
      END IF;
      v_after := jsonb_build_object('feature', v_feature, 'mode', p_values->>'mode');
    ELSE
      RAISE EXCEPTION 'Unknown tenant operation' USING ERRCODE = '22023';
  END CASE;

  INSERT INTO public.audit_logs (tenant_id, outlet_id, actor_profile_id, action, entity_type,
    entity_id, old_values, new_values, metadata)
  VALUES (p_tenant_id, v_outlet_id, public.get_current_profile_id(), p_operation,
    CASE WHEN v_outlet_id IS NULL THEN 'tenant' ELSE 'outlet' END,
    coalesce(v_outlet_id, p_tenant_id)::text, v_before, v_after,
    jsonb_build_object('auth_user_id', auth.uid(), 'reason', btrim(p_reason)));
END;
$$;

-- invite_outlet_staff: as in 00025, plus the seat check.
CREATE OR REPLACE FUNCTION public.invite_outlet_staff(p_outlet uuid, p_email text, p_name text, p_role text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result uuid;
  role_key uuid;
  session jsonb := public.get_pos_session(p_outlet);
  caller_role text := session->>'role';
  usage jsonb;
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('owner','manager','cashier','kitchen') OR NOT (
    public.is_platform_super_admin() OR
    (
      coalesce(session->'effectivePermissions' ? 'staff.manage', false)
      AND (session->>'outletId')::uuid = p_outlet
      AND (
        (caller_role = 'owner' AND p_role IN ('manager','cashier','kitchen')) OR
        (caller_role = 'manager' AND p_role IN ('cashier','kitchen'))
      )
    )
  ) THEN RAISE EXCEPTION 'Staff invitation permission required' USING ERRCODE = '42501'; END IF;

  IF coalesce(length(trim(p_name)),0) NOT BETWEEN 1 AND 120 OR
    coalesce(trim(p_email),'') !~ '^[^ @]+@[^ @]+\.[^ @]+$' OR length(p_email)>254 THEN
    RAISE EXCEPTION 'Enter a name and email address';
  END IF;

  -- Refuse early when every staff seat on the plan is taken (the membership trigger is the
  -- real limit; this saves the invitee from a link that cannot be accepted).
  usage := public.tenant_billing_state((SELECT tenant_id FROM public.outlets WHERE id = p_outlet));
  IF usage->>'state' = 'none' THEN
    RAISE EXCEPTION 'Assign a subscription plan to this business before adding staff';
  END IF;
  IF (usage->>'users')::integer >= (usage->>'maxUsers')::integer AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    JOIN public.outlet_memberships m ON m.profile_id = p.id AND m.status = 'active'
    JOIN public.outlets o ON o.id = m.outlet_id AND o.status <> 'archived'
    WHERE p.email = lower(trim(p_email)) AND o.tenant_id = (SELECT tenant_id FROM public.outlets WHERE id = p_outlet)
  ) THEN
    RAISE EXCEPTION 'The % plan allows % staff accounts. Disable a staff account or upgrade the plan.',
      usage->>'planName', usage->>'maxUsers';
  END IF;

  SELECT id INTO STRICT role_key FROM public.roles WHERE code=p_role AND tenant_id IS NULL AND is_system;
  INSERT INTO public.staff_invitations(outlet_id,email,name,role_id)
    VALUES(p_outlet,lower(trim(p_email)),trim(p_name),role_key)
    ON CONFLICT(outlet_id,email) DO UPDATE SET name=excluded.name,role_id=excluded.role_id,
      token=gen_random_uuid(), expires_at=excluded.expires_at
    RETURNING token INTO result;
  RETURN result;
END;
$$;

-- pos_checkout: as in 00033, plus the subscription check.
CREATE OR REPLACE FUNCTION public.pos_checkout(p_request jsonb, p_outlet uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
<<checkout>>
DECLARE
  session jsonb := public.get_pos_session(p_outlet);
  outlet uuid := (session->>'outletId')::uuid;
  tenant uuid := (session->>'tenantId')::uuid;
  actor uuid := (session->>'id')::uuid;
  sale uuid := (p_request->>'id')::uuid;
  ticket_id uuid := gen_random_uuid();
  settings jsonb;
  order_payload jsonb;
  previous_request jsonb;
  receipt_settings jsonb;
  ticket_payload jsonb;
  item_payload jsonb;
  ticket_item_payload jsonb;
  items jsonb := '[]';
  ticket_items jsonb := '[]';
  line jsonb;
  selected jsonb;
  modifier jsonb;
  product public.products%ROWTYPE;
  product_key text;
  addon_id uuid;
  item_id uuid;
  quantity integer;
  unit_price numeric;
  subtotal numeric := 0;
  line_total numeric;
  discount numeric := 0;
  discount_percent numeric := coalesce((p_request->>'discountPercent')::numeric, 0);
  cgst numeric := 0;
  line_discount numeric;
  taxable numeric;
  rate numeric;
  total numeric;
  adjustment numeric;
  mode text := p_request->>'paymentMode';
  reference text := nullif(btrim(p_request->>'paymentReference'), '');
  cash numeric := (p_request->>'cashTendered')::numeric;
  order_type text := p_request->>'orderType';
  table_number text := nullif(btrim(p_request->>'tableNumber'), '');
  customer text := coalesce(nullif(btrim(p_request->>'customerName'), ''), 'Guest');
  customer_gstin text := nullif(upper(btrim(p_request->>'customerGstin')), '');
  customer_address text := nullif(btrim(p_request->>'customerAddress'), '');
  local_day date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  start_year integer := extract(year from local_day) - (extract(month from local_day) < 4)::integer;
  fy text := start_year || '-' || right((start_year + 1)::text, 2);
  number text;
  invoice text;
  pos_state text;
BEGIN
  IF outlet IS NULL OR NOT (session->'effectivePermissions' ?& ARRAY['pos.access','orders.create','payments.manage']) THEN
    RAISE EXCEPTION 'Checkout permission required' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.outlets WHERE id = outlet FOR UPDATE;
  SELECT o.pos_snapshot, o.pos_request INTO order_payload, previous_request FROM public.orders o
    WHERE o.id = sale AND o.outlet_id = outlet AND o.created_by = actor;
  IF order_payload IS NOT NULL THEN
    IF previous_request IS DISTINCT FROM p_request THEN
      RAISE EXCEPTION 'This checkout already succeeded. Review the recorded order before starting another sale.';
    END IF;
    RETURN order_payload;
  END IF;
  -- New sales stop when the trial has ended or the subscription has lapsed past its grace
  -- period (a retry of a sale that already succeeded is still answered above).
  IF NOT coalesce((public.tenant_billing_state(tenant)->>'canSell')::boolean, false) THEN
    RAISE EXCEPTION 'Billing is paused because this business''s subscription has ended. Ask the owner to renew it.';
  END IF;
  IF sale IS NULL OR mode IS NULL OR mode NOT IN ('cash', 'upi', 'card')
    OR order_type IS NULL OR order_type NOT IN ('dine_in', 'takeaway', 'delivery')
    OR (order_type = 'dine_in' AND table_number IS NULL)
    OR jsonb_typeof(p_request->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_request->'items') NOT BETWEEN 1 AND 100
    OR discount_percent NOT BETWEEN 0 AND 100 OR length(customer) > 200 OR length(table_number) > 40
    OR length(customer_address) > 300 THEN
    RAISE EXCEPTION 'Invalid checkout request';
  END IF;
  IF discount_percent > 0 AND NOT (session->'effectivePermissions' ? 'settings.manage') THEN
    RAISE EXCEPTION 'Discount permission required' USING ERRCODE = '42501';
  END IF;
  settings := public.pos_outlet_settings(outlet);
  receipt_settings := CASE WHEN coalesce((settings->>'showWifiOnReceipt')::boolean, false)
    THEN settings ELSE settings - 'wifiPassword' END;
  IF settings->'enabledPayments' IS NOT NULL AND NOT coalesce((settings->'enabledPayments'->>mode)::boolean, false) THEN
    RAISE EXCEPTION 'This payment method is disabled';
  END IF;
  rate := CASE WHEN (settings->>'isGstEnabled')::boolean THEN (settings->>'gstRate')::numeric ELSE 0 END;
  pos_state := settings->>'stateCode';
  IF rate > 0 AND pos_state IS NULL THEN RAISE EXCEPTION 'Configure the outlet state before issuing invoices'; END IF;
  -- A business (B2B) invoice carries the buyer's GSTIN, registered name and address (Rule 46(e)).
  IF customer_gstin IS NOT NULL THEN
    IF NOT (settings->>'isGstEnabled')::boolean THEN
      RAISE EXCEPTION 'This outlet does not issue GST invoices, so it cannot bill a customer GSTIN';
    END IF;
    IF NOT public.is_valid_gstin(customer_gstin) THEN
      RAISE EXCEPTION 'Customer GSTIN is not valid. Check all 15 characters.';
    END IF;
    IF customer = 'Guest' OR customer_address IS NULL THEN
      RAISE EXCEPTION 'A business invoice needs the customer''s registered name and address';
    END IF;
  END IF;
  -- An invoice number is drawn only when an invoice row is written (finding 26); the token has its
  -- own per-outlet counter (finding 5).
  invoice := CASE WHEN (settings->>'isGstEnabled')::boolean
    THEN public.generate_next_invoice_number(outlet, fy, 'INV/' || right(start_year::text, 2) || '/') END;
  number := 'Token #' || public.next_document_number(outlet, fy, 'token');

  INSERT INTO public.orders(id, tenant_id, outlet_id, order_number, order_type, status, customer_name, created_by)
  VALUES (sale, tenant, outlet, number, order_type, 'preparing', customer, actor);
  INSERT INTO public.kds_tickets(id, order_id, tenant_id, outlet_id, ticket_number)
  VALUES (ticket_id, sale, tenant, outlet, number);

  FOR line IN SELECT value FROM jsonb_array_elements(p_request->'items') LOOP
    quantity := (line->>'quantity')::integer;
    IF quantity IS NULL OR quantity NOT BETWEEN 1 AND 1000 OR length(line->>'notes') > 500 THEN
      RAISE EXCEPTION 'Invalid item quantity or note';
    END IF;
    product_key := line->>'productId';
    IF left(product_key, 6) = 'addon_' THEN
      product := NULL;
      SELECT m.name, m.price_delta, m.pos_image INTO product.name, product.price, product.image_url
      FROM public.modifier_options m JOIN public.modifier_groups g ON g.id = m.group_id
      WHERE m.id = substring(product_key from 7)::uuid AND m.is_active AND g.is_active
        AND g.tenant_id = tenant AND (g.outlet_id IS NULL OR g.outlet_id = outlet) FOR SHARE OF m;
      product.pos_station := 'Cold';
      product.hsn_sac_code := '996331';
    ELSE
      SELECT * INTO product FROM public.products p
        WHERE p.id = product_key::uuid AND p.tenant_id = tenant
          AND (p.outlet_id IS NULL OR p.outlet_id = outlet) AND p.is_active FOR SHARE;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'An item is no longer available'; END IF;
    IF jsonb_typeof(line->'addOns') IS DISTINCT FROM 'array' OR jsonb_array_length(line->'addOns') > 30 THEN
      RAISE EXCEPTION 'Invalid modifiers';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.product_modifier_groups j
      JOIN public.modifier_groups g ON g.id = j.group_id AND g.is_active
      LEFT JOIN public.modifier_options m ON m.group_id = g.id AND m.is_active
        AND line->'addOns' ? m.id::text
      WHERE j.product_id = product.id
      GROUP BY g.id HAVING count(m.id) NOT BETWEEN g.min_selection AND g.max_selection
    ) THEN RAISE EXCEPTION 'Modifier selection does not match the menu'; END IF;
    selected := '[]';
    unit_price := product.price;
    item_id := gen_random_uuid();
    INSERT INTO public.order_items(id, order_id, product_id, name, quantity, unit_price, total_price, notes)
      VALUES (item_id, sale, product.id, product.name, quantity, unit_price, unit_price * quantity, line->>'notes');
    FOR addon_id IN SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(line->'addOns') LOOP
      SELECT jsonb_build_object('groupId', g.id, 'groupName', g.name, 'item',
        jsonb_build_object('id', m.id, 'name', m.name, 'price', m.price_delta))
      INTO modifier FROM public.modifier_options m
      JOIN public.modifier_groups g ON g.id = m.group_id AND g.is_active
      JOIN public.product_modifier_groups j ON j.group_id = g.id AND j.product_id = product.id
      WHERE m.id = addon_id AND m.is_active
        AND g.tenant_id = tenant AND (g.outlet_id IS NULL OR g.outlet_id = outlet);
      IF NOT FOUND THEN RAISE EXCEPTION 'A modifier is no longer available'; END IF;
      unit_price := unit_price + (modifier->'item'->>'price')::numeric;
      selected := selected || jsonb_build_array(modifier);
      INSERT INTO public.order_item_modifiers(order_item_id, modifier_option_id, name, price_delta)
        VALUES (item_id, addon_id, modifier->'item'->>'name', (modifier->'item'->>'price')::numeric);
    END LOOP;
    line_total := unit_price * quantity;
    subtotal := subtotal + line_total;
    UPDATE public.order_items SET unit_price = checkout.unit_price, total_price = line_total WHERE id = item_id;
    item_payload := jsonb_build_object(
      'cartItemId', item_id, 'quantity', quantity, 'selectedAddOns', selected,
      'unitPrice', unit_price, 'lineTotal', line_total, 'specialInstructions', line->>'notes',
      'product', jsonb_build_object('id', product_key, 'name', product.name, 'categoryId', coalesce(product.category_id::text, 'addons'),
        'price', product.price, 'image', product.image_url, 'station', product.pos_station,
        'description', coalesce(product.description, ''), 'hsnCode', product.hsn_sac_code)
    );
    items := items || jsonb_build_array(item_payload);
    ticket_item_payload := jsonb_build_object(
      'id', item_id, 'productId', product_key, 'name', product.name,
      'quantity', quantity, 'station', product.pos_station, 'isReady', false,
      'modifiers', coalesce((SELECT jsonb_agg('+' || (m->'item'->>'name')) FROM jsonb_array_elements(selected) m), '[]')
        || CASE WHEN nullif(btrim(line->>'notes'), '') IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(line->>'notes') END
    );
    ticket_items := ticket_items || jsonb_build_array(ticket_item_payload);
    INSERT INTO public.kds_ticket_items(id, ticket_id, order_item_id) VALUES (item_id, ticket_id, item_id);
  END LOOP;

  FOR line IN SELECT value FROM jsonb_array_elements(items) LOOP
    line_total := (line->>'lineTotal')::numeric;
    line_discount := CASE WHEN subtotal = 0 THEN 0 ELSE round(line_total * round(subtotal * discount_percent / 100, 2) / subtotal, 2) END;
    discount := discount + line_discount;
    cgst := cgst + round(greatest(0, line_total - line_discount) * rate / 200, 2);
  END LOOP;
  taxable := subtotal - discount;
  total := taxable + cgst * 2;
  adjustment := CASE WHEN (settings->>'isGstEnabled')::boolean AND settings->>'roundingStrategy' <> 'none'
    THEN round(total) - total ELSE 0 END;
  total := total + adjustment;
  IF total IS DISTINCT FROM (p_request->>'expectedTotal')::numeric THEN
    RAISE EXCEPTION 'Menu prices or taxes changed. Review the cart and try again.';
  END IF;
  IF mode = 'cash' AND (cash IS NULL OR cash < total OR cash > 100000000) THEN
    RAISE EXCEPTION 'Cash tendered must cover the full amount';
  END IF;
  IF length(reference) > 80 THEN
    RAISE EXCEPTION 'Payment reference must be 80 characters or fewer';
  END IF;

  order_payload := jsonb_build_object(
    'id', sale, 'orderNumber', number, 'type', replace(order_type, '_', '-'),
    'items', items, 'customerName', customer, 'guestCount', least(100, greatest(1, coalesce((p_request->>'guestCount')::integer, 1))),
    'tableNumber', CASE WHEN order_type = 'dine_in' THEN table_number END,
    'subtotal', subtotal, 'discount', discount, 'discountPercent', discount_percent,
    'cgst', cgst, 'sgst', cgst, 'tax', cgst * 2, 'total', total, 'roundingAdjustment', adjustment,
    'paymentMode', mode, 'paymentStatus', 'paid', 'paymentReference', reference, 'cashTendered', cash,
    'cashChange', CASE WHEN mode = 'cash' THEN cash - total END,
    'cashierId', actor, 'cashierName', session->>'name', 'createdAt', now(), 'status', 'preparing',
    'invoiceNumber', invoice, 'receiptSettings', receipt_settings, 'posStateCode', pos_state, 'gstRate', rate,
    'customerGstin', customer_gstin, 'customerAddress', customer_address
  );
  ticket_payload := jsonb_build_object(
    'id', ticket_id, 'orderId', sale, 'orderNumber', number, 'orderType', replace(order_type, '_', '-'),
    'customerName', customer, 'guestCount', order_payload->'guestCount', 'tableNumber', order_payload->'tableNumber',
    'channel', CASE WHEN order_type = 'dine_in' THEN 'Table Service' ELSE 'Counter Express' END,
    'targetMinutes', (settings->>'kdsTargetMinutes')::integer, 'createdAt', now(),
    'status', 'new', 'isRush', false, 'items', ticket_items
  );
  UPDATE public.orders SET subtotal = checkout.subtotal, discount_total = discount,
    tax_total = cgst * 2, rounding_adjustment = adjustment, grand_total = total, item_count = jsonb_array_length(items),
    customer_gstin = checkout.customer_gstin, pos_snapshot = order_payload, pos_request = p_request WHERE id = sale;
  UPDATE public.kds_tickets SET pos_snapshot = ticket_payload WHERE id = ticket_id;
  IF total > 0 THEN
    INSERT INTO public.payments(order_id, tenant_id, outlet_id, payment_method, amount, reference_number, collected_by,
      metadata)
    VALUES (sale, tenant, outlet, mode, total, reference, actor, jsonb_build_object('recording_method',
      CASE WHEN mode = 'cash' THEN 'cash_tendered' ELSE 'cashier_recorded' END));
  END IF;
  IF (settings->>'isGstEnabled')::boolean THEN
    INSERT INTO public.invoices(tenant_id, outlet_id, order_id, invoice_number, financial_year,
      place_of_supply_state_code, customer_name, taxable_value, cgst_rate, cgst_amount,
      sgst_rate, sgst_amount, discount_amount, rounding_adjustment, grand_total, immutable_payload_snapshot,
      customer_gstin, customer_address, b2b_b2c_type)
    VALUES (tenant, outlet, sale, invoice, fy, pos_state, customer, taxable, rate / 2, cgst,
      rate / 2, cgst, discount, adjustment, total, order_payload,
      customer_gstin, customer_address, CASE WHEN customer_gstin IS NULL THEN 'B2C_SMALL' ELSE 'B2B' END);
  END IF;

  RETURN order_payload;
END;
$$;

DROP POLICY "Super admins can read tenant configuration audit" ON public.audit_logs;
CREATE POLICY "Super admins can read tenant configuration audit"
ON public.audit_logs FOR SELECT TO authenticated
USING (
  action IN ('outlet.created', 'outlet.status_changed', 'subscription.plan_changed', 'subscription.updated',
    'feature.override_changed')
  AND public.is_platform_super_admin()
);

-- update_platform_outlet: as in 00030, except that an existing subscription keeps its status.
CREATE OR REPLACE FUNCTION public.update_platform_outlet(p_outlet_id uuid, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid;
  v_state_id uuid;
  v_plan_id uuid;
  v_plan_code text;
  v_sub_status text;
  v_features jsonb := coalesce(p_payload->'features', '{}'::jsonb);
  v_pref jsonb;
  v_target_tables integer;
  v_existing_tables integer;
  v_idx integer;
BEGIN
  IF NOT public.is_platform_super_admin() THEN
    RAISE EXCEPTION 'Platform super admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT tenant_id INTO STRICT v_tenant_id
  FROM public.outlets WHERE id = p_outlet_id FOR UPDATE;

  IF p_payload ? 'stateCode' THEN
    SELECT id INTO v_state_id FROM public.states WHERE code = p_payload->>'stateCode' AND is_active;
  END IF;

  UPDATE public.outlets SET
    name = coalesce(nullif(btrim(p_payload->>'name'), ''), name),
    address_line1 = coalesce(nullif(btrim(p_payload->>'address'), ''), address_line1),
    city = coalesce(nullif(btrim(p_payload->>'city'), ''), city),
    pincode = coalesce(nullif(btrim(p_payload->>'pincode'), ''), pincode),
    phone = coalesce(nullif(btrim(p_payload->>'phone'), ''), phone),
    email = coalesce(nullif(btrim(p_payload->>'email'), ''), email),
    state_id = coalesce(v_state_id, state_id),
    updated_at = now()
  WHERE id = p_outlet_id;

  UPDATE public.tenants SET
    brand_name = coalesce(nullif(btrim(p_payload->>'brandName'), ''), brand_name),
    category = coalesce(nullif(btrim(p_payload->>'category'), ''), category),
    legal_name = coalesce(nullif(btrim(p_payload->>'legalEntityName'), ''), legal_name),
    metadata = coalesce(metadata, '{}'::jsonb) || CASE WHEN p_payload ? 'themeColor' THEN jsonb_build_object('themeColor', p_payload->>'themeColor') ELSE '{}'::jsonb END,
    updated_at = now()
  WHERE id = v_tenant_id;

  IF p_payload ? 'planTier' THEN
    v_plan_code := CASE WHEN p_payload->>'planTier' = 'trial' THEN 'starter' ELSE p_payload->>'planTier' END;
    v_sub_status := CASE WHEN p_payload->>'planTier' = 'trial' THEN 'trialing' ELSE 'active' END;
    SELECT id INTO v_plan_id FROM public.subscription_plans WHERE code = v_plan_code AND is_active LIMIT 1;
    IF v_plan_id IS NOT NULL THEN
      INSERT INTO public.tenant_subscriptions (tenant_id, plan_id, status)
      VALUES (v_tenant_id, v_plan_id, v_sub_status)
      ON CONFLICT (tenant_id) DO UPDATE SET plan_id = excluded.plan_id, updated_at = now();
    END IF;
  END IF;

  INSERT INTO public.outlet_business_profiles (outlet_id, fssai_number, tagline, receipt_header, receipt_footer, service_charge_percent, service_charge_enabled)
  VALUES (
    p_outlet_id,
    nullif(btrim(p_payload->>'fssai'), ''),
    coalesce(p_payload->>'tagline', ''),
    coalesce(v_features->>'receiptHeader', ''),
    coalesce(v_features->>'receiptFooter', 'Thank you for visiting!'),
    coalesce((p_payload->>'serviceChargePercent')::numeric, 0),
    coalesce((p_payload->>'serviceChargePercent')::numeric, 0) > 0
  )
  ON CONFLICT (outlet_id) DO UPDATE SET
    fssai_number = coalesce(nullif(btrim(p_payload->>'fssai'), ''), outlet_business_profiles.fssai_number),
    tagline = coalesce(p_payload->>'tagline', outlet_business_profiles.tagline),
    receipt_header = coalesce(v_features->>'receiptHeader', outlet_business_profiles.receipt_header),
    receipt_footer = coalesce(v_features->>'receiptFooter', outlet_business_profiles.receipt_footer),
    service_charge_percent = coalesce((p_payload->>'serviceChargePercent')::numeric, outlet_business_profiles.service_charge_percent),
    service_charge_enabled = coalesce((p_payload->>'serviceChargePercent')::numeric, outlet_business_profiles.service_charge_percent) > 0,
    updated_at = now();

  IF nullif(btrim(coalesce(p_payload->>'gstin', '')), '') IS NOT NULL THEN
    INSERT INTO public.outlet_gst_registrations (outlet_id, gstin, trade_name, legal_name, composition_scheme, state_code, registered_address)
    SELECT
      p_outlet_id,
      upper(btrim(p_payload->>'gstin')),
      o.name,
      coalesce(nullif(btrim(p_payload->>'legalEntityName'), ''), t.brand_name),
      coalesce((p_payload->>'isCompositionScheme')::boolean, false),
      coalesce(p_payload->>'stateCode', '29'),
      o.address_line1 || ', ' || o.city
    FROM public.outlets o JOIN public.tenants t ON t.id = o.tenant_id WHERE o.id = p_outlet_id
    ON CONFLICT (outlet_id) DO UPDATE SET
      gstin = excluded.gstin,
      legal_name = excluded.legal_name,
      composition_scheme = excluded.composition_scheme,
      state_code = excluded.state_code,
      updated_at = now();
  END IF;

  SELECT coalesce(settings, '{}'::jsonb) INTO v_pref FROM public.pos_preferences WHERE outlet_id = p_outlet_id;
  v_pref := coalesce(v_pref, '{}'::jsonb)
    || CASE WHEN p_payload ? 'themeColor' THEN jsonb_build_object('themeColor', p_payload->>'themeColor') ELSE '{}'::jsonb END
    || CASE WHEN p_payload ? 'upiVpaId' THEN jsonb_build_object('upiVpaId', p_payload->>'upiVpaId') ELSE '{}'::jsonb END
    || CASE WHEN p_payload ? 'kdsTargetMinutes' THEN jsonb_build_object('kdsTargetMinutes', (p_payload->>'kdsTargetMinutes')::integer) ELSE '{}'::jsonb END
    || CASE WHEN p_payload ? 'ownerPin' THEN jsonb_build_object('ownerPinDisplay', p_payload->>'ownerPin') ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'kdsEnabled' THEN jsonb_build_object('kdsEnabled', (v_features->>'kdsEnabled')::boolean) ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'gstEnabled' THEN jsonb_build_object('isGstEnabled', (v_features->>'gstEnabled')::boolean) ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'gstRate' THEN jsonb_build_object('gstRate', (v_features->>'gstRate')::numeric) ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'addOnsEnabled' THEN jsonb_build_object('addOnsEnabled', (v_features->>'addOnsEnabled')::boolean) ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'autoPrintReceipt' THEN jsonb_build_object('autoPrintReceipt', (v_features->>'autoPrintReceipt')::boolean) ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'cashTiming' THEN jsonb_build_object('cashTiming', v_features->>'cashTiming') ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'tableManagement' THEN jsonb_build_object('tableManagement', (v_features->>'tableManagement')::boolean) ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'receiptHeader' THEN jsonb_build_object('receiptHeader', v_features->>'receiptHeader') ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'receiptFooter' THEN jsonb_build_object('receiptFooter', v_features->>'receiptFooter') ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'wifiPassword' THEN jsonb_build_object('wifiPassword', v_features->>'wifiPassword') ELSE '{}'::jsonb END
    || CASE WHEN v_features ? 'enabledPayments' THEN jsonb_build_object('enabledPayments', v_features->'enabledPayments') ELSE '{}'::jsonb END;

  INSERT INTO public.pos_preferences (outlet_id, settings)
  VALUES (p_outlet_id, v_pref)
  ON CONFLICT (outlet_id) DO UPDATE SET settings = excluded.settings;

  IF p_payload ? 'tableCount' THEN
    v_target_tables := least(100, greatest(0, (p_payload->>'tableCount')::integer));
    SELECT count(*) INTO v_existing_tables FROM public.dining_tables WHERE outlet_id = p_outlet_id;
    IF v_target_tables > v_existing_tables THEN
      FOR v_idx IN (v_existing_tables + 1)..v_target_tables LOOP
        INSERT INTO public.dining_tables (tenant_id, outlet_id, name, section, capacity, status)
        VALUES (v_tenant_id, p_outlet_id, 'T-' || lpad(v_idx::text, 2, '0'), 'Main Dining', 4, 'vacant')
        ON CONFLICT (outlet_id, name) DO NOTHING;
      END LOOP;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, outlet_id, actor_profile_id, action, entity_type, entity_id, new_values, metadata)
  VALUES (v_tenant_id, p_outlet_id, public.get_current_profile_id(), 'outlet.configured', 'outlet', p_outlet_id::text,
    CASE WHEN p_payload ? 'ownerPin' THEN p_payload || '{"ownerPin": "[redacted]"}'::jsonb ELSE p_payload END,
    jsonb_build_object('auth_user_id', auth.uid()));
END;
$$;
