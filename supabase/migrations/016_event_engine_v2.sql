-- ============================================================
-- EventPass V2: 016_event_engine_v2.sql
-- Event Engine Modernization: Categories, Multi-Country Lifecycles & Visibility
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- 1. TABLE: event_categories
-- Admin-managed event taxonomy
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS event_categories (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL UNIQUE,
  slug        TEXT NOT NULL UNIQUE,
  icon        TEXT,
  description TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER set_event_categories_updated_at
  BEFORE UPDATE ON event_categories
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- Seed core pan-African event categories
INSERT INTO event_categories (name, slug, icon, description, is_active)
VALUES
  ('Technology & AI', 'technology-ai', 'laptop', 'Developer conferences, AI workshops, hackathons, and tech meetups', TRUE),
  ('Business & Networking', 'business-networking', 'briefcase', 'Entrepreneurship summits, executive masterclasses, investor dinners, and business expos', TRUE),
  ('Arts, Music & Culture', 'arts-music-culture', 'music', 'Concerts, creative arts showcases, cultural festivals, and entertainment galas', TRUE),
  ('Education & Training', 'education-training', 'book', 'Academic workshops, vocational bootcamps, certification classes, and training cohorts', TRUE),
  ('Sports & Fitness', 'sports-fitness', 'activity', 'Marathons, athletic tournaments, esports, fitness bootcamps, and wellness runs', TRUE),
  ('Community & Social', 'community-social', 'users', 'Community gatherings, alumni reunions, charity fundraisers, and faith conventions', TRUE),
  ('Health & Wellness', 'health-wellness', 'heart', 'Medical conferences, mental health seminars, wellness retreats, and public health forums', TRUE),
  ('Fashion & Lifestyle', 'fashion-lifestyle', 'sparkles', 'Runway showcases, culinary expos, wine tastings, and lifestyle exhibitions', TRUE)
ON CONFLICT (slug) DO UPDATE
SET name = EXCLUDED.name,
    icon = EXCLUDED.icon,
    description = EXCLUDED.description;


-- ────────────────────────────────────────────────────────────
-- 2. ALTER TABLE: events
-- Add category_id, country_id, event_format, visibility, and tags
-- ────────────────────────────────────────────────────────────

-- Add new columns safely
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'category_id') THEN
    ALTER TABLE events ADD COLUMN category_id UUID REFERENCES event_categories(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'country_id') THEN
    ALTER TABLE events ADD COLUMN country_id UUID REFERENCES countries(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'event_format') THEN
    ALTER TABLE events ADD COLUMN event_format TEXT NOT NULL DEFAULT 'in_person'
      CHECK (event_format IN ('in_person', 'virtual', 'hybrid'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'visibility') THEN
    ALTER TABLE events ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'
      CHECK (visibility IN ('public', 'unlisted', 'private', 'invite_only'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'tags') THEN
    ALTER TABLE events ADD COLUMN tags TEXT[] DEFAULT '{}';
  END IF;
END $$;

-- Expand events.status CHECK constraint to support the full V2 lifecycle
DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  -- Find existing status check constraint name
  SELECT conname INTO v_constraint_name
  FROM pg_constraint
  WHERE conrelid = 'events'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%status%IN%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE 'ALTER TABLE events DROP CONSTRAINT ' || quote_ident(v_constraint_name);
  END IF;

  ALTER TABLE events ADD CONSTRAINT chk_events_v2_status
    CHECK (status IN (
      'draft',
      'pending_review',
      'published',
      'sales_paused',
      'sold_out',
      'ongoing',
      'completed',
      'ended',
      'postponed',
      'cancelled',
      'archived'
    ));
END $$;

-- Backfill existing events
UPDATE events
SET 
  country_id = COALESCE(country_id, (SELECT id FROM countries WHERE iso_code = 'NG' LIMIT 1)),
  category_id = COALESCE(category_id, (SELECT id FROM event_categories WHERE slug = 'technology-ai' LIMIT 1)),
  event_format = CASE WHEN is_virtual THEN 'virtual' ELSE 'in_person' END
WHERE country_id IS NULL OR category_id IS NULL;

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_events_category_id ON events(category_id);
CREATE INDEX IF NOT EXISTS idx_events_country_id ON events(country_id);
CREATE INDEX IF NOT EXISTS idx_events_visibility ON events(visibility);
CREATE INDEX IF NOT EXISTS idx_events_status_v2 ON events(status);


-- ────────────────────────────────────────────────────────────
-- 3. STORED PROCEDURES & RPC FUNCTIONS
-- ────────────────────────────────────────────────────────────

-- Public Categories Query
CREATE OR REPLACE FUNCTION get_active_categories()
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT,
  icon TEXT,
  description TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id, name, slug, icon, description
  FROM event_categories
  WHERE is_active = TRUE
  ORDER BY name ASC;
$$;

-- Validated Event Status Transition RPC
CREATE OR REPLACE FUNCTION transition_event_status(
  p_event_id UUID,
  p_target_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event RECORD;
  v_org_id UUID;
  v_user_id UUID;
  v_user_role TEXT;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User authentication required.';
  END IF;

  SELECT * INTO v_event FROM events WHERE id = p_event_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found.';
  END IF;

  v_org_id := v_event.organization_id;

  -- Verify user is an owner, admin, or event manager in the event's organization
  SELECT role INTO v_user_role
  FROM organization_members
  WHERE organization_id = v_org_id
    AND user_id = v_user_id
    AND is_active = TRUE;

  IF v_user_role IS NULL OR v_user_role NOT IN ('owner', 'admin', 'event_manager') THEN
    IF NOT is_platform_admin(v_user_id) THEN
      RAISE EXCEPTION 'Forbidden: Insufficient privileges to change event status.';
    END IF;
  END IF;

  -- Disallow arbitrary transitions from terminal archived state
  IF v_event.status = 'archived' AND p_target_status != 'archived' THEN
    RAISE EXCEPTION 'Archived events cannot be transitioned back without administrative unarchiving.';
  END IF;

  -- Update event status
  UPDATE events
  SET status = p_target_status,
      is_registration_open = CASE
        WHEN p_target_status IN ('published', 'ongoing') THEN TRUE
        ELSE FALSE
      END,
      updated_at = NOW()
  WHERE id = p_event_id;

  -- Write audit log
  INSERT INTO audit_logs (
    organization_id, user_id, action, resource_type, resource_id,
    before_data, after_data
  ) VALUES (
    v_org_id,
    v_user_id,
    'event.status_changed',
    'event',
    p_event_id,
    json_build_object('status', v_event.status),
    json_build_object('status', p_target_status, 'reason', p_reason)
  );

  RETURN json_build_object(
    'success', TRUE,
    'event_id', p_event_id,
    'previous_status', v_event.status,
    'new_status', p_target_status
  );
END;
$$;


-- ────────────────────────────────────────────────────────────
-- 4. ROW LEVEL SECURITY (RLS) POLICIES
-- ────────────────────────────────────────────────────────────

ALTER TABLE event_categories ENABLE ROW LEVEL SECURITY;

-- Categories: public can view active categories
CREATE POLICY "Public can view active event categories"
  ON event_categories FOR SELECT
  TO authenticated, anon
  USING (is_active = TRUE OR is_platform_admin());

-- Categories: admins can modify
CREATE POLICY "Platform admins can manage event categories"
  ON event_categories FOR ALL
  USING (is_platform_admin());
