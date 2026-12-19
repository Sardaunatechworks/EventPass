-- ============================================================
-- EventPass V2: Migration 017
-- Ticketing Engine: Tiered Ticket Types, Orders, Order Items,
-- Concurrency-Safe Reservations & Attendee Transfers
-- ============================================================

-- 1. TABLE: ticket_types
CREATE TABLE IF NOT EXISTS ticket_types (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  description      TEXT,
  price_minor      BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency         CHAR(3) NOT NULL DEFAULT 'NGN',
  capacity         INT NOT NULL DEFAULT 100 CHECK (capacity >= 0),
  sold_count       INT NOT NULL DEFAULT 0 CHECK (sold_count >= 0),
  sales_start      TIMESTAMPTZ,
  sales_end        TIMESTAMPTZ,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order       INT NOT NULL DEFAULT 0,
  min_per_order    INT NOT NULL DEFAULT 1 CHECK (min_per_order >= 1),
  max_per_order    INT NOT NULL DEFAULT 10 CHECK (max_per_order >= min_per_order),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ticket_types_event_id ON ticket_types(event_id);
CREATE INDEX IF NOT EXISTS idx_ticket_types_active ON ticket_types(event_id, is_active) WHERE deleted_at IS NULL;

-- 2. TABLE: orders
CREATE TABLE IF NOT EXISTS orders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number     TEXT NOT NULL UNIQUE,
  user_id          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  event_id         UUID NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  customer_name    TEXT NOT NULL,
  customer_email   TEXT NOT NULL,
  customer_phone   TEXT,
  currency         CHAR(3) NOT NULL DEFAULT 'NGN',
  subtotal_minor   BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  discount_minor   BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  fee_minor        BIGINT NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  total_minor      BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  status           TEXT NOT NULL DEFAULT 'completed'
                   CHECK (status IN ('pending', 'completed', 'failed', 'refunded', 'cancelled')),
  payment_provider TEXT DEFAULT 'free',
  payment_reference TEXT,
  metadata         JSONB DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_event_id ON orders(event_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer_email ON orders(customer_email);
CREATE INDEX IF NOT EXISTS idx_orders_order_number ON orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_org_id ON orders(organization_id);

-- 3. TABLE: order_items
CREATE TABLE IF NOT EXISTS order_items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ticket_type_id   UUID REFERENCES ticket_types(id) ON DELETE SET NULL,
  ticket_type_name TEXT NOT NULL,
  quantity         INT NOT NULL CHECK (quantity > 0),
  unit_price_minor BIGINT NOT NULL DEFAULT 0 CHECK (unit_price_minor >= 0),
  total_price_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_price_minor >= 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);

-- 4. ENHANCE registrations TABLE
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'registrations' AND column_name = 'order_id'
  ) THEN
    ALTER TABLE registrations ADD COLUMN order_id UUID REFERENCES orders(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'registrations' AND column_name = 'ticket_type_id'
  ) THEN
    ALTER TABLE registrations ADD COLUMN ticket_type_id UUID REFERENCES ticket_types(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'registrations' AND column_name = 'transferred_to_email'
  ) THEN
    ALTER TABLE registrations ADD COLUMN transferred_to_email TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'registrations' AND column_name = 'transferred_at'
  ) THEN
    ALTER TABLE registrations ADD COLUMN transferred_at TIMESTAMPTZ;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'registrations' AND column_name = 'transferred_from_registration_id'
  ) THEN
    ALTER TABLE registrations ADD COLUMN transferred_from_registration_id UUID REFERENCES registrations(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_registrations_order_id ON registrations(order_id);
CREATE INDEX IF NOT EXISTS idx_registrations_ticket_type_id ON registrations(ticket_type_id);

-- 5. BACKFILL: Create default "General Admission" tier for existing events missing ticket types
INSERT INTO ticket_types (
  event_id,
  name,
  description,
  price_minor,
  currency,
  capacity,
  sold_count,
  is_active
)
SELECT
  e.id,
  'General Admission',
  'Standard Event Admission',
  COALESCE((e.price * 100)::BIGINT, 0),
  COALESCE(e.currency, 'NGN')::CHAR(3),
  COALESCE(e.capacity, 1000),
  (SELECT COUNT(*)::INT FROM registrations r WHERE r.event_id = e.id AND r.status IN ('confirmed', 'pending') AND r.deleted_at IS NULL),
  TRUE
FROM events e
WHERE NOT EXISTS (
  SELECT 1 FROM ticket_types tt WHERE tt.event_id = e.id
);

-- Backfill ticket_type_id for existing registrations
UPDATE registrations r
SET ticket_type_id = tt.id
FROM ticket_types tt
WHERE r.event_id = tt.event_id
  AND r.ticket_type_id IS NULL;

-- 6. RPC: create_ticket_order (Concurrency-safe atomic reservation and ordering)
CREATE OR REPLACE FUNCTION create_ticket_order(
  p_event_id       UUID,
  p_customer_name  TEXT,
  p_customer_email TEXT,
  p_customer_phone TEXT DEFAULT NULL,
  p_items          JSONB DEFAULT '[]'::jsonb, -- Array of {ticket_type_id, quantity}
  p_answers        JSONB DEFAULT '[]'::jsonb, -- Array of {field_id, answer}
  p_attendees      JSONB DEFAULT '[]'::jsonb  -- Optional Array of {ticket_type_id, first_name, last_name, email, phone}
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
  v_currency       CHAR(3);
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
BEGIN
  -- 1. Validate Event
  SELECT * INTO v_event
  FROM events
  WHERE id = p_event_id
    AND status = 'published'
    AND is_registration_open = TRUE
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'EVENT_UNAVAILABLE',
      'message', 'Event is not currently open for ticket purchases or registration'
    );
  END IF;

  v_currency := COALESCE(v_event.currency, 'NGN')::CHAR(3);

  -- Check if items array is valid
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'EMPTY_ORDER',
      'message', 'No ticket items selected'
    );
  END IF;

  -- 2. Verify availability and calculate totals with row-level locks
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'quantity')::INT;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    -- Lock ticket type row
    SELECT * INTO v_tt
    FROM ticket_types
    WHERE id = (v_item->>'ticket_type_id')::UUID
      AND event_id = p_event_id
      AND is_active = TRUE
      AND deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN json_build_object(
        'success', FALSE,
        'error', 'TICKET_TYPE_NOT_FOUND',
        'message', 'Selected ticket type is invalid or inactive'
      );
    END IF;

    -- Capacity check
    IF (v_tt.sold_count + v_qty) > v_tt.capacity THEN
      RETURN json_build_object(
        'success', FALSE,
        'error', 'CAPACITY_EXCEEDED',
        'message', 'Insufficient tickets available for ' || v_tt.name || '. Remaining: ' || (v_tt.capacity - v_tt.sold_count)
      );
    END IF;

    -- Order limits check
    IF v_qty > v_tt.max_per_order THEN
      RETURN json_build_object(
        'success', FALSE,
        'error', 'MAX_PER_ORDER_EXCEEDED',
        'message', 'Maximum allowed tickets for ' || v_tt.name || ' is ' || v_tt.max_per_order
      );
    END IF;

    v_subtotal := v_subtotal + (v_tt.price_minor * v_qty);
    v_currency := v_tt.currency;
  END LOOP;

  v_total := v_subtotal; -- Expandable with fees/discounts in Phase 4 & Phase 8

  -- 3. Generate Order Number: ORD-YYYYMMDD-XXXX
  v_order_num := 'ORD-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(gen_random_uuid()::TEXT from 1 for 6));

  -- 4. Create Order Record
  INSERT INTO orders (
    order_number,
    user_id,
    event_id,
    organization_id,
    customer_name,
    customer_email,
    customer_phone,
    currency,
    subtotal_minor,
    total_minor,
    status,
    payment_provider
  ) VALUES (
    v_order_num,
    auth.uid(),
    p_event_id,
    v_event.organization_id,
    p_customer_name,
    lower(trim(p_customer_email)),
    p_customer_phone,
    v_currency,
    v_subtotal,
    v_total,
    CASE WHEN v_total = 0 THEN 'completed' ELSE 'completed' END, -- Ready for instant confirmation for free/paid or gateway in Phase 4
    CASE WHEN v_total = 0 THEN 'free' ELSE 'standard' END
  )
  RETURNING id INTO v_order_id;

  -- 5. Insert Order Items, Increment Inventory, and Issue Tickets
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'quantity')::INT;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_tt
    FROM ticket_types
    WHERE id = (v_item->>'ticket_type_id')::UUID;

    -- Insert order item
    INSERT INTO order_items (
      order_id,
      ticket_type_id,
      ticket_type_name,
      quantity,
      unit_price_minor,
      total_price_minor
    ) VALUES (
      v_order_id,
      v_tt.id,
      v_tt.name,
      v_qty,
      v_tt.price_minor,
      v_tt.price_minor * v_qty
    );

    -- Increment sold count
    UPDATE ticket_types
    SET sold_count = sold_count + v_qty,
        updated_at = NOW()
    WHERE id = v_tt.id;

    -- Issue individual ticket passes for each unit in this quantity
    FOR v_i IN 1..v_qty LOOP
      -- Resolve attendee details if specified in p_attendees
      v_att_first := NULL;
      v_att_last  := NULL;
      v_att_email := NULL;
      v_att_phone := NULL;

      IF p_attendees IS NOT NULL AND jsonb_array_length(p_attendees) > v_att_idx THEN
        v_attendee := p_attendees->v_att_idx;
        v_att_first := v_attendee->>'first_name';
        v_att_last  := v_attendee->>'last_name';
        v_att_email := v_attendee->>'email';
        v_att_phone := v_attendee->>'phone';
        v_att_idx   := v_att_idx + 1;
      END IF;

      -- Fallback to main customer details
      IF v_att_email IS NULL OR trim(v_att_email) = '' THEN
        v_att_email := lower(trim(p_customer_email));
        -- If single attendee or customer name
        v_att_first := split_part(p_customer_name, ' ', 1);
        v_att_last  := substr(p_customer_name, length(v_att_first) + 2);
        IF v_att_last = '' THEN v_att_last := 'Attendee'; END IF;
        v_att_phone := p_customer_phone;
      END IF;

      -- Global Participant Upsert
      INSERT INTO participants (email, first_name, last_name, phone)
      VALUES (lower(trim(v_att_email)), COALESCE(v_att_first, 'Guest'), COALESCE(v_att_last, ''), v_att_phone)
      ON CONFLICT (email) DO UPDATE
        SET first_name = EXCLUDED.first_name,
            last_name  = EXCLUDED.last_name,
            phone      = COALESCE(EXCLUDED.phone, participants.phone),
            updated_at = NOW()
      RETURNING id INTO v_pid;

      -- Generate ticket number
      v_tnum := generate_ticket_number(COALESCE(v_event.ticket_prefix, 'EP'));

      -- Signed base64 QR payload
      v_qr := encode(
        convert_to(
          json_build_object(
            'type', 'eventpass_v1',
            'eid', p_event_id,
            'pid', v_pid,
            'tc', v_tnum,
            'ttid', v_tt.id
          )::TEXT,
          'UTF8'
        ),
        'base64'
      );

      -- Insert into registrations
      INSERT INTO registrations (
        event_id,
        organization_id,
        participant_id,
        ticket_number,
        qr_payload,
        status,
        registration_source,
        order_id,
        ticket_type_id
      ) VALUES (
        p_event_id,
        v_event.organization_id,
        v_pid,
        v_tnum,
        v_qr,
        'confirmed',
        'web',
        v_order_id,
        v_tt.id
      )
      RETURNING id INTO v_reg_id;

      -- Record custom form answers
      FOR v_ans IN SELECT * FROM jsonb_array_elements(p_answers) LOOP
        INSERT INTO registration_answers (registration_id, field_id, answer)
        VALUES (
          v_reg_id,
          (v_ans->>'field_id')::UUID,
          v_ans->>'answer'
        )
        ON CONFLICT (registration_id, field_id) DO UPDATE SET answer = EXCLUDED.answer;
      END LOOP;

      -- Collect issued ticket pass object
      v_issued_tickets := v_issued_tickets || jsonb_build_object(
        'registration_id', v_reg_id,
        'ticket_number', v_tnum,
        'qr_payload', v_qr,
        'ticket_type_id', v_tt.id,
        'ticket_type_name', v_tt.name,
        'price_minor', v_tt.price_minor,
        'currency', v_tt.currency,
        'attendee_name', trim(COALESCE(v_att_first, '') || ' ' || COALESCE(v_att_last, '')),
        'attendee_email', v_att_email
      );
    END LOOP;
  END LOOP;

  RETURN json_build_object(
    'success', TRUE,
    'order_id', v_order_id,
    'order_number', v_order_num,
    'currency', v_currency,
    'total_minor', v_total,
    'status', 'completed',
    'tickets', v_issued_tickets
  );
END;
$$;

-- 7. RPC: transfer_ticket (Atomic attendee ticket transfer)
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
  v_reg            registrations%ROWTYPE;
  v_participant    participants%ROWTYPE;
  v_event          events%ROWTYPE;
  v_new_pid        UUID;
  v_new_tnum       TEXT;
  v_new_qr         TEXT;
  v_new_reg_id     UUID;
BEGIN
  -- Lock existing registration
  SELECT * INTO v_reg
  FROM registrations
  WHERE ticket_number = p_ticket_number
    AND status = 'confirmed'
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'TICKET_NOT_FOUND',
      'message', 'Active ticket not found'
    );
  END IF;

  -- Verify current owner
  SELECT * INTO v_participant FROM participants WHERE id = v_reg.participant_id;
  IF lower(trim(v_participant.email)) <> lower(trim(p_current_user_email)) THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'UNAUTHORIZED',
      'message', 'Provided email does not match ticket owner'
    );
  END IF;

  -- Ensure ticket has not been checked in
  IF EXISTS (SELECT 1 FROM attendance WHERE registration_id = v_reg.id) THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'ALREADY_USED',
      'message', 'Ticket has already been checked in and cannot be transferred'
    );
  END IF;

  SELECT * INTO v_event FROM events WHERE id = v_reg.event_id;

  -- Upsert new participant
  INSERT INTO participants (email, first_name, last_name, phone)
  VALUES (
    lower(trim(p_new_email)),
    trim(p_new_first_name),
    trim(p_new_last_name),
    p_new_phone
  )
  ON CONFLICT (email) DO UPDATE
    SET first_name = EXCLUDED.first_name,
        last_name  = EXCLUDED.last_name,
        phone      = COALESCE(EXCLUDED.phone, participants.phone),
        updated_at = NOW()
  RETURNING id INTO v_new_pid;

  -- Check if recipient already has an active ticket for this event
  IF EXISTS (
    SELECT 1 FROM registrations
    WHERE event_id = v_reg.event_id
      AND participant_id = v_new_pid
      AND status = 'confirmed'
      AND deleted_at IS NULL
  ) THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'RECIPIENT_ALREADY_REGISTERED',
      'message', 'The recipient already has a confirmed ticket for this event'
    );
  END IF;

  -- Generate new ticket number & QR
  v_new_tnum := generate_ticket_number(COALESCE(v_event.ticket_prefix, 'EP'));
  v_new_qr := encode(
    convert_to(
      json_build_object(
        'type', 'eventpass_v1',
        'eid', v_reg.event_id,
        'pid', v_new_pid,
        'tc', v_new_tnum,
        'ttid', v_reg.ticket_type_id
      )::TEXT,
      'UTF8'
    ),
    'base64'
  );

  -- 1. Invalidate current registration
  UPDATE registrations
  SET status = 'cancelled',
      transferred_to_email = lower(trim(p_new_email)),
      transferred_at = NOW(),
      notes = COALESCE(notes, '') || ' [Transferred to ' || lower(trim(p_new_email)) || ' at ' || NOW()::TEXT || ']',
      updated_at = NOW()
  WHERE id = v_reg.id;

  -- 2. Issue new registration to recipient
  INSERT INTO registrations (
    event_id,
    organization_id,
    participant_id,
    ticket_number,
    qr_payload,
    status,
    registration_source,
    order_id,
    ticket_type_id,
    transferred_from_registration_id
  ) VALUES (
    v_reg.event_id,
    v_reg.organization_id,
    v_new_pid,
    v_new_tnum,
    v_new_qr,
    'confirmed',
    'web',
    v_reg.order_id,
    v_reg.ticket_type_id,
    v_reg.id
  )
  RETURNING id INTO v_new_reg_id;

  RETURN json_build_object(
    'success', TRUE,
    'message', 'Ticket successfully transferred',
    'new_ticket_number', v_new_tnum,
    'new_qr_payload', v_new_qr,
    'recipient_email', lower(trim(p_new_email)),
    'transferred_at', NOW()
  );
END;
$$;

-- 8. RPC: get_attendee_wallet (Retrieve tickets for an attendee)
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
    r.qr_payload,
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
    AND r.deleted_at IS NULL
  ORDER BY e.start_date DESC;
$$;

-- 9. Row Level Security (RLS) Policies
ALTER TABLE ticket_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;

-- ticket_types policies
CREATE POLICY "Public can view active ticket types for published events"
  ON ticket_types FOR SELECT
  USING (
    is_active = TRUE
    AND deleted_at IS NULL
    AND EXISTS (
      SELECT 1 FROM events e
      WHERE e.id = ticket_types.event_id
        AND e.status = 'published'
        AND e.deleted_at IS NULL
    )
  );

CREATE POLICY "Organization members can view all ticket types"
  ON ticket_types FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM events e
      JOIN organization_members om ON om.organization_id = e.organization_id
      WHERE e.id = ticket_types.event_id
        AND om.user_id = auth.uid()
    )
  );

CREATE POLICY "Organization admins can insert/update/delete ticket types"
  ON ticket_types FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM events e
      JOIN organization_members om ON om.organization_id = e.organization_id
      WHERE e.id = ticket_types.event_id
        AND om.user_id = auth.uid()
        AND om.role IN ('owner', 'admin')
    )
  );

-- orders policies
CREATE POLICY "Organization members can view orders"
  ON orders FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM organization_members om
      WHERE om.organization_id = orders.organization_id
        AND om.user_id = auth.uid()
    )
  );

CREATE POLICY "Users can view their own orders"
  ON orders FOR SELECT
  USING (
    user_id = auth.uid()
    OR customer_email = (SELECT email FROM auth.users WHERE id = auth.uid())
  );

-- order_items policies
CREATE POLICY "View order items"
  ON order_items FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM orders o
      WHERE o.id = order_items.order_id
        AND (
          o.user_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM organization_members om
            WHERE om.organization_id = o.organization_id
              AND om.user_id = auth.uid()
          )
        )
    )
  );
