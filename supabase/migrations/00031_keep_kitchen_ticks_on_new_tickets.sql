-- Keep kitchen ticks on a ticket that is still "new" (TESTING.md finding 17).
-- In 00013, ticking an item on a "new" ticket fell through to the `target = 'new'` branch,
-- which un-ticks every item and resets kds_ticket_items to 'pending', so the tick was lost
-- straight away and a multi-item ticket could never reach "ready" by ticking. Ticking an
-- item now moves a "new" ticket to "cooking", as starting work on it means. The function is
-- otherwise identical to 00013.
CREATE OR REPLACE FUNCTION public.pos_ticket(p_ticket uuid, p_action text, p_value text DEFAULT NULL, p_outlet uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  session jsonb := public.get_pos_session(p_outlet);
  outlet uuid := (session->>'outletId')::uuid;
  ticket public.kds_tickets%ROWTYPE;
  items jsonb;
  target text;
  order_status text;
  ticket_status text;
  ready boolean;
BEGIN
  IF outlet IS NULL OR NOT (session->'effectivePermissions' ? 'kds.access') THEN
    RAISE EXCEPTION 'Kitchen access required' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.outlets WHERE id = outlet FOR UPDATE;
  SELECT * INTO ticket FROM public.kds_tickets k WHERE k.id = p_ticket AND k.outlet_id = outlet FOR UPDATE;
  IF ticket.id IS NULL OR ticket.pos_snapshot IS NULL OR ticket.status = 'cancelled' THEN
    RAISE EXCEPTION 'Ticket is no longer active';
  END IF;
  target := ticket.pos_snapshot->>'status';
  items := ticket.pos_snapshot->'items';
  CASE p_action
    WHEN 'advance' THEN
      IF p_value IS NOT NULL AND p_value <> target THEN RETURN; END IF;
      target := CASE target WHEN 'new' THEN 'cooking' WHEN 'cooking' THEN 'ready' WHEN 'ready' THEN 'bumped' ELSE target END;
    WHEN 'status' THEN
      IF p_value IS NULL OR p_value NOT IN ('new','cooking','ready','bumped') THEN RAISE EXCEPTION 'Invalid ticket status'; END IF;
      target := p_value;
    WHEN 'recall' THEN
      IF target = 'bumped' THEN target := 'ready'; END IF;
    WHEN 'item' THEN
      IF target = 'bumped' THEN RAISE EXCEPTION 'Recall the ticket before editing items'; END IF;
      UPDATE public.kds_ticket_items SET status = CASE status WHEN 'ready' THEN 'cooking' ELSE 'ready' END
        WHERE id = p_value::uuid AND ticket_id = p_ticket RETURNING status = 'ready' INTO ready;
      IF NOT FOUND THEN RAISE EXCEPTION 'Ticket item not found'; END IF;
      SELECT jsonb_agg(CASE WHEN item->>'id' = p_value THEN item || jsonb_build_object('isReady', ready) ELSE item END ORDER BY ord)
        INTO items FROM jsonb_array_elements(items) WITH ORDINALITY AS i(item, ord);
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(items) i WHERE NOT (i->>'isReady')::boolean) THEN
        target := 'ready';
      ELSIF target IN ('ready', 'new') THEN
        target := 'cooking';
      END IF;
    WHEN 'rush' THEN
      UPDATE public.kds_tickets SET priority = CASE WHEN p_value::boolean THEN 'urgent' ELSE 'normal' END,
        pos_snapshot = pos_snapshot || jsonb_build_object('isRush', p_value::boolean) WHERE id = p_ticket;
      RETURN;
    WHEN 'note' THEN
      UPDATE public.kds_tickets SET pos_snapshot = pos_snapshot || jsonb_build_object('prepNote', left(p_value, 500))
        WHERE id = p_ticket;
      RETURN;
    ELSE RAISE EXCEPTION 'Unknown ticket action';
  END CASE;
  IF target IN ('ready', 'bumped') THEN
    SELECT jsonb_agg(item || '{"isReady":true}'::jsonb ORDER BY ord)
      INTO items FROM jsonb_array_elements(items) WITH ORDINALITY AS i(item, ord);
    UPDATE public.kds_ticket_items SET status = CASE WHEN target = 'bumped' THEN 'delivered' ELSE 'ready' END
      WHERE ticket_id = p_ticket;
  ELSIF target = 'new' THEN
    SELECT jsonb_agg(item || '{"isReady":false}'::jsonb ORDER BY ord)
      INTO items FROM jsonb_array_elements(items) WITH ORDINALITY AS i(item, ord);
    UPDATE public.kds_ticket_items SET status = 'pending' WHERE ticket_id = p_ticket;
  END IF;
  ticket_status := CASE target WHEN 'new' THEN 'pending' WHEN 'cooking' THEN 'preparing' WHEN 'ready' THEN 'ready' ELSE 'delivered' END;
  order_status := CASE target WHEN 'bumped' THEN 'completed' WHEN 'ready' THEN 'ready' ELSE 'preparing' END;
  UPDATE public.kds_tickets SET status = ticket_status,
    pos_snapshot = pos_snapshot || jsonb_build_object('status', target, 'items', items,
      'readyAt', CASE WHEN target IN ('ready', 'bumped') THEN coalesce(nullif(pos_snapshot->'readyAt', 'null'::jsonb), to_jsonb(now())) END,
      'cookingStartedAt', CASE WHEN target <> 'new' THEN coalesce(nullif(pos_snapshot->'cookingStartedAt', 'null'::jsonb), to_jsonb(now())) END,
      'bumpedAt', CASE WHEN target = 'bumped' THEN now() END),
    completed_at = CASE WHEN target = 'bumped' THEN now() END, updated_at = now() WHERE id = p_ticket;
  UPDATE public.orders SET status = order_status,
    completed_at = CASE WHEN target = 'bumped' THEN now() END, updated_at = now(),
    pos_snapshot = pos_snapshot || jsonb_build_object('status', order_status, 'completedAt', CASE WHEN target = 'bumped' THEN now() END)
    WHERE id = ticket.order_id AND status NOT IN ('refunded', 'cancelled');
END;
$$;
