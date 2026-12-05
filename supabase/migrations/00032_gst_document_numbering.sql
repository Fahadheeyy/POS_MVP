-- GST document numbering (TESTING.md findings 5, 20, 26 and production-readiness items 3 and 4).
--
-- Before: one counter per (outlet, financial year) in invoice_sequences served invoices, credit
-- notes and token numbers alike. Outlets that share a GSTIN each started at INV/YY/000001, so the
-- same GSTIN issued the same invoice number twice (GST Rule 46(b) needs a number unique per GSTIN
-- and financial year); every refund left a gap in the invoice series; GST-off sales drew an INV/
-- number with no invoice behind it; and "Seed demo orders" wrote demo invoices into a live series.
--
-- After: document_sequences keeps one counter per series and document type.
--   invoice, credit_note: one series per GSTIN (or per outlet if it has none) and financial year.
--   token:                one series per outlet and financial year (pickup tokens stay 1, 2, 3).
-- Number formats are unchanged (INV/YY/000001, CN/YY/000001, Token #1).

CREATE TABLE public.document_sequences (
  series_key text NOT NULL,             -- 'gstin:<GSTIN>' or 'outlet:<outlet id>'
  financial_year varchar(10) NOT NULL,  -- e.g. '2026-27'
  document_type text NOT NULL CHECK (document_type IN ('invoice', 'credit_note', 'token')),
  next_number bigint NOT NULL CHECK (next_number >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_key, financial_year, document_type)
);
ALTER TABLE public.document_sequences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_sequences FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.invoice_sequences IS 'Retired by 00032; superseded by document_sequences. Kept for history.';

-- The invoice and credit-note series an outlet issues into: its GSTIN's, or its own without one.
CREATE FUNCTION public.invoice_series_key(p_outlet uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce('gstin:' || (SELECT g.gstin FROM public.outlet_gst_registrations g WHERE g.outlet_id = p_outlet),
    'outlet:' || p_outlet);
$$;

-- Draws the next number of a series. A series seen for the first time starts after the highest
-- number this outlet already issued of that type in the year, so an outlet that changes GSTIN
-- does not reissue its own earlier numbers.
CREATE FUNCTION public.next_document_number(p_outlet uuid, p_financial_year text, p_type text)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  key text := CASE WHEN p_type = 'token' THEN 'outlet:' || p_outlet ELSE public.invoice_series_key(p_outlet) END;
  issued bigint := 0;
  sequence bigint;
BEGIN
  IF p_type NOT IN ('invoice', 'credit_note', 'token') THEN RAISE EXCEPTION 'Unknown document type'; END IF;
  UPDATE public.document_sequences SET next_number = next_number + 1, updated_at = now()
    WHERE series_key = key AND financial_year = p_financial_year AND document_type = p_type
    RETURNING next_number - 1 INTO sequence;
  IF FOUND THEN RETURN sequence; END IF;

  IF p_type = 'invoice' THEN
    SELECT coalesce(max(nullif(regexp_replace(split_part(invoice_number, '/', 3), '\D', '', 'g'), '')::bigint), 0)
      INTO issued FROM public.invoices WHERE outlet_id = p_outlet AND financial_year = p_financial_year;
  ELSIF p_type = 'credit_note' THEN
    SELECT coalesce(max(nullif(regexp_replace(split_part(credit_note_number, '/', 3), '\D', '', 'g'), '')::bigint), 0)
      INTO issued FROM public.credit_notes WHERE outlet_id = p_outlet AND financial_year = p_financial_year;
  END IF;
  INSERT INTO public.document_sequences (series_key, financial_year, document_type, next_number)
    VALUES (key, p_financial_year, p_type, issued + 2)
    ON CONFLICT (series_key, financial_year, document_type)
    DO UPDATE SET next_number = public.document_sequences.next_number + 1, updated_at = now()
    RETURNING next_number - 1 INTO sequence;
  RETURN sequence;
END;
$$;

-- Same signature as 00013, so pos_refund keeps working unchanged. A 'CN/' prefix draws from the
-- credit-note series, anything else from the invoice series. A number this outlet already used
-- (possible only after a GSTIN change) is skipped rather than failing the sale.
CREATE OR REPLACE FUNCTION public.generate_next_invoice_number(p_outlet_id uuid, p_financial_year text, p_prefix text DEFAULT 'INV/')
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  doc_type text := CASE WHEN p_prefix LIKE 'CN/%' THEN 'credit_note' ELSE 'invoice' END;
  sequence bigint;
  result text;
BEGIN
  LOOP
    sequence := public.next_document_number(p_outlet_id, p_financial_year, doc_type);
    IF length(p_prefix || sequence::text) > 16 THEN RAISE EXCEPTION 'Invoice sequence exhausted'; END IF;
    result := p_prefix || lpad(sequence::text, greatest(6, length(sequence::text)), '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.invoices WHERE outlet_id = p_outlet_id AND invoice_number = result)
      AND NOT EXISTS (SELECT 1 FROM public.credit_notes WHERE outlet_id = p_outlet_id AND credit_note_number = result);
  END LOOP;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.invoice_series_key(uuid), public.next_document_number(uuid, text, text),
  public.generate_next_invoice_number(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- Carry the old counters over. The old per-outlet counter was ahead of every invoice, credit note
-- and token that outlet issued, so starting each new series at the highest of them (across all
-- outlets that share a GSTIN) can never reissue a number. Tokens continue where they were.
INSERT INTO public.document_sequences (series_key, financial_year, document_type, next_number)
SELECT public.invoice_series_key(s.outlet_id), s.financial_year, d.document_type, max(s.next_number)
  FROM public.invoice_sequences s CROSS JOIN (VALUES ('invoice'), ('credit_note')) AS d(document_type)
  GROUP BY 1, 2, 3
UNION ALL
SELECT 'outlet:' || s.outlet_id, s.financial_year, 'token', s.next_number FROM public.invoice_sequences s;
-- (end of carry-over)

-- pos_checkout: identical to 00029 except for the invoice and token numbers above.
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
  IF sale IS NULL OR mode IS NULL OR mode NOT IN ('cash', 'upi', 'card')
    OR order_type IS NULL OR order_type NOT IN ('dine_in', 'takeaway', 'delivery')
    OR (order_type = 'dine_in' AND table_number IS NULL)
    OR jsonb_typeof(p_request->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_request->'items') NOT BETWEEN 1 AND 100
    OR discount_percent NOT BETWEEN 0 AND 100 OR length(customer) > 200 OR length(table_number) > 40 THEN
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
    'invoiceNumber', invoice, 'receiptSettings', receipt_settings, 'posStateCode', pos_state, 'gstRate', rate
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
    pos_snapshot = order_payload, pos_request = p_request WHERE id = sale;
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
      sgst_rate, sgst_amount, discount_amount, rounding_adjustment, grand_total, immutable_payload_snapshot)
    VALUES (tenant, outlet, sale, invoice, fy, pos_state, customer, taxable, rate / 2, cgst,
      rate / 2, cgst, discount, adjustment, total, order_payload);
  END IF;

  RETURN order_payload;
END;
$$;

-- seed_platform_demo_orders: refuses outlets with real sales, issues no invoices, and gives each
-- demo card or UPI payment its own reference (finding 20). Otherwise as in 00024.
CREATE OR REPLACE FUNCTION public.seed_platform_demo_orders(p_outlet_id uuid)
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

  RETURN 5;
END;
$$;
