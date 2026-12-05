-- Fixes for the remaining known bugs found by the Part A tests (TESTING.md A.6).
--
-- 1. update_platform_outlet (CT-ADM-03c, CT-ADM-05): a malformed GSTIN or FSSAI number, or a GSTIN
--    for another state, is refused with a clear message (22023) before anything is written, instead
--    of a raw check-constraint or varchar(15) error (or, for another state, being saved). Without a
--    stateCode in the payload the registration keeps the outlet's state instead of becoming '29'. The audit row records the reason ("reason" in the payload, or a default),
--    and the reason is no longer copied into new_values.
-- 2. delete_platform_outlet (CT-ADM-03d) and seed_platform_demo_orders (CT-ADM-03e) take an
--    optional reason and record it, with the acting admin, in one audit row. Seeding demo orders
--    wrote no audit row at all before.
-- 3. pos_catalog (CT-CAT-03b): prices are NUMERIC(10,2), so the accepted range now ends at
--    99,999,999.99 (100,000,000 overflowed with a raw 22003 error) and fractions of a paisa are
--    refused instead of being rounded silently.
-- 4. invoices (CT-RLS-03c, SEC-06): kitchen staff no longer read invoices (customer name, GSTIN,
--    address and tax details). Reading them now needs the register (pos.access), reports
--    (reports.view) or settings (settings.manage) at that outlet. The app reads invoices only
--    through SECURITY DEFINER functions, so no screen changes.
-- 5. The platform admin's tenant page now shows these outlet changes under "Recent activity".

-- 1. update_platform_outlet: as in 00034, plus input checks and the audit reason.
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
  v_gstin text := nullif(upper(btrim(coalesce(p_payload->>'gstin', ''))), '');
  v_fssai text := nullif(btrim(coalesce(p_payload->>'fssai', '')), '');
  v_reason text := coalesce(nullif(left(btrim(coalesce(p_payload->>'reason', '')), 500), ''), 'Platform admin updated outlet settings');
  v_state_code text;
BEGIN
  IF NOT public.is_platform_super_admin() THEN
    RAISE EXCEPTION 'Platform super admin access required' USING ERRCODE = '42501';
  END IF;

  -- Checked before any write, so a bad value gives a clear message and changes nothing.
  IF v_gstin IS NOT NULL AND v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN
    RAISE EXCEPTION 'Enter a valid 15-character GSTIN, or leave it blank' USING ERRCODE = '22023';
  END IF;
  IF v_fssai IS NOT NULL AND v_fssai !~ '^[0-9]{14}$' THEN
    RAISE EXCEPTION 'Enter the 14-digit FSSAI licence number, or leave it blank' USING ERRCODE = '22023';
  END IF;
  -- The registration's state: the one in the payload, else the outlet's own (was always '29').
  SELECT coalesce(nullif(p_payload->>'stateCode', ''), st.code, '29') INTO v_state_code
  FROM public.outlets o LEFT JOIN public.states st ON st.id = o.state_id WHERE o.id = p_outlet_id;
  IF v_gstin IS NOT NULL AND left(v_gstin, 2) <> v_state_code THEN
    RAISE EXCEPTION 'The GSTIN must start with the outlet''s state code (%)', v_state_code USING ERRCODE = '22023';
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
    v_fssai,
    coalesce(p_payload->>'tagline', ''),
    coalesce(v_features->>'receiptHeader', ''),
    coalesce(v_features->>'receiptFooter', 'Thank you for visiting!'),
    coalesce((p_payload->>'serviceChargePercent')::numeric, 0),
    coalesce((p_payload->>'serviceChargePercent')::numeric, 0) > 0
  )
  ON CONFLICT (outlet_id) DO UPDATE SET
    fssai_number = coalesce(v_fssai, outlet_business_profiles.fssai_number),
    tagline = coalesce(p_payload->>'tagline', outlet_business_profiles.tagline),
    receipt_header = coalesce(v_features->>'receiptHeader', outlet_business_profiles.receipt_header),
    receipt_footer = coalesce(v_features->>'receiptFooter', outlet_business_profiles.receipt_footer),
    service_charge_percent = coalesce((p_payload->>'serviceChargePercent')::numeric, outlet_business_profiles.service_charge_percent),
    service_charge_enabled = coalesce((p_payload->>'serviceChargePercent')::numeric, outlet_business_profiles.service_charge_percent) > 0,
    updated_at = now();

  IF v_gstin IS NOT NULL THEN
    INSERT INTO public.outlet_gst_registrations (outlet_id, gstin, trade_name, legal_name, composition_scheme, state_code, registered_address)
    SELECT
      p_outlet_id,
      v_gstin,
      o.name,
      coalesce(nullif(btrim(p_payload->>'legalEntityName'), ''), t.brand_name),
      coalesce((p_payload->>'isCompositionScheme')::boolean, false),
      v_state_code,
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
    CASE WHEN p_payload ? 'ownerPin' THEN p_payload || '{"ownerPin": "[redacted]"}'::jsonb ELSE p_payload END - 'reason',
    jsonb_build_object('auth_user_id', auth.uid(), 'reason', v_reason));
END;
$$;

-- 2a. delete_platform_outlet: as in 00024, plus the audit reason.
DROP FUNCTION public.delete_platform_outlet(uuid);
CREATE FUNCTION public.delete_platform_outlet(p_outlet_id uuid, p_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid;
BEGIN
  IF NOT public.is_platform_super_admin() THEN
    RAISE EXCEPTION 'Platform super admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT tenant_id INTO STRICT v_tenant_id FROM public.outlets WHERE id = p_outlet_id FOR UPDATE;
  UPDATE public.outlets SET status = 'archived', updated_at = now() WHERE id = p_outlet_id;

  IF NOT EXISTS (SELECT 1 FROM public.outlets WHERE tenant_id = v_tenant_id AND status <> 'archived') THEN
    UPDATE public.tenants SET status = 'archived', updated_at = now() WHERE id = v_tenant_id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, outlet_id, actor_profile_id, action, entity_type, entity_id, metadata)
  VALUES (v_tenant_id, p_outlet_id, public.get_current_profile_id(), 'outlet.archived', 'outlet', p_outlet_id::text,
    jsonb_build_object('auth_user_id', auth.uid(),
      'reason', coalesce(nullif(left(btrim(coalesce(p_reason, '')), 500), ''), 'Platform admin archived the outlet')));
END;
$$;

REVOKE ALL ON FUNCTION public.delete_platform_outlet(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_platform_outlet(uuid, text) TO authenticated;

-- 2b. seed_platform_demo_orders: as in 00032, plus one audit row with the reason.
DROP FUNCTION public.seed_platform_demo_orders(uuid);
CREATE FUNCTION public.seed_platform_demo_orders(p_outlet_id uuid, p_reason text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid;
  v_cat_id uuid;
  v_prod_ids uuid[];
  v_prod_names text[];
  v_prod_prices numeric[];
  v_prod_imgs text[];
  v_prod_stations text[];
  v_idx integer;
  v_order_id uuid;
  v_ticket_id uuid;
  v_item_id uuid;
  v_token text;
  v_subtotal numeric;
  v_cgst numeric;
  v_total numeric;
  v_mode text;
  v_otype text;
  v_settings jsonb;
  v_order_snap jsonb;
  v_ticket_snap jsonb;
  v_local_day date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_start_year integer := extract(year from v_local_day) - (extract(month from v_local_day) < 4)::integer;
  v_fy text := v_start_year || '-' || right((v_start_year + 1)::text, 2);
  v_state text;
  v_customers text[] := ARRAY['Aarav M.', 'Diya N.', 'Rohan K.', 'Sneha I.', 'Vikash R.'];
  v_modes text[] := ARRAY['upi', 'card', 'cash', 'upi', 'cash'];
  v_types text[] := ARRAY['takeaway', 'dine_in', 'takeaway', 'delivery', 'dine_in'];
BEGIN
  IF NOT public.is_platform_super_admin() THEN
    RAISE EXCEPTION 'Platform super admin access required' USING ERRCODE = '42501';
  END IF;
  -- Demo orders would mix into a trading outlet's sales and reports, so only an outlet with no
  -- real sale (one made through pos_checkout) can be seeded.
  IF EXISTS (SELECT 1 FROM public.orders WHERE outlet_id = p_outlet_id AND pos_request IS NOT NULL) THEN
    RAISE EXCEPTION 'Demo orders can only be added to an outlet that has no real sales';
  END IF;

  SELECT o.tenant_id, coalesce(s.code, '29') INTO STRICT v_tenant_id, v_state
  FROM public.outlets o LEFT JOIN public.states s ON s.id = o.state_id WHERE o.id = p_outlet_id;

  -- Ensure outlet has sample products if blank
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE tenant_id = v_tenant_id AND (outlet_id IS NULL OR outlet_id = p_outlet_id) AND is_active) THEN
    SELECT id INTO v_cat_id FROM public.categories WHERE tenant_id = v_tenant_id AND (outlet_id IS NULL OR outlet_id = p_outlet_id) AND is_active LIMIT 1;
    IF v_cat_id IS NULL THEN
      INSERT INTO public.categories (tenant_id, outlet_id, name, slug) VALUES (v_tenant_id, p_outlet_id, 'Signatures', 'signatures-' || substr(p_outlet_id::text, 1, 6)) RETURNING id INTO v_cat_id;
    END IF;
    INSERT INTO public.products (tenant_id, outlet_id, category_id, name, description, price, image_url, display_order, pos_station) VALUES
      (v_tenant_id, p_outlet_id, v_cat_id, 'Cappuccino', 'Double espresso with steamed milk.', 190, '/assets/coffee/studio/cappuccino.webp', 1, 'Expo'),
      (v_tenant_id, p_outlet_id, v_cat_id, 'Cold Brew', 'Slow-steeped black coffee over ice.', 220, '/assets/coffee/studio/cold-brew.webp', 2, 'Cold'),
      (v_tenant_id, p_outlet_id, v_cat_id, 'Butter Croissant', 'Flaky, golden all-butter croissant.', 165, '/assets/coffee/studio/croissant.webp', 3, 'Expo');
  END IF;

  SELECT array_agg(id), array_agg(name), array_agg(price), array_agg(coalesce(image_url, '')), array_agg(coalesce(pos_station, 'Expo'))
  INTO v_prod_ids, v_prod_names, v_prod_prices, v_prod_imgs, v_prod_stations
  FROM (
    SELECT id, name, price, image_url, pos_station
    FROM public.products
    WHERE tenant_id = v_tenant_id AND (outlet_id IS NULL OR outlet_id = p_outlet_id) AND is_active
    ORDER BY display_order LIMIT 3
  ) p;

  v_settings := public.pos_outlet_settings(p_outlet_id);

  FOR v_idx IN 1..5 LOOP
    v_order_id := gen_random_uuid();
    v_ticket_id := gen_random_uuid();
    v_item_id := gen_random_uuid();
    v_mode := v_modes[v_idx];
    v_otype := v_types[v_idx];
    v_subtotal := v_prod_prices[((v_idx - 1) % array_length(v_prod_ids, 1)) + 1] * 2;
    v_cgst := round(v_subtotal * 2.5 / 100, 2);
    v_total := round(v_subtotal + v_cgst * 2);
    -- Demo orders take a token but never an invoice number: they must not use up the outlet's
    -- GST invoice series.
    v_token := 'Token #' || public.next_document_number(p_outlet_id, v_fy, 'token');

    v_order_snap := jsonb_build_object(
      'id', v_order_id, 'orderNumber', v_token, 'type', replace(v_otype, '_', '-'),
      'customerName', v_customers[v_idx], 'guestCount', 1,
      'tableNumber', CASE WHEN v_otype = 'dine_in' THEN 'T-01' END,
      'subtotal', v_subtotal, 'discount', 0, 'discountPercent', 0,
      'cgst', v_cgst, 'sgst', v_cgst, 'tax', v_cgst * 2, 'total', v_total, 'roundingAdjustment', v_total - (v_subtotal + v_cgst * 2),
      'paymentMode', v_mode, 'paymentStatus', 'paid', 'paymentReference', CASE WHEN v_mode = 'cash' THEN NULL ELSE 'DEMO-' || left(replace(v_order_id::text, '-', ''), 12) END,
      'cashTendered', CASE WHEN v_mode = 'cash' THEN v_total END, 'cashChange', 0,
      'cashierName', 'Demo Counter', 'createdAt', now() - ((5 - v_idx) * interval '18 minutes'),
      'status', CASE WHEN v_idx <= 3 THEN 'completed' ELSE 'preparing' END,
      'invoiceNumber', NULL, 'isDemo', true, 'receiptSettings', v_settings, 'posStateCode', v_state, 'gstRate', 5,
      'items', jsonb_build_array(jsonb_build_object(
        'cartItemId', v_item_id, 'quantity', 2, 'selectedAddOns', '[]'::jsonb,
        'unitPrice', v_subtotal / 2, 'lineTotal', v_subtotal, 'specialInstructions', '',
        'product', jsonb_build_object(
          'id', v_prod_ids[((v_idx - 1) % array_length(v_prod_ids, 1)) + 1],
          'name', v_prod_names[((v_idx - 1) % array_length(v_prod_names, 1)) + 1],
          'price', v_subtotal / 2,
          'image', v_prod_imgs[((v_idx - 1) % array_length(v_prod_imgs, 1)) + 1],
          'station', v_prod_stations[((v_idx - 1) % array_length(v_prod_stations, 1)) + 1]
        )
      ))
    );

    v_ticket_snap := jsonb_build_object(
      'id', v_ticket_id, 'orderId', v_order_id, 'orderNumber', v_token, 'orderType', replace(v_otype, '_', '-'),
      'customerName', v_customers[v_idx], 'guestCount', 1,
      'channel', CASE WHEN v_otype = 'dine_in' THEN 'Table Service' ELSE 'Counter Express' END,
      'targetMinutes', 7, 'createdAt', now() - ((5 - v_idx) * interval '18 minutes'),
      'status', CASE WHEN v_idx <= 3 THEN 'bumped' WHEN v_idx = 4 THEN 'ready' ELSE 'new' END,
      'isRush', false,
      'items', jsonb_build_array(jsonb_build_object(
        'id', v_item_id, 'productId', v_prod_ids[((v_idx - 1) % array_length(v_prod_ids, 1)) + 1],
        'name', v_prod_names[((v_idx - 1) % array_length(v_prod_names, 1)) + 1],
        'quantity', 2, 'station', v_prod_stations[((v_idx - 1) % array_length(v_prod_stations, 1)) + 1],
        'isReady', v_idx <= 4, 'modifiers', '[]'::jsonb
      ))
    );

    INSERT INTO public.orders (id, tenant_id, outlet_id, order_number, order_type, status, customer_name, subtotal, tax_total, rounding_adjustment, grand_total, item_count, pos_snapshot, created_at)
    VALUES (v_order_id, v_tenant_id, p_outlet_id, v_token, v_otype, CASE WHEN v_idx <= 3 THEN 'completed' WHEN v_idx = 4 THEN 'ready' ELSE 'preparing' END, v_customers[v_idx], v_subtotal, v_cgst * 2, v_total - (v_subtotal + v_cgst * 2), v_total, 1, v_order_snap, now() - ((5 - v_idx) * interval '18 minutes'));

    INSERT INTO public.order_items (id, order_id, product_id, name, quantity, unit_price, total_price)
    VALUES (v_item_id, v_order_id, v_prod_ids[((v_idx - 1) % array_length(v_prod_ids, 1)) + 1], v_prod_names[((v_idx - 1) % array_length(v_prod_names, 1)) + 1], 2, v_subtotal / 2, v_subtotal);

    INSERT INTO public.kds_tickets (id, order_id, tenant_id, outlet_id, ticket_number, status, pos_snapshot, created_at)
    VALUES (v_ticket_id, v_order_id, v_tenant_id, p_outlet_id, v_token, CASE WHEN v_idx <= 3 THEN 'delivered' WHEN v_idx = 4 THEN 'ready' ELSE 'pending' END, v_ticket_snap, now() - ((5 - v_idx) * interval '18 minutes'));

    INSERT INTO public.kds_ticket_items (id, ticket_id, order_item_id, status)
    VALUES (v_item_id, v_ticket_id, v_item_id, CASE WHEN v_idx <= 3 THEN 'delivered' WHEN v_idx = 4 THEN 'ready' ELSE 'pending' END);

    INSERT INTO public.payments (order_id, tenant_id, outlet_id, payment_method, amount, reference_number)
    VALUES (v_order_id, v_tenant_id, p_outlet_id, v_mode, v_total, CASE WHEN v_mode = 'cash' THEN NULL ELSE 'DEMO-' || left(replace(v_order_id::text, '-', ''), 12) END);
  END LOOP;

  INSERT INTO public.audit_logs (tenant_id, outlet_id, actor_profile_id, action, entity_type, entity_id, new_values, metadata)
  VALUES (v_tenant_id, p_outlet_id, public.get_current_profile_id(), 'outlet.demo_orders_seeded', 'outlet', p_outlet_id::text,
    jsonb_build_object('orders', 5),
    jsonb_build_object('auth_user_id', auth.uid(),
      'reason', coalesce(nullif(left(btrim(coalesce(p_reason, '')), 500), ''), 'Platform admin added demo orders')));

  RETURN 5;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_platform_demo_orders(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_platform_demo_orders(uuid, text) TO authenticated;

-- 3. pos_catalog: as in 00015, with the price range matching the columns.
CREATE OR REPLACE FUNCTION public.pos_catalog(p_action text, p_item jsonb, p_outlet uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
<<catalog>>
DECLARE
  session jsonb := public.get_pos_session(p_outlet);
  outlet uuid := (session->>'outletId')::uuid;
  tenant uuid := (session->>'tenantId')::uuid;
  item_id uuid := coalesce((p_item->>'id')::uuid, gen_random_uuid());
  group_id uuid := (p_item->>'groupId')::uuid;
  category_id uuid := (p_item->>'categoryId')::uuid;
  name text := nullif(btrim(p_item->>'name'), '');
  price numeric := (p_item->>'price')::numeric;
BEGIN
  IF outlet IS NULL OR NOT (
    session->'effectivePermissions' ? 'menu.manage' OR
    (p_action = 'availability' AND session->'effectivePermissions' ? 'kds.access')
  ) THEN RAISE EXCEPTION 'Catalog permission required' USING ERRCODE = '42501'; END IF;

  PERFORM 1 FROM public.outlets WHERE id = outlet FOR UPDATE;
  -- Prices are NUMERIC(10,2): at most 99,999,999.99, in whole paise.
  IF price IS NOT NULL AND (price NOT BETWEEN 0 AND 99999999.99 OR price <> round(price, 2)) THEN
    RAISE EXCEPTION 'Enter a valid price';
  END IF;
  CASE p_action
    WHEN 'availability' THEN
      UPDATE public.products SET is_active = (p_item->>'isAvailable')::boolean, updated_at = now()
      WHERE id = item_id AND outlet_id = outlet AND tenant_id = tenant;
      IF NOT FOUND THEN RAISE EXCEPTION 'This item is managed at tenant level or is unavailable'; END IF;
    WHEN 'product' THEN
      IF category_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.categories c WHERE c.id = category_id AND c.tenant_id = tenant
          AND (c.outlet_id = outlet OR c.outlet_id IS NULL) AND c.is_active
      ) THEN RAISE EXCEPTION 'Choose an available category'; END IF;

      IF p_item ? 'id' THEN
        UPDATE public.products p SET name = coalesce(catalog.name, p.name),
          price = coalesce(catalog.price, p.price), category_id = coalesce(catalog.category_id, p.category_id),
          description = coalesce(p_item->>'description', p.description),
          image_url = coalesce(p_item->>'image', p.image_url), pos_station = coalesce(p_item->>'station', p.pos_station),
          is_active = coalesce((p_item->>'isAvailable')::boolean, p.is_active), updated_at = now()
        WHERE id = item_id AND outlet_id = outlet AND tenant_id = tenant;
        IF NOT FOUND THEN RAISE EXCEPTION 'This item is managed at tenant level or is unavailable'; END IF;
      ELSE
        IF name IS NULL OR category_id IS NULL OR price IS NULL THEN RAISE EXCEPTION 'Name, price, and category are required'; END IF;
        INSERT INTO public.products(id,tenant_id,outlet_id,category_id,name,price,description,image_url,pos_station)
        VALUES (item_id,tenant,outlet,category_id,name,price,p_item->>'description',p_item->>'image',coalesce(p_item->>'station','Cold'));
      END IF;
      IF p_item ? 'addOnGroupIds' THEN
        DELETE FROM public.product_modifier_groups j WHERE j.product_id = item_id;
        INSERT INTO public.product_modifier_groups(product_id, group_id)
          SELECT DISTINCT item_id, g.id FROM jsonb_array_elements_text(p_item->'addOnGroupIds') AS groups(id)
          JOIN public.modifier_groups g ON g.id = groups.id::uuid
          WHERE g.tenant_id = tenant AND (g.outlet_id IS NULL OR g.outlet_id = outlet);
      END IF;
    WHEN 'group' THEN
      IF name IS NULL OR (p_item->>'minSelect')::integer NOT BETWEEN 0 AND 30 OR
        (p_item->>'maxSelect')::integer NOT BETWEEN (p_item->>'minSelect')::integer AND 30 THEN
        RAISE EXCEPTION 'Enter a group name and valid selection limits';
      END IF;
      INSERT INTO public.modifier_groups(tenant_id,outlet_id,name,min_selection,max_selection,is_required)
      VALUES (tenant,outlet,name,(p_item->>'minSelect')::integer,(p_item->>'maxSelect')::integer,(p_item->>'minSelect')::integer > 0);
    WHEN 'modifier', 'remove_modifier' THEN
      IF NOT EXISTS (SELECT 1 FROM public.modifier_groups g WHERE g.id = group_id AND g.tenant_id = tenant AND g.outlet_id = outlet) THEN
        RAISE EXCEPTION 'This modifier group is managed at tenant level or is unavailable';
      END IF;
      IF p_action = 'remove_modifier' THEN
        UPDATE public.modifier_options m SET is_active = false, updated_at = now()
          WHERE m.id = item_id AND m.group_id = catalog.group_id;
      ELSIF p_item ? 'id' THEN
        UPDATE public.modifier_options m SET name = coalesce(catalog.name, m.name),
          price_delta = coalesce(price, m.price_delta), pos_image = coalesce(p_item->>'image', m.pos_image),
          is_active = coalesce((p_item->>'isAvailable')::boolean, m.is_active), updated_at = now()
          WHERE m.id = item_id AND m.group_id = catalog.group_id;
      ELSE
        IF name IS NULL OR price IS NULL THEN RAISE EXCEPTION 'Name and price are required'; END IF;
        INSERT INTO public.modifier_options(group_id,name,price_delta,pos_image)
          VALUES (group_id,name,price,p_item->>'image');
      END IF;
    ELSE RAISE EXCEPTION 'Unknown catalog action';
  END CASE;
END;
$$;

-- 4. Invoices: register, reports or settings access only.
DROP POLICY "Invoices readable by outlet staff or owners" ON public.invoices;
CREATE POLICY "Invoices readable by billing, reports or settings staff"
  ON public.invoices FOR SELECT
  USING (
    public.is_platform_admin() OR (
      outlet_id IN (SELECT outlet_id FROM public.get_user_outlet_ids()) AND (
        public.has_permission(outlet_id, 'pos.access') OR
        public.has_permission(outlet_id, 'reports.view') OR
        public.has_permission(outlet_id, 'settings.manage')
      )
    )
  );

-- 5. Audit rows the platform admin can read (as in 00035, plus the outlet changes above).
DROP POLICY "Super admins can read tenant configuration audit" ON public.audit_logs;
CREATE POLICY "Super admins can read tenant configuration audit"
ON public.audit_logs FOR SELECT TO authenticated
USING (
  action IN ('outlet.created', 'outlet.status_changed', 'subscription.plan_changed', 'subscription.updated',
    'subscription.checkout_started', 'subscription.provider_event', 'feature.override_changed',
    'outlet.configured', 'outlet.archived', 'outlet.demo_orders_seeded')
  AND public.is_platform_super_admin()
);
