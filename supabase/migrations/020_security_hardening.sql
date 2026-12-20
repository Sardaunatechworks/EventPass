-- ============================================================
-- EventPass V2 — Migration 020: Security Hardening
--
-- Fixes found in the post-Phase-5 audit:
--   1. Paid orders were issued confirmed tickets without payment, and
--      record_successful_payment() was callable by anyone.
--   2. get_organizer_financial_summary() had no authorization check.
--   3. get_attendee_wallet() / transfer_ticket() trusted a caller-supplied
--      email, so anyone knowing an email could read or transfer tickets.
--   4. checkin_by_ticket() / process_offline_checkin_batch() /
--      get_event_operations_summary() had no staff authorization check,
--      and the legacy 4-arg checkin_by_ticket overload was still exposed.
--   5. UNIQUE (event_id, participant_id) on registrations broke
--      multi-ticket orders and re-purchases after an expired payment.
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- 0. Helper: can the current caller operate (check-in) an event?
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION can_operate_event(p_event_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    auth.role() = 'service_role'
    OR (
      auth.uid() IS NOT NULL AND (
        is_platform_admin()
        OR EXISTS (
          SELECT 1 FROM events e
          WHERE e.id = p_event_id AND is_org_member(e.organization_id)
        )
        OR EXISTS (
          SELECT 1 FROM event_staff s
          WHERE s.event_id = p_event_id AND s.user_id = auth.uid()
        )
      )
    );
$$;

-- ────────────────────────────────────────────────────────────
-- 1. Schema adjustments
-- ────────────────────────────────────────────────────────────
-- Allow several tickets per participant per event (group orders, re-purchase)
ALTER TABLE registrations DROP CONSTRAINT IF EXISTS registrations_event_id_participant_id_key;
CREATE INDEX IF NOT EXISTS idx_registrations_event_participant ON registrations(event_id, participant_id);

-- Payment window for pending (unpaid) orders
ALTER TABLE orders ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_orders_pending_expiry ON orders(expires_at) WHERE status = 'pending';

-- Mock gateway must never be selectable in production
UPDATE payment_providers SET is_active = FALSE, updated_at = NOW() WHERE slug = 'mock';

-- ────────────────────────────────────────────────────────────
-- 2. Release inventory held by expired unpaid orders
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION release_expired_orders(p_event_id UUID DEFAULT NULL)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order RECORD;
  v_count INT := 0;
BEGIN
  FOR v_order IN
    SELECT id FROM orders
    WHERE status = 'pending'
      AND expires_at IS NOT NULL
      AND expires_at < NOW()
      AND (p_event_id IS NULL OR event_id = p_event_id)
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE ticket_types tt
    SET sold_count = GREATEST(0, tt.sold_count - x.qty),
        updated_at = NOW()
    FROM (
      SELECT ticket_type_id, SUM(quantity)::INT AS qty
      FROM order_items
      WHERE order_id = v_order.id AND ticket_type_id IS NOT NULL
      GROUP BY ticket_type_id
    ) x
    WHERE tt.id = x.ticket_type_id;

    UPDATE registrations
    SET status = 'cancelled',
        notes = COALESCE(notes, '') || ' [Payment window expired]',
        updated_at = NOW()
    WHERE order_id = v_order.id AND status = 'pending';

    UPDATE orders
    SET status = 'cancelled',
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('cancel_reason', 'payment_expired'),
        updated_at = NOW()
    WHERE id = v_order.id;

    UPDATE payment_transactions
    SET status = 'cancelled', updated_at = NOW()
    WHERE order_id = v_order.id AND status IN ('initiated', 'pending');

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

-- ────────────────────────────────────────────────────────────
-- 3. create_ticket_order: paid orders stay PENDING until the
--    payment provider confirms; tickets carry no QR until paid.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION create_ticket_order(
  p_event_id       UUID,
  p_customer_name  TEXT,
  p_customer_email TEXT,
  p_customer_phone TEXT DEFAULT NULL,
  p_items          JSONB DEFAULT '[]'::jsonb,
  p_answers        JSONB DEFAULT '[]'::jsonb,
  p_attendees      JSONB DEFAULT '[]'::jsonb
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event          events%ROWTYPE;
  v_order_id       UUID;
  v_order_num      TEXT;
  v_item           JSONB;
  v_tt             ticket_types%ROWTYPE;
  v_qty            INT;
  v_subtotal       BIGINT := 0;
  v_total          BIGINT := 0;
  v_currency       CHAR(3) := NULL;
  v_is_paid        BOOLEAN;
  v_expires_at     TIMESTAMPTZ := NULL;
  v_txn_ref        TEXT := NULL;
  v_reg_status     TEXT;
  v_issued_tickets JSONB := '[]'::jsonb;
  v_att_idx        INT := 0;
  v_attendee       JSONB;
  v_att_first      TEXT;
  v_att_last       TEXT;
  v_att_email      TEXT;
  v_att_phone      TEXT;
  v_pid            UUID;
  v_tnum           TEXT;
  v_qr             TEXT;
  v_reg_id         UUID;
  v_ans            JSONB;
  v_i              INT;
  v_email          TEXT := lower(trim(COALESCE(p_customer_email, '')));
  v_name           TEXT := trim(COALESCE(p_customer_name, ''));
BEGIN
  IF v_name = '' OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RETURN json_build_object('success', FALSE, 'error', 'INVALID_CUSTOMER',
      'message', 'A valid name and email address are required');
  END IF;

  -- 1. Validate Event
  SELECT * INTO v_event
  FROM events
  WHERE id = p_event_id
    AND status = 'published'
    AND is_registration_open = TRUE
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN json_build_object('success', FALSE, 'error', 'EVENT_UNAVAILABLE',
      'message', 'Event is not currently open for ticket purchases or registration');
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RETURN json_build_object('success', FALSE, 'error', 'EMPTY_ORDER',
      'message', 'No ticket items selected');
  END IF;

  -- Free up inventory held by abandoned payments for this event
  PERFORM release_expired_orders(p_event_id);

  -- 2. Verify availability and calculate totals with row-level locks
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'quantity')::INT;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_tt
    FROM ticket_types
    WHERE id = (v_item->>'ticket_type_id')::UUID
      AND event_id = p_event_id
      AND is_active = TRUE
      AND deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN json_build_object('success', FALSE, 'error', 'TICKET_TYPE_NOT_FOUND',
        'message', 'Selected ticket type is invalid or inactive');
    END IF;

    IF (v_tt.sales_start IS NOT NULL AND NOW() < v_tt.sales_start)
       OR (v_tt.sales_end IS NOT NULL AND NOW() > v_tt.sales_end) THEN
      RETURN json_build_object('success', FALSE, 'error', 'SALES_CLOSED',
        'message', 'Sales for ' || v_tt.name || ' are not open');
    END IF;

    IF (v_tt.sold_count + v_qty) > v_tt.capacity THEN
      RETURN json_build_object('success', FALSE, 'error', 'CAPACITY_EXCEEDED',
        'message', 'Insufficient tickets available for ' || v_tt.name || '. Remaining: ' || (v_tt.capacity - v_tt.sold_count));
    END IF;

    IF v_qty > v_tt.max_per_order OR v_qty < v_tt.min_per_order THEN
      RETURN json_build_object('success', FALSE, 'error', 'ORDER_LIMIT',
        'message', 'You can buy between ' || v_tt.min_per_order || ' and ' || v_tt.max_per_order || ' tickets for ' || v_tt.name);
    END IF;

    IF v_currency IS NOT NULL AND v_currency <> v_tt.currency THEN
      RETURN json_build_object('success', FALSE, 'error', 'MIXED_CURRENCY',
        'message', 'All tickets in an order must use the same currency');
    END IF;

    v_subtotal := v_subtotal + (v_tt.price_minor * v_qty);
    v_currency := v_tt.currency;
  END LOOP;

  IF v_currency IS NULL THEN
    RETURN json_build_object('success', FALSE, 'error', 'EMPTY_ORDER',
      'message', 'No ticket items selected');
  END IF;

  v_total      := v_subtotal;
  v_is_paid    := v_total > 0;
  v_reg_status := CASE WHEN v_is_paid THEN 'pending' ELSE 'confirmed' END;
  IF v_is_paid THEN
    v_expires_at := NOW() + INTERVAL '30 minutes';
  END IF;

  -- 3. Order number
  v_order_num := 'ORD-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(replace(gen_random_uuid()::TEXT, '-', '') from 1 for 8));

  -- 4. Order record
  INSERT INTO orders (
    order_number, user_id, event_id, organization_id,
    customer_name, customer_email, customer_phone,
    currency, subtotal_minor, total_minor,
    status, payment_provider, expires_at
  ) VALUES (
    v_order_num, auth.uid(), p_event_id, v_event.organization_id,
    v_name, v_email, p_customer_phone,
    v_currency, v_subtotal, v_total,
    CASE WHEN v_is_paid THEN 'pending' ELSE 'completed' END,
    CASE WHEN v_is_paid THEN 'paystack' ELSE 'free' END,
    v_expires_at
  )
  RETURNING id INTO v_order_id;

  -- 5. Items, inventory hold, tickets
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'quantity')::INT;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_tt FROM ticket_types WHERE id = (v_item->>'ticket_type_id')::UUID;

    INSERT INTO order_items (order_id, ticket_type_id, ticket_type_name, quantity, unit_price_minor, total_price_minor)
    VALUES (v_order_id, v_tt.id, v_tt.name, v_qty, v_tt.price_minor, v_tt.price_minor * v_qty);

    UPDATE ticket_types SET sold_count = sold_count + v_qty, updated_at = NOW() WHERE id = v_tt.id;

    FOR v_i IN 1..v_qty LOOP
      v_att_first := NULL; v_att_last := NULL; v_att_email := NULL; v_att_phone := NULL;

      IF p_attendees IS NOT NULL AND jsonb_array_length(p_attendees) > v_att_idx THEN
        v_attendee  := p_attendees->v_att_idx;
        v_att_first := v_attendee->>'first_name';
        v_att_last  := v_attendee->>'last_name';
        v_att_email := v_attendee->>'email';
        v_att_phone := v_attendee->>'phone';
        v_att_idx   := v_att_idx + 1;
      END IF;

      IF v_att_email IS NULL OR trim(v_att_email) = '' THEN
        v_att_email := v_email;
        v_att_first := split_part(v_name, ' ', 1);
        v_att_last  := substr(v_name, length(v_att_first) + 2);
        IF v_att_last = '' THEN v_att_last := 'Attendee'; END IF;
        v_att_phone := p_customer_phone;
      END IF;

      -- Do not let anonymous callers overwrite an existing person's name
      INSERT INTO participants (email, first_name, last_name, phone)
      VALUES (lower(trim(v_att_email)), COALESCE(v_att_first, 'Guest'), COALESCE(v_att_last, ''), v_att_phone)
      ON CONFLICT (email) DO UPDATE
        SET phone      = COALESCE(participants.phone, EXCLUDED.phone),
            updated_at = NOW()
      RETURNING id INTO v_pid;

      v_tnum := generate_ticket_number(COALESCE(v_event.ticket_prefix, 'EP'));
      v_qr := encode(convert_to(json_build_object(
                'type', 'eventpass_v1', 'eid', p_event_id, 'pid', v_pid, 'tc', v_tnum, 'ttid', v_tt.id
              )::TEXT, 'UTF8'), 'base64');

      INSERT INTO registrations (
        event_id, organization_id, participant_id, ticket_number, qr_payload,
        status, registration_source, order_id, ticket_type_id
      ) VALUES (
        p_event_id, v_event.organization_id, v_pid, v_tnum, v_qr,
        v_reg_status, 'web', v_order_id, v_tt.id
      )
      RETURNING id INTO v_reg_id;

      FOR v_ans IN SELECT * FROM jsonb_array_elements(COALESCE(p_answers, '[]'::jsonb)) LOOP
        INSERT INTO registration_answers (registration_id, field_id, answer)
        VALUES (v_reg_id, (v_ans->>'field_id')::UUID, v_ans->>'answer')
        ON CONFLICT (registration_id, field_id) DO UPDATE SET answer = EXCLUDED.answer;
      END LOOP;

      v_issued_tickets := v_issued_tickets || jsonb_build_object(
        'registration_id', v_reg_id,
        'ticket_number', v_tnum,
        'qr_payload', CASE WHEN v_is_paid THEN NULL ELSE v_qr END,
        'status', v_reg_status,
        'ticket_type_id', v_tt.id,
        'ticket_type_name', v_tt.name,
        'price_minor', v_tt.price_minor,
        'currency', v_tt.currency,
        'attendee_name', trim(COALESCE(v_att_first, '') || ' ' || COALESCE(v_att_last, '')),
        'attendee_email', v_att_email
      );
    END LOOP;
  END LOOP;

  -- 6. Paid orders: open a payment transaction (server-side only)
  IF v_is_paid THEN
    v_txn_ref := 'EPX-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(replace(gen_random_uuid()::TEXT, '-', '') from 1 for 16));

    INSERT INTO payment_transactions (
      transaction_reference, order_id, organization_id, provider_slug,
      amount_minor, currency, status, customer_email, customer_name, idempotency_key
    ) VALUES (
      v_txn_ref, v_order_id, v_event.organization_id, 'paystack',
      v_total, v_currency, 'initiated', v_email, v_name, 'order-' || v_order_id::TEXT
    );
  END IF;

  RETURN json_build_object(
    'success', TRUE,
    'order_id', v_order_id,
    'order_number', v_order_num,
    'currency', v_currency,
    'total_minor', v_total,
    'amount_minor', v_total,
    'customer_email', v_email,
    'status', CASE WHEN v_is_paid THEN 'pending' ELSE 'completed' END,
    'payment_required', v_is_paid,
    'payment_provider', CASE WHEN v_is_paid THEN 'paystack' ELSE 'free' END,
    'transaction_reference', v_txn_ref,
    'expires_at', v_expires_at,
    'tickets', v_issued_tickets
  );
END;
$$;

-- ────────────────────────────────────────────────────────────
-- 4. record_successful_payment: server-only, amount-verified,
--    and tolerant of payments that land after the hold expired.
-- ────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS record_successful_payment(TEXT, TEXT, JSONB);

CREATE OR REPLACE FUNCTION record_successful_payment(
  p_transaction_ref TEXT,
  p_gateway_ref     TEXT DEFAULT NULL,
  p_metadata        JSONB DEFAULT '{}'::jsonb,
  p_amount_minor    BIGINT DEFAULT NULL,
  p_currency        TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_txn    payment_transactions%ROWTYPE;
  v_order  orders%ROWTYPE;
BEGIN
  SELECT * INTO v_txn
  FROM payment_transactions
  WHERE transaction_reference = p_transaction_ref
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object('success', FALSE, 'error', 'TRANSACTION_NOT_FOUND',
      'message', 'Payment transaction not found for reference ' || p_transaction_ref);
  END IF;

  IF v_txn.status = 'successful' THEN
    RETURN json_build_object('success', TRUE, 'already_processed', TRUE,
      'message', 'Transaction was already recorded as successful',
      'order_id', v_txn.order_id, 'amount_minor', v_txn.amount_minor);
  END IF;

  -- Amount / currency must match what we charged
  IF (p_amount_minor IS NOT NULL AND p_amount_minor <> v_txn.amount_minor)
     OR (p_currency IS NOT NULL AND upper(p_currency) <> upper(v_txn.currency)) THEN
    UPDATE payment_transactions
    SET status = 'failed',
        error_message = 'Amount/currency mismatch: received ' || COALESCE(p_amount_minor::TEXT, '?') || ' ' || COALESCE(p_currency, '?'),
        metadata = metadata || p_metadata,
        updated_at = NOW()
    WHERE id = v_txn.id;

    RETURN json_build_object('success', FALSE, 'error', 'AMOUNT_MISMATCH',
      'message', 'Paid amount does not match the order total');
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = v_txn.order_id FOR UPDATE;

  -- Payment arrived after the hold expired: re-reserve the tickets
  IF v_order.status = 'cancelled' THEN
    UPDATE ticket_types tt
    SET sold_count = tt.sold_count + x.qty, updated_at = NOW()
    FROM (
      SELECT ticket_type_id, SUM(quantity)::INT AS qty
      FROM order_items
      WHERE order_id = v_order.id AND ticket_type_id IS NOT NULL
      GROUP BY ticket_type_id
    ) x
    WHERE tt.id = x.ticket_type_id;

    UPDATE registrations
    SET status = 'pending', updated_at = NOW()
    WHERE order_id = v_order.id
      AND status = 'cancelled'
      AND transferred_at IS NULL;
  END IF;

  UPDATE payment_transactions
  SET status = 'successful',
      gateway_reference = COALESCE(p_gateway_ref, gateway_reference),
      metadata = metadata || p_metadata,
      paid_at = NOW(),
      updated_at = NOW()
  WHERE id = v_txn.id;

  UPDATE orders
  SET status = 'completed',
      payment_provider = v_txn.provider_slug,
      payment_reference = COALESCE(p_gateway_ref, p_transaction_ref),
      expires_at = NULL,
      updated_at = NOW()
  WHERE id = v_order.id;

  UPDATE registrations
  SET status = 'confirmed', updated_at = NOW()
  WHERE order_id = v_order.id AND status = 'pending';

  INSERT INTO organizer_balances (organization_id, currency, available_balance_minor, total_revenue_minor)
  VALUES (v_order.organization_id, v_txn.currency, v_txn.amount_minor, v_txn.amount_minor)
  ON CONFLICT (organization_id, currency) DO UPDATE
    SET available_balance_minor = organizer_balances.available_balance_minor + EXCLUDED.available_balance_minor,
        total_revenue_minor     = organizer_balances.total_revenue_minor + EXCLUDED.total_revenue_minor,
        updated_at = NOW();

  RETURN json_build_object(
    'success', TRUE,
    'already_processed', FALSE,
    'message', 'Payment successfully recorded and order completed',
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'amount_minor', v_txn.amount_minor,
    'currency', v_txn.currency
  );
END;
$$;

-- ────────────────────────────────────────────────────────────
-- 5. get_organizer_financial_summary: owners/admins only
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION get_organizer_financial_summary(p_organization_id UUID)
RETURNS JSON
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_balances     JSONB;
  v_recent_txns  JSONB;
  v_payout_accs  JSONB;
BEGIN
  IF NOT (is_org_admin(p_organization_id) OR is_platform_admin()) THEN
    RAISE EXCEPTION 'Forbidden: only organization owners and admins can view finances'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(b)), '[]'::jsonb) INTO v_balances
  FROM organizer_balances b
  WHERE b.organization_id = p_organization_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_recent_txns
  FROM (
    SELECT id, transaction_reference, order_id, provider_slug,
           amount_minor, currency, status, customer_email, paid_at, created_at
    FROM payment_transactions
    WHERE organization_id = p_organization_id
    ORDER BY created_at DESC
    LIMIT 10
  ) t;

  SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]'::jsonb) INTO v_payout_accs
  FROM payout_accounts a
  WHERE a.organization_id = p_organization_id;

  RETURN json_build_object(
    'balances', v_balances,
    'recent_transactions', v_recent_txns,
    'payout_accounts', v_payout_accs
  );
END;
$$;

-- ────────────────────────────────────────────────────────────
-- 6. get_attendee_wallet: only the signed-in owner of the email
--    (or a platform admin). QR codes only for confirmed tickets.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION get_attendee_wallet(p_email TEXT)
RETURNS TABLE (
  registration_id      UUID,
  ticket_number        TEXT,
  qr_payload           TEXT,
  status               TEXT,
  registered_at        TIMESTAMPTZ,
  transferred_to       TEXT,
  transferred_at       TIMESTAMPTZ,
  event_id             UUID,
  event_title          TEXT,
  start_date           TIMESTAMPTZ,
  end_date             TIMESTAMPTZ,
  timezone             TEXT,
  location_name        TEXT,
  location_address     TEXT,
  is_virtual           BOOLEAN,
  virtual_link         TEXT,
  banner_url           TEXT,
  org_name             TEXT,
  ticket_type_name     TEXT,
  price_minor          BIGINT,
  currency             CHAR(3),
  is_checked_in        BOOLEAN,
  checked_in_at        TIMESTAMPTZ
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    r.id AS registration_id,
    r.ticket_number,
    CASE WHEN r.status = 'confirmed' THEN r.qr_payload ELSE NULL END AS qr_payload,
    r.status,
    r.created_at AS registered_at,
    r.transferred_to_email AS transferred_to,
    r.transferred_at,
    e.id AS event_id,
    e.title AS event_title,
    e.start_date,
    e.end_date,
    e.timezone,
    e.location_name,
    e.location_address,
    e.is_virtual,
    e.virtual_link,
    e.banner_url,
    o.name AS org_name,
    COALESCE(tt.name, 'General Admission') AS ticket_type_name,
    COALESCE(tt.price_minor, 0) AS price_minor,
    COALESCE(tt.currency, 'NGN')::CHAR(3) AS currency,
    (a.id IS NOT NULL) AS is_checked_in,
    a.checked_in_at
  FROM registrations r
  JOIN participants p ON r.participant_id = p.id
  JOIN events e ON r.event_id = e.id
  JOIN organizations o ON r.organization_id = o.id
  LEFT JOIN ticket_types tt ON r.ticket_type_id = tt.id
  LEFT JOIN attendance a ON a.registration_id = r.id
  WHERE lower(trim(p.email)) = lower(trim(p_email))
    AND (
      lower(trim(p_email)) = lower(COALESCE(auth.jwt() ->> 'email', ''))
      OR is_platform_admin()
    )
    AND r.deleted_at IS NULL
  ORDER BY e.start_date DESC;
$$;

-- ────────────────────────────────────────────────────────────
-- 7. transfer_ticket: owner must be signed in with the ticket email
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION transfer_ticket(
  p_ticket_number       TEXT,
  p_current_user_email  TEXT,
  p_new_email           TEXT,
  p_new_first_name      TEXT,
  p_new_last_name       TEXT,
  p_new_phone           TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reg          registrations%ROWTYPE;
  v_participant  participants%ROWTYPE;
  v_event        events%ROWTYPE;
  v_new_pid      UUID;
  v_new_tnum     TEXT;
  v_new_qr       TEXT;
  v_new_reg_id   UUID;
  v_caller_email TEXT := lower(COALESCE(auth.jwt() ->> 'email', ''));
  v_new_email    TEXT := lower(trim(COALESCE(p_new_email, '')));
BEGIN
  IF v_caller_email = '' THEN
    RETURN json_build_object('success', FALSE, 'error', 'UNAUTHENTICATED',
      'message', 'Please sign in to your wallet to transfer tickets');
  END IF;

  IF v_new_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR trim(COALESCE(p_new_first_name, '')) = '' THEN
    RETURN json_build_object('success', FALSE, 'error', 'INVALID_RECIPIENT',
      'message', 'Recipient name and a valid email are required');
  END IF;

  IF v_new_email = v_caller_email THEN
    RETURN json_build_object('success', FALSE, 'error', 'INVALID_RECIPIENT',
      'message', 'You cannot transfer a ticket to yourself');
  END IF;

  SELECT * INTO v_reg
  FROM registrations
  WHERE ticket_number = p_ticket_number
    AND status = 'confirmed'
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object('success', FALSE, 'error', 'TICKET_NOT_FOUND',
      'message', 'Active ticket not found');
  END IF;

  SELECT * INTO v_participant FROM participants WHERE id = v_reg.participant_id;
  IF lower(trim(v_participant.email)) <> v_caller_email THEN
    RETURN json_build_object('success', FALSE, 'error', 'UNAUTHORIZED',
      'message', 'Only the ticket owner can transfer this ticket');
  END IF;

  IF EXISTS (SELECT 1 FROM attendance WHERE registration_id = v_reg.id) THEN
    RETURN json_build_object('success', FALSE, 'error', 'ALREADY_USED',
      'message', 'Ticket has already been checked in and cannot be transferred');
  END IF;

  SELECT * INTO v_event FROM events WHERE id = v_reg.event_id;

  INSERT INTO participants (email, first_name, last_name, phone)
  VALUES (v_new_email, trim(p_new_first_name), trim(COALESCE(p_new_last_name, '')), p_new_phone)
  ON CONFLICT (email) DO UPDATE
    SET phone      = COALESCE(participants.phone, EXCLUDED.phone),
        updated_at = NOW()
  RETURNING id INTO v_new_pid;

  v_new_tnum := generate_ticket_number(COALESCE(v_event.ticket_prefix, 'EP'));
  v_new_qr := encode(convert_to(json_build_object(
                'type', 'eventpass_v1', 'eid', v_reg.event_id, 'pid', v_new_pid,
                'tc', v_new_tnum, 'ttid', v_reg.ticket_type_id
              )::TEXT, 'UTF8'), 'base64');

  UPDATE registrations
  SET status = 'cancelled',
      transferred_to_email = v_new_email,
      transferred_at = NOW(),
      notes = COALESCE(notes, '') || ' [Transferred to ' || v_new_email || ' at ' || NOW()::TEXT || ']',
      updated_at = NOW()
  WHERE id = v_reg.id;

  INSERT INTO registrations (
    event_id, organization_id, participant_id, ticket_number, qr_payload,
    status, registration_source, order_id, ticket_type_id, transferred_from_registration_id
  ) VALUES (
    v_reg.event_id, v_reg.organization_id, v_new_pid, v_new_tnum, v_new_qr,
    'confirmed', 'web', v_reg.order_id, v_reg.ticket_type_id, v_reg.id
  )
  RETURNING id INTO v_new_reg_id;

  RETURN json_build_object(
    'success', TRUE,
    'message', 'Ticket successfully transferred',
    'new_ticket_number', v_new_tnum,
    'recipient_email', v_new_email,
    'transferred_at', NOW()
  );
END;
$$;

-- ────────────────────────────────────────────────────────────
-- 8. Check-in: staff-only, unpaid tickets rejected
-- ────────────────────────────────────────────────────────────
-- Remove the legacy unauthenticated overload from migrations 004/012
DROP FUNCTION IF EXISTS checkin_by_ticket(TEXT, UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION checkin_by_ticket(
  p_ticket_number     TEXT,
  p_event_id          UUID,
  p_method            TEXT DEFAULT 'qr',
  p_device_info       TEXT DEFAULT NULL,
  p_gate_id           UUID DEFAULT NULL,
  p_device_identifier TEXT DEFAULT NULL,
  p_scanned_at        TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_registration  registrations%ROWTYPE;
  v_participant   participants%ROWTYPE;
  v_existing      attendance%ROWTYPE;
  v_order_status  TEXT;
  v_attendance_id UUID;
  v_scan_time     TIMESTAMPTZ := COALESCE(p_scanned_at, NOW());
  v_tier_name     TEXT := 'General Admission';
  v_gate_name     TEXT := NULL;
BEGIN
  IF NOT can_operate_event(p_event_id) THEN
    RETURN json_build_object('success', FALSE, 'error', 'UNAUTHORIZED',
      'message', 'You are not authorized to check in attendees for this event');
  END IF;

  SELECT * INTO v_registration
  FROM registrations
  WHERE ticket_number = p_ticket_number
    AND event_id = p_event_id
    AND status IN ('confirmed', 'pending')
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT * INTO v_registration
    FROM registrations
    WHERE ticket_number = p_ticket_number AND deleted_at IS NULL
    LIMIT 1;

    IF FOUND THEN
      IF v_registration.event_id <> p_event_id THEN
        RETURN json_build_object('success', FALSE, 'error', 'WRONG_EVENT',
          'message', 'Ticket is for a different event');
      ELSE
        RETURN json_build_object('success', FALSE, 'error', 'CANCELLED_OR_REFUNDED',
          'message', 'Ticket is ' || v_registration.status);
      END IF;
    END IF;

    RETURN json_build_object('success', FALSE, 'error', 'TICKET_NOT_FOUND',
      'message', 'Invalid ticket number');
  END IF;

  -- Tickets that belong to an order must be paid
  IF v_registration.order_id IS NOT NULL THEN
    SELECT status INTO v_order_status FROM orders WHERE id = v_registration.order_id;
    IF v_order_status IS DISTINCT FROM 'completed' THEN
      RETURN json_build_object('success', FALSE, 'error', 'PAYMENT_PENDING',
        'message', 'Payment for this ticket has not been completed');
    END IF;
  END IF;

  SELECT * INTO v_existing FROM attendance WHERE registration_id = v_registration.id;

  IF FOUND THEN
    SELECT * INTO v_participant FROM participants WHERE id = v_registration.participant_id;
    IF v_existing.gate_id IS NOT NULL THEN
      SELECT name INTO v_gate_name FROM event_gates WHERE id = v_existing.gate_id;
    END IF;

    RETURN json_build_object(
      'success', FALSE,
      'error', 'ALREADY_CHECKED_IN',
      'message', 'Participant already checked in',
      'checked_in_at', v_existing.checked_in_at,
      'scanned_at', v_existing.scanned_at,
      'gate_name', v_gate_name,
      'participant_name', v_participant.first_name || ' ' || v_participant.last_name,
      'ticket_number', p_ticket_number
    );
  END IF;

  -- Approval-flow registrations (no order) are confirmed on arrival
  IF v_registration.status = 'pending' THEN
    UPDATE registrations SET status = 'confirmed', approved_at = NOW() WHERE id = v_registration.id;
  END IF;

  IF v_registration.ticket_type_id IS NOT NULL THEN
    SELECT name INTO v_tier_name FROM ticket_types WHERE id = v_registration.ticket_type_id;
  END IF;

  SELECT * INTO v_participant FROM participants WHERE id = v_registration.participant_id;

  INSERT INTO attendance (
    registration_id, event_id, organization_id, participant_id,
    checked_in_by, check_in_method, device_info,
    gate_id, device_identifier, sync_status, scanned_at, checked_in_at
  ) VALUES (
    v_registration.id, p_event_id, v_registration.organization_id, v_registration.participant_id,
    auth.uid(), p_method, p_device_info,
    p_gate_id, p_device_identifier, 'online', v_scan_time, NOW()
  )
  RETURNING id INTO v_attendance_id;

  IF p_gate_id IS NOT NULL THEN
    SELECT name INTO v_gate_name FROM event_gates WHERE id = p_gate_id;
  END IF;

  RETURN json_build_object(
    'success', TRUE,
    'attendance_id', v_attendance_id,
    'ticket_number', p_ticket_number,
    'participant_name', v_participant.first_name || ' ' || v_participant.last_name,
    'participant_email', v_participant.email,
    'tier_name', v_tier_name,
    'gate_name', v_gate_name,
    'checked_in_at', NOW()
  );
END;
$$;

CREATE OR REPLACE FUNCTION process_offline_checkin_batch(
  p_event_id          UUID,
  p_gate_id           UUID DEFAULT NULL,
  p_device_identifier TEXT DEFAULT NULL,
  p_device_name       TEXT DEFAULT NULL,
  p_scans             JSONB DEFAULT '[]'::JSONB
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scan_elem       JSONB;
  v_ticket_number   TEXT;
  v_scanned_at_str  TEXT;
  v_scanned_at      TIMESTAMPTZ;
  v_method          TEXT;
  v_registration    registrations%ROWTYPE;
  v_participant     participants%ROWTYPE;
  v_existing        attendance%ROWTYPE;
  v_order_status    TEXT;
  v_attendance_id   UUID;
  v_tier_name       TEXT;
  v_gate_name       TEXT;
  v_synced_count    INT := 0;
  v_conflict_count  INT := 0;
  v_results         JSONB := '[]'::JSONB;
  v_batch_id        UUID;
BEGIN
  IF NOT can_operate_event(p_event_id) THEN
    RETURN json_build_object('success', FALSE, 'error', 'UNAUTHORIZED',
      'message', 'You are not authorized to sync check-ins for this event');
  END IF;

  IF p_scans IS NULL OR jsonb_typeof(p_scans) <> 'array' THEN
    p_scans := '[]'::JSONB;
  END IF;

  IF jsonb_array_length(p_scans) > 2000 THEN
    RETURN json_build_object('success', FALSE, 'error', 'BATCH_TOO_LARGE',
      'message', 'Sync at most 2000 scans per batch');
  END IF;

  IF p_device_identifier IS NOT NULL THEN
    INSERT INTO checkin_devices (event_id, device_identifier, device_name, staff_user_id, gate_id, last_sync_at)
    VALUES (p_event_id, p_device_identifier, p_device_name, auth.uid(), p_gate_id, NOW())
    ON CONFLICT (event_id, device_identifier) DO UPDATE
    SET device_name   = COALESCE(EXCLUDED.device_name, checkin_devices.device_name),
        staff_user_id = COALESCE(auth.uid(), checkin_devices.staff_user_id),
        gate_id       = COALESCE(EXCLUDED.gate_id, checkin_devices.gate_id),
        last_sync_at  = NOW();
  END IF;

  FOR v_scan_elem IN SELECT * FROM jsonb_array_elements(p_scans)
  LOOP
    v_ticket_number  := UPPER(TRIM(v_scan_elem->>'ticket_number'));
    v_scanned_at_str := v_scan_elem->>'scanned_at';
    v_method         := COALESCE(v_scan_elem->>'method', 'qr');

    v_scanned_at := NOW();
    IF v_scanned_at_str IS NOT NULL THEN
      BEGIN
        v_scanned_at := LEAST(v_scanned_at_str::TIMESTAMPTZ, NOW());
      EXCEPTION WHEN OTHERS THEN
        v_scanned_at := NOW();
      END;
    END IF;

    SELECT * INTO v_registration
    FROM registrations
    WHERE ticket_number = v_ticket_number
      AND event_id = p_event_id
      AND deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      v_conflict_count := v_conflict_count + 1;
      v_results := v_results || jsonb_build_object(
        'ticket_number', v_ticket_number, 'status', 'error',
        'error', 'INVALID_TICKET', 'message', 'Ticket not found for this event');
      CONTINUE;
    END IF;

    IF v_registration.status NOT IN ('confirmed', 'pending') THEN
      v_conflict_count := v_conflict_count + 1;
      v_results := v_results || jsonb_build_object(
        'ticket_number', v_ticket_number, 'status', 'error',
        'error', 'CANCELLED_OR_REFUNDED', 'message', 'Ticket is ' || v_registration.status);
      CONTINUE;
    END IF;

    IF v_registration.order_id IS NOT NULL THEN
      SELECT status INTO v_order_status FROM orders WHERE id = v_registration.order_id;
      IF v_order_status IS DISTINCT FROM 'completed' THEN
        v_conflict_count := v_conflict_count + 1;
        v_results := v_results || jsonb_build_object(
          'ticket_number', v_ticket_number, 'status', 'error',
          'error', 'PAYMENT_PENDING', 'message', 'Payment for this ticket has not been completed');
        CONTINUE;
      END IF;
    END IF;

    SELECT * INTO v_existing FROM attendance WHERE registration_id = v_registration.id;

    IF FOUND THEN
      v_conflict_count := v_conflict_count + 1;
      SELECT * INTO v_participant FROM participants WHERE id = v_registration.participant_id;

      v_gate_name := NULL;
      IF v_existing.gate_id IS NOT NULL THEN
        SELECT name INTO v_gate_name FROM event_gates WHERE id = v_existing.gate_id;
      END IF;

      v_results := v_results || jsonb_build_object(
        'ticket_number', v_ticket_number,
        'status', 'conflict',
        'error', 'ALREADY_CHECKED_IN',
        'message', 'Ticket was already checked in at ' || v_existing.checked_in_at::TEXT,
        'prior_checked_in_at', v_existing.checked_in_at,
        'prior_gate_name', v_gate_name,
        'participant_name', v_participant.first_name || ' ' || v_participant.last_name
      );
    ELSE
      IF v_registration.status = 'pending' THEN
        UPDATE registrations SET status = 'confirmed', approved_at = NOW() WHERE id = v_registration.id;
      END IF;

      INSERT INTO attendance (
        registration_id, event_id, organization_id, participant_id,
        checked_in_by, check_in_method, gate_id, device_identifier,
        sync_status, scanned_at, checked_in_at
      ) VALUES (
        v_registration.id, p_event_id, v_registration.organization_id, v_registration.participant_id,
        auth.uid(), v_method, p_gate_id, p_device_identifier,
        'offline_synced', v_scanned_at, NOW()
      )
      RETURNING id INTO v_attendance_id;

      SELECT * INTO v_participant FROM participants WHERE id = v_registration.participant_id;

      v_tier_name := 'General Admission';
      IF v_registration.ticket_type_id IS NOT NULL THEN
        SELECT name INTO v_tier_name FROM ticket_types WHERE id = v_registration.ticket_type_id;
      END IF;

      v_synced_count := v_synced_count + 1;
      v_results := v_results || jsonb_build_object(
        'ticket_number', v_ticket_number,
        'status', 'synced',
        'attendance_id', v_attendance_id,
        'participant_name', v_participant.first_name || ' ' || v_participant.last_name,
        'tier_name', v_tier_name,
        'scanned_at', v_scanned_at
      );
    END IF;
  END LOOP;

  INSERT INTO checkin_sync_batches (
    event_id, device_identifier, device_name, staff_user_id, gate_id,
    total_scans, synced_count, conflict_count, batch_payload
  ) VALUES (
    p_event_id, p_device_identifier, p_device_name, auth.uid(), p_gate_id,
    jsonb_array_length(p_scans), v_synced_count, v_conflict_count, p_scans
  )
  RETURNING id INTO v_batch_id;

  RETURN json_build_object(
    'success', TRUE,
    'batch_id', v_batch_id,
    'total_scans', jsonb_array_length(p_scans),
    'synced_count', v_synced_count,
    'conflict_count', v_conflict_count,
    'results', v_results
  );
END;
$$;

CREATE OR REPLACE FUNCTION get_event_operations_summary(p_event_id UUID)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_gates JSONB;
  v_device_count INT;
  v_offline_synced_count INT;
  v_online_count INT;
BEGIN
  IF NOT can_operate_event(p_event_id) THEN
    RAISE EXCEPTION 'Forbidden: not authorized for this event' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(gate ORDER BY gate->>'name'), '[]'::JSONB)
  INTO v_gates
  FROM (
    SELECT jsonb_build_object(
      'id', g.id,
      'name', g.name,
      'code', g.code,
      'description', g.description,
      'is_active', g.is_active,
      'checkin_count', COUNT(a.id)
    ) AS gate
    FROM event_gates g
    LEFT JOIN attendance a ON a.gate_id = g.id
    WHERE g.event_id = p_event_id
    GROUP BY g.id, g.name, g.code, g.description, g.is_active
  ) s;

  SELECT COUNT(*) INTO v_device_count FROM checkin_devices WHERE event_id = p_event_id;

  SELECT
    COUNT(*) FILTER (WHERE sync_status = 'offline_synced'),
    COUNT(*) FILTER (WHERE sync_status = 'online')
  INTO v_offline_synced_count, v_online_count
  FROM attendance
  WHERE event_id = p_event_id;

  RETURN json_build_object(
    'gates', v_gates,
    'device_count', v_device_count,
    'online_checkins', v_online_count,
    'offline_synced_checkins', v_offline_synced_count
  );
END;
$$;

-- ────────────────────────────────────────────────────────────
-- 9. Function privileges
--    Supabase grants EXECUTE on public functions to anon and
--    authenticated by default, so revoke explicitly.
-- ────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION record_successful_payment(TEXT, TEXT, JSONB, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_successful_payment(TEXT, TEXT, JSONB, BIGINT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION release_expired_orders(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION release_expired_orders(UUID) TO service_role;

-- Signed-in only
REVOKE ALL ON FUNCTION get_organizer_financial_summary(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_organizer_financial_summary(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION get_attendee_wallet(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_attendee_wallet(TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION transfer_ticket(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION transfer_ticket(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION checkin_by_ticket(TEXT, UUID, TEXT, TEXT, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION checkin_by_ticket(TEXT, UUID, TEXT, TEXT, UUID, TEXT, TIMESTAMPTZ) TO authenticated, service_role;

REVOKE ALL ON FUNCTION process_offline_checkin_batch(UUID, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION process_offline_checkin_batch(UUID, UUID, TEXT, TEXT, JSONB) TO authenticated, service_role;

REVOKE ALL ON FUNCTION get_event_operations_summary(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_event_operations_summary(UUID) TO authenticated, service_role;

-- Public checkout stays available to anonymous attendees
GRANT EXECUTE ON FUNCTION create_ticket_order(UUID, TEXT, TEXT, TEXT, JSONB, JSONB, JSONB) TO anon, authenticated, service_role;

-- Payment ledger / webhook tables are written only by the server
REVOKE INSERT, UPDATE, DELETE ON payment_transactions, payment_webhook_events, organizer_balances FROM anon, authenticated;

-- ────────────────────────────────────────────────────────────
-- 10. Fix orders RLS policy (avoid querying auth.users directly,
--     which throws "permission denied for table users" for clients)
-- ────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Users can view their own orders" ON orders;
CREATE POLICY "Users can view their own orders"
  ON orders FOR SELECT
  USING (
    user_id = auth.uid()
    OR lower(customer_email) = lower(COALESCE(auth.jwt() ->> 'email', ''))
  );

NOTIFY pgrst, 'reload schema';
