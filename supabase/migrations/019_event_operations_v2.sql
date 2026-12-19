-- ============================================================
-- EventPass V2 — Migration 019: Event Operations & Offline Check-In
-- Multi-gate entry, device tracking, offline sync batches,
-- conflict-tolerant check-in processing, and staff scoping
-- ============================================================

-- 1. Create event_gates table
CREATE TABLE IF NOT EXISTS event_gates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  code            TEXT,
  description     TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, name)
);

CREATE INDEX IF NOT EXISTS idx_event_gates_event_id ON event_gates(event_id);
CREATE INDEX IF NOT EXISTS idx_event_gates_org_id ON event_gates(organization_id);

-- Updated_at trigger
DROP TRIGGER IF EXISTS trg_event_gates_updated_at ON event_gates;
CREATE TRIGGER trg_event_gates_updated_at
  BEFORE UPDATE ON event_gates
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- 2. Create checkin_devices table
CREATE TABLE IF NOT EXISTS checkin_devices (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  device_identifier TEXT NOT NULL,
  device_name       TEXT,
  staff_user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  gate_id           UUID REFERENCES event_gates(id) ON DELETE SET NULL,
  app_version       TEXT,
  last_sync_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, device_identifier)
);

CREATE INDEX IF NOT EXISTS idx_checkin_devices_event_id ON checkin_devices(event_id);
CREATE INDEX IF NOT EXISTS idx_checkin_devices_gate_id ON checkin_devices(gate_id);

-- 3. Create checkin_sync_batches table (Audit log of offline batch syncs)
CREATE TABLE IF NOT EXISTS checkin_sync_batches (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  device_identifier TEXT,
  device_name       TEXT,
  staff_user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  gate_id           UUID REFERENCES event_gates(id) ON DELETE SET NULL,
  total_scans       INT NOT NULL DEFAULT 0,
  synced_count      INT NOT NULL DEFAULT 0,
  conflict_count    INT NOT NULL DEFAULT 0,
  batch_payload     JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_checkin_sync_batches_event_id ON checkin_sync_batches(event_id);

-- 4. Alter attendance table with gate, device, and offline sync tracking
ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS gate_id           UUID REFERENCES event_gates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS device_identifier TEXT,
  ADD COLUMN IF NOT EXISTS sync_status       TEXT NOT NULL DEFAULT 'online'
    CHECK (sync_status IN ('online', 'offline_synced', 'conflict_resolved')),
  ADD COLUMN IF NOT EXISTS scanned_at        TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_attendance_gate_id ON attendance(gate_id);
CREATE INDEX IF NOT EXISTS idx_attendance_sync_status ON attendance(sync_status);

-- 5. Upgrade checkin_by_ticket function to support gate_id, device_identifier & scanned_at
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
  v_attendance_id UUID;
  v_scan_time     TIMESTAMPTZ := COALESCE(p_scanned_at, NOW());
  v_tier_name     TEXT := 'General Admission';
  v_gate_name     TEXT := NULL;
BEGIN
  -- Lock the registration row to prevent race conditions
  SELECT * INTO v_registration
  FROM registrations
  WHERE ticket_number = p_ticket_number
    AND event_id = p_event_id
    AND status IN ('confirmed', 'pending')
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Check if ticket exists in any status (cancelled or wrong event)
    SELECT * INTO v_registration
    FROM registrations
    WHERE ticket_number = p_ticket_number
      AND deleted_at IS NULL
    LIMIT 1;

    IF FOUND THEN
      IF v_registration.event_id <> p_event_id THEN
        RETURN json_build_object(
          'success', FALSE,
          'error', 'WRONG_EVENT',
          'message', 'Ticket is for a different event'
        );
      ELSE
        RETURN json_build_object(
          'success', FALSE,
          'error', 'CANCELLED_OR_REFUNDED',
          'message', 'Ticket is ' || v_registration.status
        );
      END IF;
    END IF;

    RETURN json_build_object(
      'success', FALSE,
      'error', 'TICKET_NOT_FOUND',
      'message', 'Invalid ticket number'
    );
  END IF;

  -- Check for existing attendance record
  SELECT * INTO v_existing
  FROM attendance
  WHERE registration_id = v_registration.id;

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

  -- If status is pending, confirm registration on check-in
  IF v_registration.status = 'pending' THEN
    UPDATE registrations
    SET status = 'confirmed',
        approved_at = NOW()
    WHERE id = v_registration.id;
  END IF;

  -- Look up tier name if present
  IF v_registration.ticket_type_id IS NOT NULL THEN
    SELECT name INTO v_tier_name FROM ticket_types WHERE id = v_registration.ticket_type_id;
  END IF;

  -- Fetch participant info
  SELECT * INTO v_participant FROM participants WHERE id = v_registration.participant_id;

  -- Record attendance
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

-- 6. RPC: Atomic Offline Check-In Batch Reconciliation
-- Processes a queue of offline scans collected when disconnected.
-- Detects and reports conflicts without aborting the entire batch.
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
  v_attendance_id   UUID;
  v_tier_name       TEXT;
  v_gate_name       TEXT;
  v_synced_count    INT := 0;
  v_conflict_count  INT := 0;
  v_results         JSONB := '[]'::JSONB;
  v_batch_id        UUID;
BEGIN
  -- Upsert device record if identifier provided
  IF p_device_identifier IS NOT NULL THEN
    INSERT INTO checkin_devices (
      event_id, device_identifier, device_name, staff_user_id, gate_id, last_sync_at
    ) VALUES (
      p_event_id, p_device_identifier, p_device_name, auth.uid(), p_gate_id, NOW()
    )
    ON CONFLICT (event_id, device_identifier) DO UPDATE
    SET device_name   = COALESCE(EXCLUDED.device_name, checkin_devices.device_name),
        staff_user_id = COALESCE(auth.uid(), checkin_devices.staff_user_id),
        gate_id       = COALESCE(EXCLUDED.gate_id, checkin_devices.gate_id),
        last_sync_at  = NOW();
  END IF;

  -- Process each scan in batch
  FOR v_scan_elem IN SELECT * FROM jsonb_array_elements(p_scans)
  LOOP
    v_ticket_number  := UPPER(TRIM(v_scan_elem->>'ticket_number'));
    v_scanned_at_str := v_scan_elem->>'scanned_at';
    v_method         := COALESCE(v_scan_elem->>'method', 'qr');

    IF v_scanned_at_str IS NOT NULL THEN
      BEGIN
        v_scanned_at := v_scanned_at_str::TIMESTAMPTZ;
      EXCEPTION WHEN OTHERS THEN
        v_scanned_at := NOW();
      END;
    ELSE
      v_scanned_at := NOW();
    END IF;

    -- Look up registration with row lock
    SELECT * INTO v_registration
    FROM registrations
    WHERE ticket_number = v_ticket_number
      AND event_id = p_event_id
      AND deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      v_conflict_count := v_conflict_count + 1;
      v_results := v_results || jsonb_build_object(
        'ticket_number', v_ticket_number,
        'status', 'error',
        'error', 'INVALID_TICKET',
        'message', 'Ticket not found for this event'
      );
      CONTINUE;
    END IF;

    -- Check if ticket already has attendance record
    SELECT * INTO v_existing
    FROM attendance
    WHERE registration_id = v_registration.id;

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
      -- New check-in: Insert attendance record
      IF v_registration.status = 'pending' THEN
        UPDATE registrations
        SET status = 'confirmed',
            approved_at = NOW()
        WHERE id = v_registration.id;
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

  -- Record audit batch entry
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

-- 7. RPC: Get Event Operations Summary (Gates, Device count, Checkin breakdown)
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
  -- Aggregate gates with check-in count
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', g.id,
      'name', g.name,
      'code', g.code,
      'description', g.description,
      'is_active', g.is_active,
      'checkin_count', COUNT(a.id)
    ) ORDER BY g.name ASC
  ), '[]'::JSONB)
  INTO v_gates
  FROM event_gates g
  LEFT JOIN attendance a ON a.gate_id = g.id
  WHERE g.event_id = p_event_id
  GROUP BY g.id, g.name, g.code, g.description, g.is_active;

  -- Count registered devices
  SELECT COUNT(*) INTO v_device_count
  FROM checkin_devices
  WHERE event_id = p_event_id;

  -- Count online vs offline-synced attendances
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

-- 8. Row Level Security Policies
ALTER TABLE event_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkin_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkin_sync_batches ENABLE ROW LEVEL SECURITY;

-- event_gates RLS:
-- 1. Org members can view and manage gates
CREATE POLICY "org_members_can_view_event_gates"
  ON event_gates FOR SELECT
  USING (is_org_member(organization_id));

CREATE POLICY "org_admins_can_manage_event_gates"
  ON event_gates FOR ALL
  USING (is_org_admin(organization_id));

-- 2. Assigned event staff can view gates for their event
CREATE POLICY "event_staff_can_view_event_gates"
  ON event_gates FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM event_staff
      WHERE event_staff.event_id = event_gates.event_id
        AND event_staff.user_id = auth.uid()
    )
  );

-- checkin_devices RLS:
CREATE POLICY "org_members_can_view_checkin_devices"
  ON checkin_devices FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM events
      WHERE events.id = checkin_devices.event_id
        AND is_org_member(events.organization_id)
    )
  );

CREATE POLICY "staff_can_upsert_checkin_devices"
  ON checkin_devices FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM events
      WHERE events.id = checkin_devices.event_id
        AND (
          is_org_member(events.organization_id)
          OR EXISTS (
            SELECT 1 FROM event_staff
            WHERE event_staff.event_id = events.id
              AND event_staff.user_id = auth.uid()
          )
        )
    )
  );

-- checkin_sync_batches RLS:
CREATE POLICY "org_members_can_view_sync_batches"
  ON checkin_sync_batches FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM events
      WHERE events.id = checkin_sync_batches.event_id
        AND is_org_member(events.organization_id)
    )
  );

CREATE POLICY "staff_can_insert_sync_batches"
  ON checkin_sync_batches FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM events
      WHERE events.id = checkin_sync_batches.event_id
        AND (
          is_org_member(events.organization_id)
          OR EXISTS (
            SELECT 1 FROM event_staff
            WHERE event_staff.event_id = events.id
              AND event_staff.user_id = auth.uid()
          )
        )
    )
  );
