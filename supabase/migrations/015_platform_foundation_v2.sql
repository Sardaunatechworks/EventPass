-- ============================================================
-- EventPass V2: 015_platform_foundation_v2.sql
-- Platform Foundation, Admin Feature Flags, Country Catalog & Governance
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- 1. TABLE: platform_admins
-- Dedicated, auditable super admin records decoupled from email strings
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS platform_admins (
  id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'super_admin'
              CHECK (role IN ('super_admin', 'support_admin', 'finance_admin')),
  notes       TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Trigger for updated_at
CREATE OR REPLACE TRIGGER set_platform_admins_updated_at
  BEFORE UPDATE ON platform_admins
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- Helper function: is_platform_admin()
CREATE OR REPLACE FUNCTION is_platform_admin(p_user_id UUID DEFAULT auth.uid())
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform_admins
    WHERE id = p_user_id
      AND is_active = TRUE
  );
$$;

-- Seed existing platform admin from auth.users if exists
DO $$
DECLARE
  v_admin_user_id UUID;
BEGIN
  SELECT id INTO v_admin_user_id FROM auth.users WHERE email = 'admin@myeventpass.com.ng' LIMIT 1;
  IF v_admin_user_id IS NOT NULL THEN
    INSERT INTO platform_admins (id, role, notes, is_active)
    VALUES (v_admin_user_id, 'super_admin', 'Primary platform owner seeded during V2 setup', TRUE)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;


-- ────────────────────────────────────────────────────────────
-- 2. TABLE: countries
-- Pan-African country catalog and operational switches
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS countries (
  id                            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  iso_code                      CHAR(2) NOT NULL UNIQUE,       -- ISO 3166-1 alpha-2 (e.g. 'NG')
  iso_code_3                    CHAR(3) NOT NULL UNIQUE,       -- ISO 3166-1 alpha-3 (e.g. 'NGA')
  name                          TEXT NOT NULL,
  phone_code                    TEXT NOT NULL,                 -- e.g. '+234'
  currency_code                 CHAR(3) NOT NULL,              -- ISO 4217 (e.g. 'NGN')
  currency_symbol               TEXT NOT NULL,                 -- e.g. '₦'
  timezone                      TEXT NOT NULL,                 -- Primary IANA timezone
  default_language              TEXT NOT NULL DEFAULT 'en',
  flag_emoji                    TEXT,
  status                        TEXT NOT NULL DEFAULT 'disabled'
                                CHECK (status IN ('disabled', 'internal_testing', 'beta', 'active', 'maintenance')),
  organizer_registration_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  event_creation_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  payments_enabled              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER set_countries_updated_at
  BEFORE UPDATE ON countries
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- Seed core initial markets
INSERT INTO countries (
  iso_code, iso_code_3, name, phone_code, currency_code, currency_symbol,
  timezone, default_language, flag_emoji, status,
  organizer_registration_enabled, event_creation_enabled, payments_enabled
) VALUES
  ('NG', 'NGA', 'Nigeria', '+234', 'NGN', '₦', 'Africa/Lagos', 'en', '🇳🇬', 'active', TRUE, TRUE, TRUE),
  ('GH', 'GHA', 'Ghana', '+233', 'GHS', 'GH₵', 'Africa/Accra', 'en', '🇬🇭', 'beta', TRUE, TRUE, TRUE),
  ('KE', 'KEN', 'Kenya', '+254', 'KES', 'KSh', 'Africa/Nairobi', 'en', '🇰🇪', 'beta', TRUE, TRUE, TRUE),
  ('ZA', 'ZAF', 'South Africa', '+27', 'ZAR', 'R', 'Africa/Johannesburg', 'en', '🇿🇦', 'beta', TRUE, TRUE, TRUE),
  ('RW', 'RWA', 'Rwanda', '+250', 'RWF', 'FRw', 'Africa/Kigali', 'en', '🇷🇼', 'internal_testing', FALSE, FALSE, FALSE),
  ('EG', 'EGY', 'Egypt', '+20', 'EGP', 'E£', 'Africa/Cairo', 'ar', '🇪🇬', 'internal_testing', FALSE, FALSE, FALSE)
ON CONFLICT (iso_code) DO NOTHING;


-- ────────────────────────────────────────────────────────────
-- 3. TABLE: platform_features
-- Centralized feature switchboard controlled strictly by platform admins
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS platform_features (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  feature_key TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  category    TEXT NOT NULL CHECK (category IN ('core', 'operations', 'growth', 'finance', 'discovery')),
  enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  is_core     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES auth.users(id)
);

CREATE OR REPLACE TRIGGER set_platform_features_updated_at
  BEFORE UPDATE ON platform_features
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- ────────────────────────────────────────────────────────────
-- 4. TABLE: feature_country_settings
-- Per-country feature overrides (Global OFF overrides country ON)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS feature_country_settings (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  feature_id  UUID NOT NULL REFERENCES platform_features(id) ON DELETE CASCADE,
  country_id  UUID NOT NULL REFERENCES countries(id) ON DELETE CASCADE,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  UUID REFERENCES auth.users(id),
  UNIQUE (feature_id, country_id)
);

CREATE OR REPLACE TRIGGER set_feature_country_settings_updated_at
  BEFORE UPDATE ON feature_country_settings
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- ────────────────────────────────────────────────────────────
-- 5. TABLE: feature_audit_logs
-- Immutable history of administrative feature modifications
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS feature_audit_logs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  feature_id     UUID REFERENCES platform_features(id) ON DELETE SET NULL,
  feature_key    TEXT NOT NULL,
  actor_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action         TEXT NOT NULL, -- e.g. 'feature.toggled_global', 'feature.toggled_country'
  previous_value JSONB,
  new_value      JSONB,
  metadata       JSONB DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed baseline feature catalog per EventPass V2 Blueprint
INSERT INTO platform_features (feature_key, name, description, category, enabled, is_core)
VALUES
  ('core_auth', 'Identity & Organizations', 'Core account management and organizational RBAC', 'core', TRUE, TRUE),
  ('marketplace', 'Event Marketplace & Discovery', 'Public searchable event marketplace and browsing catalog', 'discovery', FALSE, FALSE),
  ('promo_codes', 'Promo & Discount Codes', 'Server-validated attendee promotional discount codes', 'growth', TRUE, FALSE),
  ('affiliate_program', 'Affiliate & Promoter System', 'Custom tracking links and promoter commission reporting', 'growth', FALSE, FALSE),
  ('reserved_seating', 'Reserved Seating', 'Interactive venue seating maps and section reservations', 'operations', FALSE, FALSE),
  ('event_reviews', 'Event Reviews & Ratings', 'Post-event attendee reviews and verified ratings', 'growth', TRUE, FALSE),
  ('sms_notifications', 'SMS Notifications', 'Automated SMS ticket delivery and reminder broadcasts', 'operations', FALSE, FALSE),
  ('whatsapp_notifications', 'WhatsApp Integration', 'WhatsApp event alerts and QR ticket dispatch', 'operations', FALSE, FALSE),
  ('certificates', 'Completion Certificates', 'Automated and manual digital completion certificates', 'operations', TRUE, FALSE),
  ('offline_checkin', 'Offline Check-in Mode', 'Local device caching and batch sync for event scanners', 'operations', TRUE, FALSE),
  ('multi_currency', 'Pan-African Multi-Currency', 'Native pricing and settlement in non-NGN African currencies', 'finance', TRUE, FALSE)
ON CONFLICT (feature_key) DO NOTHING;


-- ────────────────────────────────────────────────────────────
-- 6. RPC FUNCTIONS & ADMIN STORED PROCEDURES
-- ────────────────────────────────────────────────────────────

-- A. Public Feature Query (returns key-value map for client app)
CREATE OR REPLACE FUNCTION get_active_features(p_country_iso TEXT DEFAULT NULL)
RETURNS JSON
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_country_id UUID;
  v_features JSON;
BEGIN
  IF p_country_iso IS NOT NULL THEN
    SELECT id INTO v_country_id FROM countries WHERE iso_code = UPPER(TRIM(p_country_iso)) LIMIT 1;
  END IF;

  SELECT json_object_agg(
    f.feature_key,
    CASE
      -- Core features are always enabled
      WHEN f.is_core THEN TRUE
      -- Global OFF overrides any country ON
      WHEN NOT f.enabled THEN FALSE
      -- If country provided and country override exists, check country setting
      WHEN v_country_id IS NOT NULL AND cs.id IS NOT NULL THEN cs.enabled
      -- Default to global feature status
      ELSE f.enabled
    END
  )
  INTO v_features
  FROM platform_features f
  LEFT JOIN feature_country_settings cs
    ON cs.feature_id = f.id AND cs.country_id = v_country_id;

  RETURN COALESCE(v_features, '{}'::JSON);
END;
$$;

-- B. Admin Full Features List with Audit & Country Override Counts
CREATE OR REPLACE FUNCTION get_platform_features_admin()
RETURNS TABLE (
  id UUID,
  feature_key TEXT,
  name TEXT,
  description TEXT,
  category TEXT,
  enabled BOOLEAN,
  is_core BOOLEAN,
  updated_at TIMESTAMPTZ,
  country_overrides_count BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Platform admin privileges required.';
  END IF;

  RETURN QUERY
  SELECT 
    f.id,
    f.feature_key,
    f.name,
    f.description,
    f.category,
    f.enabled,
    f.is_core,
    f.updated_at,
    (SELECT COUNT(*) FROM feature_country_settings cs WHERE cs.feature_id = f.id) AS country_overrides_count
  FROM platform_features f
  ORDER BY 
    CASE f.category
      WHEN 'core' THEN 1
      WHEN 'discovery' THEN 2
      WHEN 'finance' THEN 3
      WHEN 'operations' THEN 4
      WHEN 'growth' THEN 5
      ELSE 6
    END,
    f.name ASC;
END;
$$;

-- C. Admin Toggle Feature Globally
CREATE OR REPLACE FUNCTION toggle_platform_feature(
  p_feature_key TEXT,
  p_enabled BOOLEAN,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_feature RECORD;
  v_actor_id UUID;
BEGIN
  v_actor_id := auth.uid();
  IF NOT is_platform_admin(v_actor_id) THEN
    RAISE EXCEPTION 'Unauthorized: Only platform administrators can toggle features.';
  END IF;

  SELECT * INTO v_feature FROM platform_features WHERE feature_key = p_feature_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Feature not found: %', p_feature_key;
  END IF;

  IF v_feature.is_core AND NOT p_enabled THEN
    RAISE EXCEPTION 'Core security and identity capabilities cannot be disabled.';
  END IF;

  UPDATE platform_features
  SET enabled = p_enabled,
      updated_at = NOW(),
      updated_by = v_actor_id
  WHERE feature_key = p_feature_key;

  -- Insert audit log
  INSERT INTO feature_audit_logs (
    feature_id, feature_key, actor_id, action,
    previous_value, new_value, metadata
  ) VALUES (
    v_feature.id,
    p_feature_key,
    v_actor_id,
    'feature.toggled_global',
    json_build_object('enabled', v_feature.enabled),
    json_build_object('enabled', p_enabled),
    json_build_object('reason', COALESCE(p_reason, 'Admin dashboard toggle'))
  );

  RETURN json_build_object(
    'success', TRUE,
    'feature_key', p_feature_key,
    'enabled', p_enabled
  );
END;
$$;

-- D. Public Country List
CREATE OR REPLACE FUNCTION get_active_countries()
RETURNS TABLE (
  id UUID,
  iso_code CHAR(2),
  iso_code_3 CHAR(3),
  name TEXT,
  phone_code TEXT,
  currency_code CHAR(3),
  currency_symbol TEXT,
  timezone TEXT,
  flag_emoji TEXT,
  status TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT 
    id, iso_code, iso_code_3, name, phone_code,
    currency_code, currency_symbol, timezone, flag_emoji, status
  FROM countries
  WHERE status IN ('active', 'beta')
  ORDER BY name ASC;
$$;

-- E. Admin Country Management RPC
CREATE OR REPLACE FUNCTION update_country_status(
  p_iso_code TEXT,
  p_status TEXT,
  p_event_creation BOOLEAN,
  p_payments BOOLEAN,
  p_organizer_reg BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Platform admin privileges required.';
  END IF;

  UPDATE countries
  SET status = p_status,
      event_creation_enabled = p_event_creation,
      payments_enabled = p_payments,
      organizer_registration_enabled = p_organizer_reg,
      updated_at = NOW()
  WHERE iso_code = UPPER(TRIM(p_iso_code));

  RETURN FOUND;
END;
$$;


-- ────────────────────────────────────────────────────────────
-- 7. ROW LEVEL SECURITY (RLS) POLICIES
-- ────────────────────────────────────────────────────────────

ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_country_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_audit_logs ENABLE ROW LEVEL SECURITY;

-- platform_admins: only platform admins can view or modify
CREATE POLICY "Platform admins can view admin list"
  ON platform_admins FOR SELECT
  USING (is_platform_admin());

CREATE POLICY "Platform admins can modify admin list"
  ON platform_admins FOR ALL
  USING (is_platform_admin());

-- countries: anyone can view active/beta countries; admins can manage all
CREATE POLICY "Public can view active countries"
  ON countries FOR SELECT
  USING (status IN ('active', 'beta') OR is_platform_admin());

CREATE POLICY "Admins can manage countries"
  ON countries FOR ALL
  USING (is_platform_admin());

-- platform_features: anyone authenticated can read features; admins can modify
CREATE POLICY "Authenticated users can read platform features"
  ON platform_features FOR SELECT
  TO authenticated, anon
  USING (TRUE);

CREATE POLICY "Admins can manage platform features"
  ON platform_features FOR ALL
  USING (is_platform_admin());

-- feature_country_settings: anyone can read overrides; admins can modify
CREATE POLICY "Authenticated users can read country overrides"
  ON feature_country_settings FOR SELECT
  TO authenticated, anon
  USING (TRUE);

CREATE POLICY "Admins can manage country overrides"
  ON feature_country_settings FOR ALL
  USING (is_platform_admin());

-- feature_audit_logs: only platform admins can read
CREATE POLICY "Admins can view feature audit logs"
  ON feature_audit_logs FOR SELECT
  USING (is_platform_admin());
