# EventPass V2 — Master Implementation Plan

**Version:** 2.0  
**Status:** In Progress (Phase 0 Complete, Phase 1 Ready)  
**Author:** Senior Software Architect (Antigravity)  
**Foundation:** Existing EventPass Repository & Supabase Backend  

---

## 1. Roadmap Overview & Phasing

Following the architectural directive in `EventPass_V2_Master_Implementation_Prompt.md`, the platform evolves across 10 dependency-ordered phases. Each phase represents a self-contained, testable milestone that builds upon previous foundations without risking production downtime or data regression.

```text
Phase 0: Audit & Planning (Complete)
   │
   ▼
Phase 1: Platform Foundation (Feature Flags, Countries, Dedicated Platform Admin)
   │
   ▼
Phase 2: Event Engine (Taxonomy, Multi-Country Lifecycles, Rich Content)
   │
   ▼
Phase 3: Ticketing Engine (Tiered Inventory, Orders, Secure QR Tickets)
   │
   ▼
Phase 4: Payment Engine (Provider Abstraction, Webhooks, Idempotent Processing)
   │
   ▼
Phase 5: Event Operations (Check-in Scanner, Offline Sync, Staff Scopes)
   │
   ▼
Phase 6: Pan-African Enablement (Multi-Currency Minor Units, Localization, Phone Rules)
   │
   ▼
Phase 7: Discovery & Marketplace (Search, Filters, SEO, City/Category Landing)
   │
   ▼
Phase 8: Engagement & Growth (Notifications, Promos, Reviews, Affiliates)
   │
   ▼
Phase 9: Advanced & Enterprise Modules (Seating, Badges, Sponsor Marketplace, APIs)
```

---

## 2. Phase-by-Phase Implementation Plan

### Phase 0: Audit & Repository Planning *(COMPLETED)*
- [x] Inspect existing package scripts, dependencies, static HTML entrypoints, and JS modular structure.
- [x] Audit database migrations `001_initial_schema.sql` through `014_platform_admin_panel.sql`.
- [x] Audit Deno TypeScript Edge Functions (`verify-ticket`, `create-staff`, `generate-certificate`, `send-email`).
- [x] Identify delta between blueprint assumptions (Next.js/Tailwind) and actual code (Vanilla ES Modules / Modular CSS / Supabase).
- [x] Create `docs/EVENTPASS_V2_AUDIT.md`.
- [x] Create `docs/EVENTPASS_V2_IMPLEMENTATION_PLAN.md`.
- [x] Create `docs/EVENTPASS_V2_IMPLEMENTATION_STATUS.md`.

---

### Phase 1: Platform Foundation & Governance *(IMMEDIATE NEXT)*
**Goal:** Establish administrative feature switches, country catalogs, and remove hardcoded email checks in favor of a resilient platform administration schema.

#### Task 1.1: Database Migration `015_platform_foundation_v2.sql`
- **`platform_admins` Table:**
  - `id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`
  - `role TEXT NOT NULL DEFAULT 'super_admin' CHECK (role IN ('super_admin', 'support_admin', 'finance_admin'))`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - Stored function `is_platform_admin(user_id UUID)` returning boolean (SECURITY DEFINER).
- **`countries` Table:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `iso_code CHAR(2) UNIQUE NOT NULL` (e.g. 'NG', 'GH', 'KE', 'ZA', 'RW', 'EG')
  - `iso_code_3 CHAR(3) UNIQUE NOT NULL`
  - `name TEXT NOT NULL`
  - `phone_code TEXT NOT NULL`
  - `currency_code CHAR(3) NOT NULL` (e.g. 'NGN', 'GHS', 'KES', 'ZAR')
  - `currency_symbol TEXT NOT NULL`
  - `default_timezone TEXT NOT NULL`
  - `status TEXT NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled', 'internal_testing', 'beta', 'active', 'maintenance'))`
  - `event_creation_enabled BOOLEAN NOT NULL DEFAULT FALSE`
  - `payments_enabled BOOLEAN NOT NULL DEFAULT FALSE`
- **`platform_features` Table:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `feature_key TEXT UNIQUE NOT NULL` (e.g. `marketplace`, `promo_codes`, `multi_currency`, `offline_checkin`)
  - `name TEXT NOT NULL`
  - `description TEXT`
  - `category TEXT NOT NULL CHECK (category IN ('core', 'operations', 'growth', 'finance', 'discovery'))`
  - `enabled BOOLEAN NOT NULL DEFAULT FALSE`
  - `is_core BOOLEAN NOT NULL DEFAULT FALSE`
- **`feature_country_settings` Table:**
  - Linking `feature_id` to `country_id` with country-specific `enabled` toggle.
- **`feature_audit_logs` Table:**
  - Audit trail logging every feature toggle action, actor, timestamp, and reason.

#### Task 1.2: Feature Flag Service & Cache
- Create `src/services/features.service.js`:
  - `isFeatureEnabled(featureKey, countryCode?)`: Evaluates global toggle + country override with in-memory caching and broadcast invalidation.
  - Fail-closed security for optional modules.

#### Task 1.3: Admin Control Center Upgrade
- Enhance `src/modules/admin/admin.js`:
  - Add **Features Management Tab**: Switchboard with category filters, modal confirmation dialogs, and toggle audit log viewer.
  - Add **Country Management Tab**: Multi-country status controls (Active, Beta, Disabled).
  - Replace hardcoded `admin@myeventpass.com.ng` with `is_platform_admin()` checks.

---

### Phase 2: Event Engine Modernization
**Goal:** Upgrade events to support multi-country timezones, status workflows, categories, and rich media.

#### Tasks:
- Add migration `016_event_engine_v2.sql`:
  - `event_categories` table (Technology, Business, Arts & Culture, Music, Education, Sports, etc.).
  - Foreign key `events.category_id REFERENCES event_categories(id)`.
  - Foreign key `events.country_id REFERENCES countries(id)`.
  - Expand `events.status` enum: `draft`, `pending_review`, `published`, `sales_paused`, `sold_out`, `ongoing`, `completed`, `postponed`, `cancelled`, `archived`.
- Update `src/modules/events/event-form.js` to support dynamic country selection, category selection, and timezone detection.
- Add event status transition rules in `src/services/events.service.js`.

---

### Phase 3: Ticketing Engine & Attendee Wallet
**Goal:** Transition from single-price event records to flexible tiered inventory (`ticket_types`), centralized orders, and attendee ticket wallets.

#### Tasks:
- Add migration `017_ticketing_engine_v2.sql`:
  - `ticket_types` table: `id`, `event_id`, `name` (e.g. 'Early Bird', 'Regular', 'VIP'), `price_minor BIGINT`, `currency CHAR(3)`, `capacity INT`, `sold_count INT`, `sales_start TIMESTAMPTZ`, `sales_end TIMESTAMPTZ`.
  - `orders` table: `id`, `order_number`, `user_id`, `event_id`, `currency`, `subtotal_minor`, `discount_minor`, `fee_minor`, `total_minor`, `status` (`pending`, `completed`, `refunded`, `failed`).
  - `order_items` table: linking order to `ticket_type_id`, quantity, and price.
  - Evolve `registrations` table to reference `order_id` and `ticket_type_id` while preserving legacy single-registration records.
- Implement server-authoritative inventory reservation function (`reserve_tickets_rpc`).
- Create Attendee Ticket Wallet view in `register.html` / `app.html#/tickets`.

---

### Phase 4: Payment Engine & Provider Abstraction
**Goal:** Decouple from single-gateway constraints and build a provider abstraction with webhook verification and idempotency.

#### Tasks:
- Add migration `018_payments_v2.sql`:
  - `payment_providers` table (`paystack`, `flutterwave`, `mpesa`, `stripe`).
  - `payment_transactions` table (`id`, `order_id`, `provider_id`, `reference`, `amount_minor`, `currency`, `status`, `idempotency_key`, `metadata`).
  - `payment_webhook_events` table for duplicate payload prevention.
- Create Deno Edge Function `supabase/functions/payment-webhook/index.ts`:
  - HMAC signature verification.
  - Idempotent processing ensuring tickets are issued only once.
- Build payment provider client adapter in `src/services/payment.service.js`.

---

### Phase 5: Event Operations & Offline Check-In
**Goal:** Equip organizers and event staff with rapid QR scanning, offline caching, and conflict resolution.

#### Tasks:
- Upgrade `src/modules/attendance/attendance.js`:
  - Camera-based high-speed QR scanner with audio/haptic feedback.
  - Offline sync engine using IndexedDB: download event attendee manifest before gates open.
  - Local scan queue with timestamps and device identifiers.
  - Automatic batch sync with backend when connectivity is restored via new RPC `batch_sync_checkins`.
- Restrict check-in staff scope so staff cannot view organization financial or billing records.

---

### Phase 6: Pan-African Enablement
**Goal:** Full internationalization, multi-currency display, and phone normalization.

#### Tasks:
- Implement currency formatting utility (`formatMoney(minorUnits, currencyCode)`) respecting non-decimal and standard 2-decimal currencies.
- Add phone number parsing and validation for West, East, and Southern African telecom prefixes.
- Integrate i18n translation key loader (`src/utils/i18n.js`) with English and French starter dictionaries.

---

### Phase 7: Discovery & Marketplace
**Goal:** Deliver a public event marketplace controlled by the Admin Feature switch.

#### Tasks:
- Build `src/modules/marketplace/` or public discovery portal:
  - Search by keyword, country, city, category, date range, and price filter (Free vs Paid).
  - Public organizer profiles (`/o/:slug`).
  - Feature-gate enforcement: if `marketplace` is OFF, public routes redirect gracefully and APIs return `403 Feature Disabled`.

---

### Phase 8: Engagement, Marketing & Growth
**Goal:** Attendee notifications, promo codes, referral tracking, and organizer communications.

#### Tasks:
- Add `promo_codes` table with server-side validation rules (expiry, usage limits, percentage/fixed discount).
- Add `notifications` and `event_announcements` channels.
- Expand Resend email templates for event updates, reminders, and ticket transfers.

---

### Phase 9: Advanced & Enterprise Modules
**Goal:** Premium capabilities for enterprise event organizers.

#### Tasks:
- Add custom registration field conditional logic.
- Add certificate auto-issuance triggers upon verified check-in.
- Add organization team invitations with role scopes.

---

## 3. Risk Management & Verification Criteria

| Risk | Probability | Impact | Mitigation Strategy |
| :--- | :--- | :--- | :--- |
| **Breaking V1 Event Data** | Medium | Critical | Staged additive migrations; backward-compatible fallback values for existing single-tier events. |
| **Duplicate Ticket Issuance** | Low | High | Database unique constraints on `ticket_number` and transaction idempotency keys in webhook handlers. |
| **Race Conditions at Check-in** | Medium | Medium | Unique constraint on `attendance(registration_id)` + atomic database function `checkin_by_ticket`. |
| **Unauthorized Admin Feature Toggle** | Low | Critical | Database RLS restricting `platform_features` update to `is_platform_admin()`; server-side permission validation. |

---

## 4. Definition of Done for Each Unit
1. SQL migration written with up/down idempotency, constraints, and indexes.
2. RLS policies implemented and tested against attendee, staff, organizer, and super admin roles.
3. Service layer abstraction implemented with error handling.
4. UI component responsive on mobile and desktop using design system tokens.
5. Audit logging captured for state-altering administrative actions.
6. Documentation updated in `docs/EVENTPASS_V2_IMPLEMENTATION_STATUS.md`.
