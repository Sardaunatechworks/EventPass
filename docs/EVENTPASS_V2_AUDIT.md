# EventPass V2 — Phase 0 Repository & Architecture Audit

**Date:** November 2026  
**Auditor:** Senior Software Architect (Antigravity)  
**Status:** Complete  
**Scope:** Current codebase inspection, Supabase backend schema (migrations 001–014), edge functions, authentication/RLS, and V1-to-V2 delta analysis.

---

## 1. Executive Summary & Reality Check

The V2 Blueprint and Master Implementation Prompt discuss an existing platform built on Next.js and Tailwind CSS. However, **a thorough audit of the actual repository reveals a different, highly functional architecture**:
- **Application Core:** A Vanilla JavaScript ES-module Single Page Application (SPA) powered by a custom client-side router (`src/utils/router.js`), modular CSS (`src/assets/css/app.css` design system with CSS custom properties), and component-based view modules.
- **Serving / Bundling:** Served statically via `serve` / Vercel with zero Node-side compile step (direct browser-native ES module loading and CDN dependencies like Supabase JS v2, QRCode, html5-qrcode, Chart.js).
- **Public & Standalone Pages:** 
  - `index.html`: Marketing and public landing page.
  - `register.html`: Public attendee registration, dynamic custom form fields, and QR ticket presentation.
  - `verify.html`: Public certificate authenticity verification.
  - `reset-password.html`: Password recovery flow.
  - `app.html`: Authenticated SPA entrypoint (Admin, Organizer, Staff).
- **Backend Foundation:** Supabase PostgreSQL with 14 applied migrations (`001_initial_schema.sql` through `014_platform_admin_panel.sql`), Row Level Security (RLS) policies, database triggers, stored procedures (RPCs), and Deno TypeScript Edge Functions (`create-staff`, `generate-certificate`, `send-email`, `verify-ticket`).

**Strategic Architecture Recommendation:**  
Do **NOT** wipe or blindly discard the existing Vanilla JS SPA. It is lightweight, fast, has zero hydration overhead, and already has complete domain modules for Organizations, Programs, Events, Registrations, Attendance, Certificates, Reports, and a Platform Super Admin panel. We can modernize and evolve this structure into V2 or incrementally introduce Next.js if explicitly requested by product leadership, while preserving all existing working business logic and DB records.

---

## 2. Current Architecture & Codebase Map

### 2.1 File & Directory Layout
```text
EventPass/
├── .env.example
├── app.html                             # Authenticated SPA host
├── index.html                           # Landing / marketing portal
├── register.html                        # Public event registration & ticket issuance
├── reset-password.html                  # Password reset handler
├── verify.html                          # Certificate verification portal
├── package.json                         # Scripts: dev (serve), deploy:functions, db:push
├── vercel.json                          # Rewrites & strict CSP headers
├── src/
│   ├── app.js                           # App bootstrapper, auth guard, router configuration
│   ├── config.js                        # Runtime configuration (meta-tag driven)
│   ├── assets/css/                      # Modular CSS design system (tokens, components)
│   ├── components/                      # UI components (modal, sidebar, table, toast, topbar)
│   ├── modules/                         # Feature views
│   │   ├── admin/                       # Platform super admin dashboard (KPIs, orgs, audit logs)
│   │   ├── attendance/                  # QR check-in & manual check-in
│   │   ├── auth/                        # Login, signup, org setup
│   │   ├── certificates/                # Certificate generation & issuance
│   │   ├── dashboard/                   # Organizer KPI overview
│   │   ├── events/                      # Event listing, creation form, details
│   │   ├── organization/                # Org settings & staff management
│   │   ├── participants/                # Participant registry
│   │   ├── programs/                    # Program cohort management
│   │   ├── registrations/               # Attendee registration management
│   │   └── reports/                     # Data export & attendance reports
│   ├── services/                        # Data access layer (Supabase clients & RPCs)
│   └── utils/                           # Formatters, icons, org-resolver, router, permissions
└── supabase/
    ├── functions/                       # Deno Edge Functions (create-staff, generate-certificate, etc.)
    └── migrations/                      # Migrations 001 to 014
```

### 2.2 Routes and User Journeys

| Route / Entry Point | Access Level | Description |
| :--- | :--- | :--- |
| `index.html` | Public | Brand landing page, value proposition, CTA to app. |
| `register.html?event=<slug/id>` | Public | Attendee self-registration, custom field form, QR ticket generation. |
| `verify.html?code=<code>` | Public | Verification of issued certificates via verification code or QR. |
| `app.html#/login` | Public | Auth login with email & password. |
| `app.html#/signup` | Public | Organizer registration and organization onboarding. |
| `app.html#/` | Authenticated | Organizer dashboard (stats, upcoming events, recent registrations). |
| `app.html#/events` | Authenticated | Event management, status lifecycle, filtering. |
| `app.html#/events/new` | Authenticated (`events:create`) | Event creation wizard. |
| `app.html#/events/:id/attendance` | Authenticated (`attendance:record`)| QR camera scanner & manual check-in interface. |
| `app.html#/events/:id/certificates` | Authenticated (`certificates:issue`) | Certificate issuing engine. |
| `app.html#/admin` | Platform Admin (`admin@myeventpass.com.ng`) | Platform Super Admin (KPIs, active orgs toggle, audit logs). |

---

## 3. Database Schema & Migration Review

### 3.1 Existing Tables (Migrations 001–014)
1. **`organizations`**: Multi-tenant roots (`id`, `name`, `slug`, `country` default 'NG', `timezone` default 'Africa/Lagos', `is_active`, `subscription_tier`).
2. **`organization_members`**: RBAC mapping `auth.users` to organizations (`role`: `owner`, `admin`, `event_manager`, `staff`, `volunteer`).
3. **`programs`**: Grouping container for events (`fellowship`, `bootcamp`, `training`, `cohort`, `conference`, `workshop`).
4. **`events`**: Core event entity (`event_type`, `status`: `draft`, `published`, `ended`, `archived`, `capacity`, `is_free`, `price`, `currency` default 'NGN', `timezone`).
5. **`event_staff`**: Event-specific staff roles (`manager`, `staff`, `volunteer`, `checker`).
6. **`registration_fields`**: Custom questions/inputs per event.
7. **`participants`**: Global deduplicated attendee directory by unique email.
8. **`registrations`**: Participant-event linking with unique `ticket_number` and signed `qr_payload`.
9. **`registration_answers`**: Form responses linked to custom fields.
10. **`attendance`**: Unique attendance check-in records per registration with check-in timestamp and method.
11. **`certificates`**: Issued completion certificates with unique `certificate_number` and `verification_code`.
12. **`audit_logs`**: Immutable security log for admin/org actions.
13. **`system_settings`**: Key-value settings per organization or global.
14. **`subscriptions` & `billing_events`**: Paystack subscription tiers and webhook logs.

### 3.2 Database RPCs & Triggers
- `checkin_by_ticket`: Atomic ticket verification and check-in transaction.
- `get_platform_admin_stats`: Super admin aggregated metrics.
- `list_platform_organizations`: Multi-tenant organization list with member/event counts.
- `toggle_organization_active`: Administrative kill switch for delinquent tenants.
- `accept_invitation_rpc`: Secure member onboarding.
- `write_audit_log`: Standardized audit logging.

---

## 4. Strengths & Reusable Assets

1. **High Quality Data Model:** The existing relational schema in `001_initial_schema.sql` is remarkably clean. Organizations, events, participants, custom form fields, and audit logs are already normalized and enforced with foreign keys.
2. **Atomic Attendance Verification:** Ticket check-in is already handled atomically in the database via PostgreSQL function and Edge Function (`verify-ticket`), preventing duplicate check-in race conditions.
3. **Role-Based Access Control:** Dual-layer RBAC exists both in the database via RLS (`002_rls_policies.sql`) and in the frontend (`src/utils/permissions.js`).
4. **Edge Function Microservices:** Transactional email via Resend (`send-email`), PDF/SVG certificate generation (`generate-certificate`), automated staff creation (`create-staff`), and QR validation (`verify-ticket`) are already operational.
5. **Modular Design System:** The existing CSS design system (`src/assets/css/app.css`) is clean, custom-property driven, accessible, and fast.

---

## 5. Architectural Gaps & Technical Debt (V1 vs V2 Target)

| Domain | Current V1 Implementation | V2 Target Requirement | Delta / Gap |
| :--- | :--- | :--- | :--- |
| **Pan-African Architecture** | Hardcoded Nigeria defaults: `'NG'`, `'NGN'`, `+234`, `'Africa/Lagos'`. Hardcoded platform admin email `admin@myeventpass.com.ng`. | Multi-country data model with dynamic ISO country records, localized phone validation, and per-country currencies. | Need `countries`, `currencies`, and `country_settings` tables; remove hardcoded Nigerian defaults. |
| **Admin Feature Management** | Hardcoded boolean features or static routes. | Centralized Admin Feature Flags with multi-tier enforcement (UI, Service, DB/RLS), country overrides, and audit history. | Need `platform_features`, `feature_country_settings`, and `feature_audit_logs` tables + Admin Control UI. |
| **Ticketing & Orders** | Single-tier event pricing (`events.price`, `events.is_free`). Registrations act directly as tickets. | Separation of **Ticket Types** (tiers, early bird, VIP), **Orders** (cart/checkout aggregate), and **Issued Tickets**. | Need `ticket_types`, `orders`, and `order_items` tables; decouple `registrations` from single-ticket assumption. |
| **Payment Gateway** | Paystack-centric subscription stubs; tickets are mostly modeled as free registrations. | Provider-agnostic payment abstraction (Paystack, Flutterwave, M-Pesa, Stripe) with server-authoritative webhooks and idempotency. | Implement Payment Provider interface; build webhook handlers with signature verification and idempotency keys. |
| **Offline Check-in** | Requires active internet connection to call Edge Function / RPC. | Local storage caching of encrypted check-in list, offline scan queue, and conflict-resolving sync batches. | Implement IndexedDB/LocalStorage scan queue and batch sync endpoint. |
| **Discovery & Marketplace** | Static landing page with no searchable public event directory. | Admin-controlled public event marketplace with country, city, category, and date filtering. | Build dynamic discovery module gated behind `marketplace` feature switch. |
| **Admin Super Role** | Checked against a single hardcoded email string: `'admin@myeventpass.com.ng'`. | Dedicated `platform_admins` role table with granular administrative privileges. | Migrate from hardcoded email check in SQL/JS to dedicated `platform_admins` table and secure JWT custom claims. |

---

## 6. Security & Risk Assessment

1. **Hardcoded Admin Email:** Migrations `014` and `src/config.js` rely on `admin@myeventpass.com.ng`. If an admin email changes or multiple super-admins are required, the system fails.
   - *Mitigation:* Create a `platform_admins` table and security definer function `is_platform_admin(auth.uid())`.
2. **Client-Side Supabase Anon Key & Meta Injection:** Config is read from `<meta name="supabase-anon-key">`. While anon keys are public by design in Supabase, client code must never bypass RLS.
   - *Mitigation:* Audit all RLS policies to ensure no table allows unauthenticated or cross-tenant mutation without strict conditions.
3. **Financial Consistency:** V1 stores prices as `DECIMAL(12, 2)`. V2 requires integer minor units (`amount_minor BIGINT`) to avoid floating-point rounding errors across different currencies.
   - *Mitigation:* Model all new financial tables (`orders`, `payment_transactions`) with `amount_minor` and `currency_code`.
4. **Deno Edge Functions TypeScript Configuration:** In `supabase/functions/create-staff/index.ts`, IDE lint errors appear due to missing Deno type definitions.
   - *Mitigation:* Configure workspace Deno settings (`.vscode/settings.json` and `deno.json`).

---

## 7. Migration Strategy (V1 to V2)

1. **Non-Destructive Staged Additions:** Do not rename or drop existing tables (`events`, `registrations`, `organizations`). All V2 enhancements will be additive migrations.
2. **Backward-Compatibility Views:** Where table shapes evolve (e.g. adding `ticket_types` alongside `events`), provide default single-tier ticket types for existing V1 events.
3. **Controlled Feature Gate Rollout:** Build Phase 1 (Platform Foundation, Admin Feature Flags, Country Catalog) first, enabling the platform owner to turn on V2 modules only when ready.
