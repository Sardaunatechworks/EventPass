-- ============================================================
-- EventPass V2: Migration 018
-- Payment Engine: Provider Abstraction, Transactions Ledger,
-- Idempotent Webhook Events, Organizer Balances & Payouts
-- ============================================================

-- 1. TABLE: payment_providers
CREATE TABLE IF NOT EXISTS payment_providers (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                 TEXT NOT NULL UNIQUE,
  name                 TEXT NOT NULL,
  description          TEXT,
  supported_countries  TEXT[] NOT NULL DEFAULT ARRAY['NG'],
  supported_currencies TEXT[] NOT NULL DEFAULT ARRAY['NGN'],
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  is_default           BOOLEAN NOT NULL DEFAULT FALSE,
  test_mode            BOOLEAN NOT NULL DEFAULT TRUE,
  config_schema        JSONB DEFAULT '{}'::jsonb,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed Initial Launch Providers
INSERT INTO payment_providers (
  slug, name, description, supported_countries, supported_currencies, is_active, is_default, test_mode
) VALUES
  (
    'paystack',
    'Paystack',
    'Cards, Bank Transfers, USSD, and Mobile Money for Nigeria, Ghana, Kenya, and South Africa',
    ARRAY['NG', 'GH', 'KE', 'ZA'],
    ARRAY['NGN', 'GHS', 'KES', 'ZAR', 'USD'],
    TRUE,
    TRUE,
    TRUE
  ),
  (
    'flutterwave',
    'Flutterwave',
    'Pan-African cards, mobile money, and local payment methods across 15+ African currencies',
    ARRAY['NG', 'GH', 'KE', 'ZA', 'RW', 'EG'],
    ARRAY['NGN', 'GHS', 'KES', 'ZAR', 'RWF', 'EGP', 'USD'],
    TRUE,
    FALSE,
    TRUE
  ),
  (
    'mock',
    'Sandbox / Mock Gateway',
    'Simulated payment gateway for automated testing and sandbox environments',
    ARRAY['*'],
    ARRAY['*'],
    TRUE,
    FALSE,
    TRUE
  )
ON CONFLICT (slug) DO UPDATE
  SET supported_countries = EXCLUDED.supported_countries,
      supported_currencies = EXCLUDED.supported_currencies,
      updated_at = NOW();

-- 2. TABLE: payment_transactions
CREATE TABLE IF NOT EXISTS payment_transactions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_reference TEXT NOT NULL UNIQUE,
  order_id              UUID NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  provider_slug         TEXT NOT NULL REFERENCES payment_providers(slug) ON DELETE RESTRICT,
  amount_minor          BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency              CHAR(3) NOT NULL DEFAULT 'NGN',
  status                TEXT NOT NULL DEFAULT 'initiated'
                        CHECK (status IN ('initiated', 'pending', 'successful', 'failed', 'refunded', 'cancelled')),
  customer_email        TEXT NOT NULL,
  customer_name         TEXT,
  gateway_reference     TEXT,
  idempotency_key       TEXT UNIQUE,
  metadata              JSONB DEFAULT '{}'::jsonb,
  error_message         TEXT,
  paid_at               TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pay_txn_order_id ON payment_transactions(order_id);
CREATE INDEX IF NOT EXISTS idx_pay_txn_org_id ON payment_transactions(organization_id);
CREATE INDEX IF NOT EXISTS idx_pay_txn_ref ON payment_transactions(transaction_reference);
CREATE INDEX IF NOT EXISTS idx_pay_txn_gateway_ref ON payment_transactions(gateway_reference);
CREATE INDEX IF NOT EXISTS idx_pay_txn_status ON payment_transactions(status);

-- 3. TABLE: payment_webhook_events
CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_slug   TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  event_id        TEXT,
  idempotency_key TEXT UNIQUE NOT NULL,
  payload         JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'received'
                  CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  error_log       TEXT,
  processed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pay_wh_idemp ON payment_webhook_events(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_pay_wh_status ON payment_webhook_events(status);

-- 4. TABLE: organizer_balances
CREATE TABLE IF NOT EXISTS organizer_balances (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id          UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  currency                 CHAR(3) NOT NULL DEFAULT 'NGN',
  available_balance_minor  BIGINT NOT NULL DEFAULT 0 CHECK (available_balance_minor >= 0),
  pending_balance_minor    BIGINT NOT NULL DEFAULT 0 CHECK (pending_balance_minor >= 0),
  total_revenue_minor      BIGINT NOT NULL DEFAULT 0 CHECK (total_revenue_minor >= 0),
  total_payouts_minor      BIGINT NOT NULL DEFAULT 0 CHECK (total_payouts_minor >= 0),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, currency)
);

CREATE INDEX IF NOT EXISTS idx_org_balances_org_id ON organizer_balances(organization_id);

-- 5. TABLE: payout_accounts
CREATE TABLE IF NOT EXISTS payout_accounts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  country_code    CHAR(2) NOT NULL DEFAULT 'NG',
  currency        CHAR(3) NOT NULL DEFAULT 'NGN',
  bank_name       TEXT NOT NULL,
  bank_code       TEXT NOT NULL,
  account_number  TEXT NOT NULL,
  account_name    TEXT NOT NULL,
  is_verified     BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payout_acc_org ON payout_accounts(organization_id);

-- 6. TABLE: refund_requests
CREATE TABLE IF NOT EXISTS refund_requests (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id       UUID NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  transaction_id UUID REFERENCES payment_transactions(id) ON DELETE SET NULL,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_by   UUID REFERENCES auth.users(id),
  amount_minor   BIGINT NOT NULL CHECK (amount_minor > 0),
  currency       CHAR(3) NOT NULL DEFAULT 'NGN',
  reason         TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'processed', 'rejected')),
  processed_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refund_req_org ON refund_requests(organization_id);
CREATE INDEX IF NOT EXISTS idx_refund_req_order ON refund_requests(order_id);

-- 7. RPC: record_successful_payment (Idempotent payment confirmation & balance crediting)
CREATE OR REPLACE FUNCTION record_successful_payment(
  p_transaction_ref TEXT,
  p_gateway_ref     TEXT DEFAULT NULL,
  p_metadata        JSONB DEFAULT '{}'::jsonb
)
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_txn    payment_transactions%ROWTYPE;
  v_order  orders%ROWTYPE;
BEGIN
  -- Lock transaction row
  SELECT * INTO v_txn
  FROM payment_transactions
  WHERE transaction_reference = p_transaction_ref
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object(
      'success', FALSE,
      'error', 'TRANSACTION_NOT_FOUND',
      'message', 'Payment transaction not found for reference ' || p_transaction_ref
    );
  END IF;

  -- Idempotency check: if already successful, return early without double crediting
  IF v_txn.status = 'successful' THEN
    RETURN json_build_object(
      'success', TRUE,
      'already_processed', TRUE,
      'message', 'Transaction was already recorded as successful',
      'order_id', v_txn.order_id,
      'amount_minor', v_txn.amount_minor
    );
  END IF;

  -- Lock order row
  SELECT * INTO v_order
  FROM orders
  WHERE id = v_txn.order_id
  FOR UPDATE;

  -- Update Transaction
  UPDATE payment_transactions
  SET status = 'successful',
      gateway_reference = COALESCE(p_gateway_ref, gateway_reference),
      metadata = metadata || p_metadata,
      paid_at = NOW(),
      updated_at = NOW()
  WHERE id = v_txn.id;

  -- Update Order to completed
  UPDATE orders
  SET status = 'completed',
      payment_provider = v_txn.provider_slug,
      payment_reference = COALESCE(p_gateway_ref, p_transaction_ref),
      updated_at = NOW()
  WHERE id = v_order.id;

  -- Confirm any pending registrations attached to this order
  UPDATE registrations
  SET status = 'confirmed',
      updated_at = NOW()
  WHERE order_id = v_order.id
    AND status = 'pending';

  -- Credit Organizer Balance
  INSERT INTO organizer_balances (
    organization_id,
    currency,
    available_balance_minor,
    total_revenue_minor
  ) VALUES (
    v_order.organization_id,
    v_txn.currency,
    v_txn.amount_minor,
    v_txn.amount_minor
  )
  ON CONFLICT (organization_id, currency) DO UPDATE
    SET available_balance_minor = organizer_balances.available_balance_minor + EXCLUDED.available_balance_minor,
        total_revenue_minor = organizer_balances.total_revenue_minor + EXCLUDED.total_revenue_minor,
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

-- 8. RPC: get_organizer_financial_summary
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
  -- Balances per currency
  SELECT COALESCE(jsonb_agg(to_jsonb(b)), '[]'::jsonb) INTO v_balances
  FROM organizer_balances b
  WHERE b.organization_id = p_organization_id;

  -- Recent 10 transactions
  SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_recent_txns
  FROM (
    SELECT
      id, transaction_reference, order_id, provider_slug,
      amount_minor, currency, status, customer_email, paid_at, created_at
    FROM payment_transactions
    WHERE organization_id = p_organization_id
    ORDER BY created_at DESC
    LIMIT 10
  ) t;

  -- Payout accounts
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

-- 9. Row Level Security (RLS)
ALTER TABLE payment_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizer_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_requests ENABLE ROW LEVEL SECURITY;

-- payment_providers policies: Public can read active providers
CREATE POLICY "Public can view active payment providers"
  ON payment_providers FOR SELECT
  USING (is_active = TRUE);

-- payment_transactions policies: Org members can view their org's transactions
CREATE POLICY "Organization members can view transactions"
  ON payment_transactions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM organization_members om
      WHERE om.organization_id = payment_transactions.organization_id
        AND om.user_id = auth.uid()
    )
  );

-- organizer_balances policies: Org members can view balances
CREATE POLICY "Organization members can view balances"
  ON organizer_balances FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM organization_members om
      WHERE om.organization_id = organizer_balances.organization_id
        AND om.user_id = auth.uid()
    )
  );

-- payout_accounts policies: Org admins can manage payout accounts
CREATE POLICY "Organization members can view payout accounts"
  ON payout_accounts FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM organization_members om
      WHERE om.organization_id = payout_accounts.organization_id
        AND om.user_id = auth.uid()
    )
  );

CREATE POLICY "Organization admins can insert/update payout accounts"
  ON payout_accounts FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM organization_members om
      WHERE om.organization_id = payout_accounts.organization_id
        AND om.user_id = auth.uid()
        AND om.role IN ('owner', 'admin')
    )
  );

-- refund_requests policies
CREATE POLICY "Organization members can view refund requests"
  ON refund_requests FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM organization_members om
      WHERE om.organization_id = refund_requests.organization_id
        AND om.user_id = auth.uid()
    )
  );
