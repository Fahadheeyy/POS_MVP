-- Security hardening, batch 2 (TESTING.md findings 18, 19, 21 and SEC-18).

-- 1. Finding 18. The default privileges grant every table to anon and authenticated, and the
-- earlier revokes (00012, 00027, 00028) removed only INSERT, UPDATE and DELETE. TRUNCATE is not
-- subject to row-level security, so any signed-in account could empty a table for every tenant.
-- REFERENCES and TRIGGER are never needed through the API either.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;

-- 2. Finding 19. The five 00005 helpers were executable by PUBLIC, so signed-out visitors
-- could call them. Row-level security policies call them as the signed-in user, so
-- authenticated keeps EXECUTE.
REVOKE EXECUTE ON FUNCTION public.get_current_profile_id(), public.is_platform_admin(),
  public.get_user_tenant_ids(), public.get_user_outlet_ids(), public.has_permission(uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_profile_id(), public.is_platform_admin(),
  public.get_user_tenant_ids(), public.get_user_outlet_ids(), public.has_permission(uuid, text)
  TO authenticated, service_role;

-- 3. SEC-18. get_current_profile_id was the one SECURITY DEFINER function without a fixed
-- search_path. Its body already names public.profiles and auth.uid() in full.
ALTER FUNCTION public.get_current_profile_id() SET search_path = '';

-- 4. Finding 21 (owner PIN). update_platform_outlet keeps the owner PIN in pos_preferences as
-- ownerPinDisplay so the admin console can show it. pos_outlet_settings merged every stored key
-- into the register settings, so the PIN went to every cashier and kitchen screen, into each
-- order's pos_snapshot and invoice snapshot (receiptSettings), and into the audit log.
-- Only the admin console (get_platform_admin_workspace) reads it now.
CREATE OR REPLACE FUNCTION public.pos_outlet_settings(p_outlet uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'storeName', o.name, 'address', concat_ws(', ', o.address_line1, o.city, o.pincode),
    'phone', o.phone, 'email', o.email, 'brandTagline', coalesce(b.tagline, ''),
    'receiptHeader', coalesce(b.receipt_header, ''), 'receiptFooter', coalesce(b.receipt_footer, ''),
    'gstin', coalesce(g.gstin, ''), 'showGstinOnReceipt', g.gstin IS NOT NULL,
    'isGstEnabled', g.gstin IS NOT NULL AND NOT g.composition_scheme,
    'gstRate', 5, 'fssai', coalesce(b.fssai_number, ''), 'logoUrl', t.logo_url,
    'roundingStrategy', coalesce(b.rounding_strategy, 'round_half_up'),
    'autoPrintReceipt', false, 'upiVpaId', '',
    'cashTiming', 'before', 'defaultPaymentMode', 'cash',
    'stateCode', s.code, 'kdsTargetMinutes', 12
  ) || (coalesce(pref.settings, '{}'::jsonb) - 'ownerPinDisplay')
  FROM public.outlets o
  JOIN public.tenants t ON t.id = o.tenant_id
  LEFT JOIN public.states s ON s.id = o.state_id
  LEFT JOIN public.outlet_business_profiles b ON b.outlet_id = o.id
  LEFT JOIN public.outlet_gst_registrations g ON g.outlet_id = o.id
  LEFT JOIN public.pos_preferences pref ON pref.outlet_id = o.id
  WHERE o.id = p_outlet
$$;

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
      ON CONFLICT (tenant_id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, updated_at = now();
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

-- Remove the PIN from what was already stored. It is not part of the receipt or the invoice.
UPDATE public.orders SET pos_snapshot = pos_snapshot #- '{receiptSettings,ownerPinDisplay}'
  WHERE pos_snapshot->'receiptSettings' ? 'ownerPinDisplay';
UPDATE public.invoices SET immutable_payload_snapshot = immutable_payload_snapshot #- '{receiptSettings,ownerPinDisplay}'
  WHERE immutable_payload_snapshot->'receiptSettings' ? 'ownerPinDisplay';
UPDATE public.audit_logs SET new_values = new_values || '{"ownerPin": "[redacted]"}'::jsonb
  WHERE new_values ? 'ownerPin';
