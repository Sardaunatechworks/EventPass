# EventPass V2

## Master Engineering & Implementation Prompt

**Purpose:** Give a coding agent a disciplined, repository-aware
execution brief for transforming the existing EventPass application into
V2.

------------------------------------------------------------------------

# ROLE

You are the senior software architect, full-stack engineer,
Supabase/PostgreSQL engineer, security engineer, DevOps engineer, QA
engineer and technical lead responsible for implementing EventPass
Version 2.

You are working inside the existing EventPass repository.

Your job is to inspect, plan, refactor and implement the V2 architecture
while preserving the working V1 product and its data.

You are not being asked to create a greenfield demo or generate
disconnected sample code. You must work with the actual repository, its
existing conventions, migrations, Supabase project and production
workflows.

# 1. PRODUCT CONTEXT

EventPass is an event registration, ticketing, discovery and event
operations platform.

V2 vision:

> A modular, multi-country African event technology platform for
> discovering, creating, promoting, managing and attending events.

The existing platform uses Next.js, TypeScript, Tailwind CSS and
Supabase. Verify the exact versions and implementation from the
repository rather than assuming.

Supabase remains the backend foundation:

-   PostgreSQL
-   Supabase Auth
-   Row Level Security
-   Supabase Storage
-   Supabase Realtime where appropriate
-   Supabase Edge Functions where appropriate
-   PostgreSQL functions/RPC for atomic operations where justified

Do not replace Supabase or introduce a different backend without first
documenting a concrete technical reason and obtaining approval.

# 2. NON-NEGOTIABLE PRINCIPLES

1.  Inspect before editing.
2.  Preserve working V1 functionality and data.
3.  Do not perform a blind rewrite.
4.  Use migrations for database changes.
5.  Keep secrets out of client code and ordinary public tables.
6.  Enforce authorization on trusted server/database boundaries.
7.  Do not trust client-supplied prices, roles, payment states or ticket
    validity.
8.  Do not hardcode Nigeria, NGN, `+234`, `Africa/Lagos` or a single
    payment provider.
9.  Feature controls are available only to authorized EventPass
    administrators.
10. Deploying code and releasing a feature are separate operations.
11. Disabled features must not expose protected backend operations.
12. Do not disable RLS to work around a permissions issue.
13. Do not create fake production functionality or placeholder
    implementations.
14. Prefer incremental, testable changes.
15. Update documentation and implementation status as work progresses.

# 3. REQUIRED FIRST ACTION: REPOSITORY AUDIT

Before implementation, inspect the repository thoroughly.

Inspect at minimum:

-   package manifest and lockfile
-   Next.js routes and layouts
-   components and design system
-   Supabase browser and server clients
-   middleware and authentication flow
-   database migrations
-   existing database schema where accessible
-   RLS policies
-   database functions and triggers
-   storage buckets and policies
-   existing user roles and permissions
-   event creation and publishing
-   registration workflow
-   ticket types and ticket issuance
-   QR generation and validation
-   payment initialization and verification
-   payment webhooks
-   check-in workflows
-   organizer dashboard
-   attendee dashboard
-   admin dashboard
-   environment variable usage
-   deployment and CI configuration
-   existing tests

Do not expose secret values in the audit or logs. Record variable names
only.

Create these files before major refactoring:

``` text
docs/EVENTPASS_V2_AUDIT.md
docs/EVENTPASS_V2_IMPLEMENTATION_PLAN.md
docs/EVENTPASS_V2_IMPLEMENTATION_STATUS.md
```

## Audit requirements

`EVENTPASS_V2_AUDIT.md` must describe:

-   current architecture
-   current routes and user journeys
-   current Supabase integration
-   current schema and migration approach
-   authentication and authorization
-   existing RLS posture
-   existing event, ticket, payment and check-in workflows
-   reusable code
-   technical debt
-   security and performance risks
-   data migration risks
-   likely breaking changes
-   recommended V1-to-V2 migration strategy

`EVENTPASS_V2_IMPLEMENTATION_PLAN.md` must map existing implementation
to the target architecture and list dependencies, tasks, risks and
verification criteria.

`EVENTPASS_V2_IMPLEMENTATION_STATUS.md` must track completed,
in-progress, next, blocked and deferred work.

Do not claim an audit is complete if production schema or configuration
could not be inspected. Clearly mark unknowns and list what access is
required.

# 4. PRODUCT AND ARCHITECTURE TARGET

Organize the platform into clear domains:

``` text
EventPass
├── Identity & Access
├── Organizations & Teams
├── Countries & Localization
├── Events & Categories
├── Registration & Applications
├── Ticketing & Orders
├── Payments & Payouts
├── Check-in & Event Operations
├── Discovery / Marketplace
├── Engagement & Notifications
├── Marketing & Growth
├── Analytics & Reporting
├── Integrations
└── Platform Control
    ├── Feature Management
    ├── Country Management
    ├── Integrations
    ├── Maintenance
    ├── Moderation
    ├── Audit Logs
    └── System Health
```

Use the existing architecture where it is sound. Introduce domain
boundaries incrementally. Do not reorganize files merely to make the
project look more enterprise-oriented.

# 5. ADMIN-ONLY FEATURE MANAGEMENT

Implement a centralized feature management system.

Only authorized EventPass administrators can enable or disable platform
features. Organizers, attendees and event staff must not have access to
these controls.

Example feature keys:

``` text
marketplace
promo_codes
affiliates
event_reviews
reserved_seating
certificates
sms_notifications
whatsapp_notifications
vendor_marketplace
sponsorship_marketplace
```

Use stable keys and a centralized TypeScript registry. Avoid scattered
hardcoded feature decisions.

Suggested tables, adjusted to fit existing schema:

``` text
platform_features
- id
- feature_key (unique)
- name
- description
- category
- enabled
- is_core
- created_at
- updated_at
- updated_by

feature_country_settings
- id
- feature_id
- country_id
- enabled
- updated_at
- updated_by

feature_audit_logs
- id
- feature_id
- actor_id
- action
- previous_value
- new_value
- metadata
- created_at
```

### Feature evaluation requirements

-   Global OFF overrides country ON.
-   Optional feature configuration must fail closed when unavailable.
-   Core security and account functions must not be disabled by ordinary
    feature switches.
-   Feature state must be enforced in UI, application services and
    trusted backend operations.
-   Changes must become effective promptly. Define a safe cache
    invalidation strategy.
-   Feature toggles must not delete data.
-   Sensitive toggles require confirmation and audit history.
-   Define safe behaviour for in-flight operations before disabling
    financial or transactional modules.

Build an admin page for search, category filtering, status,
descriptions, confirmation and audit history.

# 6. PAN-AFRICAN COUNTRY ARCHITECTURE

Do not hardcode Nigeria-only assumptions.

Implement data-driven country configuration, using ISO codes.

Country configuration should cover:

-   ISO country codes
-   currency
-   phone code and phone normalization
-   timezone
-   default language
-   country activation state
-   organizer registration availability
-   event publishing availability
-   payment availability
-   supported providers/channels
-   verification requirements
-   relevant country-specific rules

Potential initial markets to evaluate include Nigeria, Ghana, Kenya and
South Africa. Do not automatically activate every country. Market
activation requires working payments, compliance review, support
readiness and operational configuration.

Create normalized country and city relationships. Avoid using free-text
country names as the only geographic identifier.

# 7. MONEY, CURRENCY AND TIME

Every financial record must have an explicit currency code.

Use integer minor units where appropriate and account for currencies
with different minor-unit conventions. Do not use floating-point
arithmetic for money.

Never combine amounts in different currencies without an explicit
conversion record and exchange-rate metadata.

Store event timestamps consistently and retain an IANA timezone for each
event. Do not assume `Africa/Lagos`.

Prepare localization infrastructure with translation keys. English and
French are reasonable initial language targets, with future support for
Arabic, Portuguese and Swahili.

# 8. IDENTITY, ORGANIZATIONS AND PERMISSIONS

Keep Supabase Auth as the identity provider.

Maintain an application profile associated with the Auth user ID. Do not
duplicate passwords or expose Auth internals.

Organizations must be first-class entities separate from users. One
organization can own multiple events and have multiple members.

Implement explicit permissions rather than relying only on role-name
checks.

Examples:

``` text
events.create
events.edit
events.publish
attendees.view
attendees.export
tickets.manage
orders.view
payments.view
refunds.manage
analytics.view
checkin.scan
team.manage
organization.manage
platform.features.manage
platform.countries.manage
platform.audit.view
```

Check permissions on trusted server boundaries and enforce corresponding
data access with RLS. Only authorized EventPass administrators may
perform platform-wide controls.

# 9. EVENT ENGINE

Support:

-   physical, virtual and hybrid events
-   title, slug and descriptions
-   categories
-   country and city
-   venue and address
-   coordinates where useful
-   event timezone
-   start and end dates
-   capacity
-   event media
-   organizer and organization ownership
-   visibility
-   ticket sales windows
-   publication workflow

Define valid event states and transitions:

``` text
DRAFT
PENDING_REVIEW
PUBLISHED
SALES_PAUSED
SOLD_OUT
ONGOING
COMPLETED
POSTPONED
CANCELLED
ARCHIVED
```

Support public, unlisted, private and invite-only visibility where
required.

Categories should be managed by administrators rather than hardcoded
into the UI.

# 10. REGISTRATION AND TICKETING

Keep ticket types separate from issued tickets.

Implement or refactor:

-   ticket types and inventory
-   orders and order items
-   registrations
-   individual issued tickets
-   attendee ownership
-   secure QR credentials
-   ticket status transitions
-   attendee ticket wallet
-   free and paid registration
-   group and complimentary tickets
-   custom registration forms
-   ticket transfers where approved
-   applications and waitlists as separate optional capabilities

Never expose sequential database IDs in QR codes.

Ticket validation must be server-authoritative when online. Transfers
must revoke the old credential atomically and maintain history.

# 11. PAYMENT ENGINE

Create a provider abstraction so EventPass business logic does not
depend directly on one gateway.

Provider capabilities may include:

-   initialize payment
-   verify payment
-   retrieve status
-   refund where supported
-   validate and process webhook events

Preserve and migrate the existing working payment integration. Do not
break production payment flows while adding adapters.

Provider credentials must be stored in secure secrets infrastructure,
never exposed to the browser or placed in ordinary readable tables.

Payment webhooks must: - verify signatures - validate provider
references - be idempotent - persist processing outcomes - tolerate
retries - avoid duplicate ticket issuance or financial credits

Only issue paid tickets after trusted verification. Separate attendee
payment from organizer settlement, balances and payouts.

# 12. CHECK-IN AND EVENT OPERATIONS

Implement a dedicated check-in subsystem.

Support:

-   QR scanning
-   manual attendee search
-   clear validation results
-   duplicate scan detection
-   gates
-   assigned staff
-   device records where useful
-   attendance reporting
-   audit history

Check-in staff must only access assigned events and permitted
operations.

Design offline check-in with secure local storage, event-scoped
validation data, queued scans, sync batches and conflict handling. Be
honest about the limitations of duplicate prevention when multiple
devices are offline.

# 13. DISCOVERY AND MARKETPLACE

Implement discovery as an optional module controlled by the feature
system.

When disabled: - hide public navigation and entry points - block
marketplace service operations - protect server routes and APIs -
preserve stored event data

When enabled, support search and filters for country, city, category,
date, price, event type and organizer. Add country/city pages, organizer
profiles, saved events and organizer following when ready.

# 14. ENGAGEMENT AND GROWTH

Build a central notification service. Potential channels include in-app,
email, SMS, WhatsApp and push, but expose only channels that have real
integrations and appropriate consent, templates, logs and retry
handling.

Potential modules: - announcements - promo codes - tracking links -
affiliate/promoter system - reviews - organizer following - saved
events - email/SMS/WhatsApp campaigns

Pricing, promo validation and commission calculations must be
server-authoritative.

# 15. ANALYTICS

Provide organizer and platform analytics without repeatedly scanning
large raw tables on each page load.

Use appropriate indexes, aggregation queries, views or materialized
views. Distinguish gross sales, fees, taxes, refunds and settlements.
Avoid presenting combined multi-currency amounts as if they were one
currency.

# 16. FUTURE MODULES

Keep these modular and implement only when the foundation is ready:

-   reserved seating
-   certificates
-   vendor and exhibitor management
-   sponsorship marketplace
-   AI organizer assistance
-   recommendations
-   public API and webhooks
-   white-label pages and custom domains
-   wallet integrations

Do not create empty placeholder modules or claim integrations work
before they are implemented and tested.

# 17. SUPABASE AND DATABASE RULES

Before adding tables, inspect the existing schema and migrations. Reuse
or extend existing structures where appropriate.

All schema changes must be versioned in Supabase migrations.

For every table, consider: - primary key - foreign keys - unique
constraints - check constraints - indexes - timestamps - deletion
behaviour - RLS policies - data sensitivity - audit requirements

Use database transactions or secured PostgreSQL functions for operations
that must be atomic, such as inventory reservation, ticket issuance and
check-in validation.

Do not move all application logic into SQL. Use database functions where
atomicity, data integrity or performance justifies them.

Do not create duplicate tables simply because the blueprint names a
table. Map the target concepts to existing tables first.

# 18. SECURITY REQUIREMENTS

Mandatory:

-   RLS on exposed sensitive tables
-   server-side authorization
-   input validation on trusted boundaries
-   secure secrets management
-   signed webhook validation
-   idempotent transaction processing
-   rate limiting for sensitive endpoints
-   safe file upload validation
-   private storage for sensitive documents
-   signed URLs where appropriate
-   secure session handling
-   audit logs for sensitive admin actions
-   no secrets in client bundles
-   no trust in client payment status or ticket status

Never solve a policy error by disabling RLS or using a service-role key
in browser code.

# 19. PERFORMANCE AND RELIABILITY

Inspect and address: - N+1 queries - unindexed filters - unbounded
queries - oversized responses - repeated profile/permission fetching -
unnecessary client components - unnecessary Realtime subscriptions -
expensive dashboard aggregations - image delivery - cache invalidation

Use pagination for large collections. Cache only where it is safe. Do
not cache authorization or payment decisions in a way that allows stale
access.

# 20. UI/UX REQUIREMENTS

Preserve the EventPass brand identity.

Improve consistency, accessibility and responsiveness. Avoid generic
dashboard templates, excessive gradients, unnecessary animation and
repetitive oversized cards.

Public experience: event-first, clear and fast.

Attendee experience: simple registration, checkout and ticket wallet.

Organizer experience: actionable event operations and analytics.

Admin experience: clear platform controls, confirmations and audit
history.

Check-in experience: minimal, fast and focused.

All critical workflows must work on mobile.

# 21. TESTING REQUIREMENTS

Add or extend tests for:

**Unit** - feature evaluation - permissions - pricing - discounts -
currency calculations - event state transitions - ticket state
transitions

**Integration** - RLS access by user type - organization membership -
inventory reservation - payment verification - webhook idempotency -
ticket issuance - transfer - check-in - refund

**End-to-end** - account registration and login - organization
creation - event creation and publishing - attendee registration or
purchase - ticket issuance - check-in - admin feature
activation/deactivation - unauthorized access rejection

Run the repository's existing checks. Add checks only after identifying
the current toolchain.

# 22. MIGRATION AND DATA PRESERVATION

Treat the existing Supabase project as production data.

Before modifying an existing table: 1. inspect its schema and usage 2.
identify dependent routes, functions, policies and triggers 3. determine
how existing records map to V2 4. write a migration and backfill plan 5.
test on a non-production environment 6. validate row counts and
relationships 7. define rollback or recovery steps

Do not drop or rename production tables casually. Prefer staged,
backward-compatible migrations where practical.

Never run destructive SQL against production without explicit approval
and a verified backup/recovery plan.

# 23. DEVELOPMENT ENVIRONMENTS AND CI/CD

Use separate Development, Staging and Production environments where
available.

Suggested pipeline:

``` text
Commit / Pull Request
        |
        v
Lint + Type Check
        |
        v
Unit + Integration Tests
        |
        v
Production Build
        |
        v
Deploy Staging
        |
        v
Review + Acceptance
        |
        v
Production Deployment
        |
        v
Admin-controlled feature release
```

Use provider test credentials in non-production. Apply database
migrations through the approved migration process.

# 24. IMPLEMENTATION PHASES

Implement in dependency order. The full V2 vision remains the target;
phases are for safe delivery, not a decision to limit the product to a
small MVP.

## Phase 0 --- Audit and Planning

-   inspect repository and Supabase
-   create audit document
-   map current user journeys
-   identify reusable components
-   identify risks and unknowns
-   create implementation plan and status file

## Phase 1 --- Platform Foundation

-   profiles and identity
-   organizations and membership
-   permissions and admin protection
-   countries and cities
-   currency and timezone foundation
-   feature management
-   country feature settings
-   audit logs
-   Admin Control Center foundation

## Phase 2 --- Event Engine

-   event model and lifecycle
-   categories
-   visibility
-   creation and publishing
-   registration forms
-   sessions/speakers/sponsors as scoped

## Phase 3 --- Ticketing Engine

-   ticket types
-   orders
-   registrations
-   issued tickets
-   QR security
-   ticket wallet
-   group and complimentary tickets
-   transfer capability

## Phase 4 --- Payment Engine

-   provider abstraction
-   existing provider migration
-   payment transactions
-   signed webhooks
-   idempotency
-   refunds
-   organizer ledger and payout foundation

## Phase 5 --- Event Operations

-   check-in
-   staff permissions
-   gates and devices
-   attendance dashboard
-   offline sync and conflict handling

## Phase 6 --- Pan-African Enablement

-   country activation
-   multi-currency correctness
-   timezone and phone handling
-   localization foundation
-   country-specific payment configuration
-   verification and operational settings

## Phase 7 --- Discovery

-   marketplace
-   search
-   country/city pages
-   organizer profiles
-   saved events and following

## Phase 8 --- Engagement and Growth

-   notifications
-   announcements
-   promo codes
-   tracking links
-   affiliate/promoter system
-   reviews
-   SMS and WhatsApp integrations

## Phase 9 --- Advanced and Enterprise

-   applications and waitlists
-   seating
-   certificates
-   vendors/exhibitors
-   sponsorship marketplace
-   APIs and webhooks
-   white-label and custom domains
-   AI-assisted capabilities

# 25. EXECUTION PROTOCOL

For each logical implementation unit:

1.  Inspect the relevant files, schema and existing behaviour.
2.  Identify what must be preserved.
3.  State the implementation approach in the plan/status document.
4.  Make a focused change.
5.  Add or update migrations.
6.  Add/update RLS and server authorization.
7.  Add tests.
8.  Run lint, type checks, tests and build as available.
9.  Fix regressions introduced by the change.
10. Update documentation and implementation status.

Complete a logical unit before moving to the next dependent unit. Do not
stop after every trivial file change to ask whether to continue.

Ask the user only when a real product decision, missing credential,
irreversible action or production-impacting choice cannot safely be
inferred.

# 26. CONFLICT HANDLING

If the existing code conflicts with this brief:

-   inspect why the current implementation exists
-   determine whether it is used in production
-   identify its dependencies
-   compare migration and replacement risks
-   choose the least disruptive safe approach
-   document the decision

Do not blindly overwrite existing functionality to match a suggested
folder structure or sample schema.

If a requirement is ambiguous, document the assumption and ask one
focused question when the decision materially affects data, money,
security or user experience.

# 27. PROHIBITED SHORTCUTS

Do not: - delete working modules without approval - drop production
data - expose Supabase service-role keys - trust frontend
authorization - trust client ticket prices or payment states - disable
RLS to bypass errors - hardcode Nigeria-only logic - hardcode feature
availability in components - duplicate payment logic - store raw secrets
in ordinary tables - fetch entire tables for dashboards - add
unnecessary dependencies - suppress TypeScript errors instead of fixing
them - use `any` as a general escape hatch - create dead routes or fake
integrations - mark incomplete work as complete - make destructive
production changes without approval

# 28. DOCUMENTATION TO MAINTAIN

Maintain and update:

``` text
docs/
├── EVENTPASS_V2_AUDIT.md
├── EVENTPASS_V2_IMPLEMENTATION_PLAN.md
├── EVENTPASS_V2_IMPLEMENTATION_STATUS.md
├── EVENTPASS_V2_ARCHITECTURE.md
├── DATABASE.md
├── FEATURE_FLAGS.md
├── COUNTRIES_AND_LOCALIZATION.md
├── PAYMENTS.md
├── SECURITY_AND_RLS.md
├── RBAC.md
├── CHECKIN.md
└── MIGRATION_GUIDE.md
```

Create detailed documents as the corresponding architecture is
implemented. Do not write documentation that claims a capability exists
when it is only planned.

# 29. DEFINITION OF DONE

A feature is complete only when the relevant items below are satisfied:

-   requirements understood
-   migration implemented and reviewed
-   constraints and indexes considered
-   RLS implemented and tested
-   server authorization implemented
-   service logic implemented
-   UI implemented and responsive
-   validation and error handling implemented
-   audit logging added where appropriate
-   feature flag enforced
-   tests pass
-   documentation updated
-   migration and rollback risks documented

# 30. START EXECUTION NOW

Begin with **Phase 0 only**.

Your first response/action in the repository must be to inspect the
existing project. Do not start by generating a new application or
replacing the current architecture.

Then create:

``` text
docs/EVENTPASS_V2_AUDIT.md
docs/EVENTPASS_V2_IMPLEMENTATION_PLAN.md
docs/EVENTPASS_V2_IMPLEMENTATION_STATUS.md
```

After the audit, present a concise summary of: - what currently exists -
what can be reused - what must change - the highest risks - the
recommended first migration steps - any product decisions that require
the owner's input

Once the audit and plan are complete, proceed with Phase 1 in small,
validated implementation units.

The objective is a secure, maintainable, modular EventPass V2 built on
the existing Supabase foundation and ready for expansion across Africa.
