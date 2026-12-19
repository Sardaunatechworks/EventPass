# EventPass V2

## Product, System Design, Architecture & Implementation Blueprint

**Document type:** Product and Engineering Blueprint\
**Platform:** EventPass\
**Version:** 2.0\
**Backend foundation:** Existing Supabase project\
**Strategic scope:** Africa-wide event infrastructure

------------------------------------------------------------------------

## 1. Executive Summary

EventPass V2 will evolve the existing EventPass product from an event
registration and ticketing application into a modular, multi-country
African event platform.

The platform will support the complete event lifecycle: event creation,
discovery, registration, ticket sales, payment processing, attendee
management, check-in, engagement, analytics and post-event operations.

V2 must build on the existing production codebase and Supabase project.
It is not a greenfield rewrite. Existing working functionality, users,
events, tickets, payment records and operational data must be inspected
and preserved through a controlled migration.

The core engineering principle is:

> **Deploy continuously. Release selectively.**

New capabilities may be deployed to production while remaining
unavailable to users. Only authorized EventPass administrators can
enable or disable platform features through the Admin Control Center.

## 2. Product Vision

**EventPass is an African event technology platform for discovering,
creating, promoting, managing and attending events across countries and
communities.**

The product should support event organizers and attendees across Africa
without assuming that every user, event, payment or organization is
Nigerian.

### 2.1 Strategic objectives

1.  **Pan-African readiness:** support country-specific currencies,
    timezones, phone formats, payment channels, languages and
    operational settings.
2.  **Modular architecture:** build independently manageable product
    modules.
3.  **Admin control:** give authorized EventPass administrators
    centralized control over feature availability, countries,
    integrations and maintenance.
4.  **Reliable event operations:** provide secure ticketing, QR
    validation and check-in, including an offline-capable check-in
    design.
5.  **Organizer productivity:** provide organizations, teams, event
    management, finance, marketing and analytics.
6.  **Attendee experience:** make event discovery, registration, payment
    and ticket access simple on mobile and desktop.
7.  **Long-term extensibility:** make it possible to add countries,
    payment providers and modules without repeatedly redesigning the
    platform.

## 3. Product Principles

-   Country-agnostic core with country-specific configuration.
-   Feature deployment and feature release are separate operations.
-   Admin-only platform feature control.
-   Server-authoritative pricing, payment and ticket validation.
-   Secure-by-default database access using Supabase Row Level Security
    (RLS).
-   Preserve V1 data and working capabilities.
-   Build mobile-first experiences.
-   Prefer clear domain boundaries over unnecessary enterprise
    abstractions.
-   A feature is not complete when only its UI exists.
-   Disabled features must not expose their protected backend
    operations.

## 4. Users and Roles

### 4.1 Attendee

Can manage a profile, discover public events, register, purchase
tickets, access a ticket wallet, receive notifications, save events,
follow organizers and use eligible ticket-transfer or refund workflows.

### 4.2 Organizer

Can create and manage events, configure ticket types, review
registrations, manage attendees, view event analytics, issue
announcements, configure registration forms and manage event operations.

### 4.3 Organization Owner

Can manage an organization, members, roles, organization settings,
events and permitted financial operations.

### 4.4 Organization Team Member

Receives explicit permissions such as event management, marketing,
finance, attendee support or check-in.

### 4.5 Check-in Staff

Can access only assigned events and permitted check-in functions. Must
not access organization finance, payouts or unrelated settings.

### 4.6 EventPass Administrator / Super Admin

Can manage platform-wide settings, users, organizations, events,
countries, features, integrations, moderation and operational controls
according to assigned administrative privileges.

**Important:** Platform feature switches are controlled only by
authorized EventPass administrators. Organizers and attendees cannot
enable or disable platform modules.

## 5. Recommended Technology Foundation

Continue with the existing stack unless the repository audit identifies
a compelling reason to change it.

  -----------------------------------------------------------------------
  Layer                               Recommended technology
  ----------------------------------- -----------------------------------
  Web application                     Existing Next.js application

  Language                            TypeScript

  UI                                  Existing component system and
                                      Tailwind CSS

  Database                            Supabase PostgreSQL

  Authentication                      Supabase Auth

  Authorization                       Application permissions +
                                      PostgreSQL RLS

  File storage                        Supabase Storage

  Realtime                            Supabase Realtime where it adds
                                      clear value

  Server operations                   Next.js server-side code and
                                      Supabase Edge Functions

  Atomic database workflows           PostgreSQL functions/RPC and
                                      transactions

  Validation                          Existing validation library, or Zod
                                      if appropriate

  Testing                             Existing test stack, expanded for
                                      critical workflows
  -----------------------------------------------------------------------

Do not introduce new infrastructure or dependencies without reviewing
the current repository and operational needs.

## 6. High-Level Architecture

``` text
Attendees | Organizers | Organization Teams | Check-in Staff | Admins
                              |
                              v
                    Next.js EventPass App
                              |
              +---------------+----------------+
              |               |                |
          Public UI       User Dashboards   Admin Control
              |               |                |
              +---------------+----------------+
                              |
                    Application Service Layer
                              |
     +-----------+------------+-----------+-------------+
     |           |            |           |             |
   Events      Tickets      Payments    Check-in    Organizations
     |           |            |           |             |
     +-----------+------------+-----------+-------------+
                              |
                           Supabase
             +----------------+----------------+
             |                |                |
         PostgreSQL       Auth / RLS         Storage
             |                |                |
       DB Functions        Realtime       Edge Functions
                              |
                    External Integrations
             Payments | Email | SMS | WhatsApp | Maps
```

### 6.1 Architecture boundaries

Use domain-oriented modules and services. Avoid placing all business
logic in React components or scattering raw database queries throughout
the UI.

A practical request flow is:

``` text
UI -> Server Action / Route Handler -> Domain Service -> Supabase
```

For sensitive operations, authorization and validation must be performed
on the trusted server side and reinforced by database permissions.

## 7. Domain and Module Map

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
├── Marketing & Promotions
├── Analytics & Reporting
├── Integrations
└── Platform Control
    ├── Feature Management
    ├── Country Management
    ├── Integration Management
    ├── Maintenance
    ├── Moderation
    ├── Audit Logs
    └── System Health
```

## 8. Admin-Controlled Feature Management

This is a foundational V2 capability.

### 8.1 Expected behaviour

An administrator can enable or disable a deployed feature from the Admin
Control Center. A feature being disabled must not delete its code or
data.

Example:

  Feature             Global status
  ------------------- ---------------
  Event Marketplace   OFF
  Promo Codes         ON
  Affiliate Program   OFF
  Reserved Seating    OFF
  Event Reviews       ON
  SMS Notifications   OFF
  Certificates        OFF

### 8.2 Feature enforcement

Feature state must be enforced at multiple layers:

1.  **Presentation:** hide or disable navigation and UI entry points.
2.  **Application:** prevent feature-specific service operations.
3.  **Trusted backend:** reject protected requests when the feature is
    disabled.

A hidden button is not a security boundary.

### 8.3 Suggested data model

`platform_features`

-   `id`
-   `feature_key` (unique, stable identifier)
-   `name`
-   `description`
-   `category`
-   `enabled`
-   `is_core`
-   `created_at`
-   `updated_at`
-   `updated_by`

`feature_country_settings`

-   `id`
-   `feature_id`
-   `country_id`
-   `enabled`
-   `updated_at`
-   `updated_by`

`feature_audit_logs`

-   `id`
-   `feature_id`
-   `actor_id`
-   `action`
-   `previous_value`
-   `new_value`
-   `metadata`
-   `created_at`

Optional dependency metadata may be used to prevent enabling a module
when required capabilities are unavailable.

### 8.4 Evaluation rules

-   Global OFF always means unavailable.
-   If country-specific availability is configured, the feature must
    also be ON for the event's country.
-   Missing or unavailable feature configuration should fail closed for
    optional modules.
-   Core capabilities required for account security and platform
    integrity must not be disabled through ordinary feature switches.
-   Feature checks must be cached carefully, with a clear invalidation
    strategy so administrator changes take effect promptly.
-   Only authorized EventPass administrators can change feature
    settings.

### 8.5 Admin experience

Provide a dedicated **Admin → Platform → Features** page with search,
category filters, current status, description, confirmation before
changes and an audit history.

Disabling a feature must preserve existing records. Define how users
with existing records are handled before disabling transactional modules
such as payouts or ticket transfers.

## 9. Multi-Country Architecture

Countries are configurable records, not hardcoded conditionals.

### 9.1 Country data

Suggested `countries` fields:

-   `id`
-   `name`
-   `iso_code` (ISO 3166-1 alpha-2)
-   `iso_code_3`
-   `phone_code`
-   `currency_code`
-   `currency_symbol`
-   `timezone`
-   `default_language`
-   `enabled`
-   `organizer_registration_enabled`
-   `event_creation_enabled`
-   `payments_enabled`
-   `created_at`
-   `updated_at`

Use ISO country and currency codes. Do not assume the examples below are
the complete supported market list.

Initial markets to evaluate commercially include Nigeria, Ghana, Kenya
and South Africa. Additional markets may include Uganda, Rwanda,
Tanzania, Zambia, Senegal, Côte d'Ivoire and Cameroon.

### 9.2 Country activation

Admin should be able to set a country to states such as:

-   Disabled
-   Internal testing
-   Beta
-   Active
-   Maintenance

The exact state model should be selected during detailed design. A
country should not be publicly launchable until its payment, legal,
support and operational requirements have been reviewed.

### 9.3 Country-specific configuration

Use structured configuration for:

-   supported payment providers and channels
-   currency
-   timezone
-   phone-number rules
-   languages
-   organizer verification requirements
-   tax settings
-   event publishing availability
-   supported notification channels

Avoid an unrestricted key-value configuration table for critical
business rules unless values are validated against a documented schema.

### 9.4 Country-specific feature availability

A feature can be globally enabled and enabled only in selected
countries. The global setting takes precedence: global OFF overrides any
country ON setting.

## 10. Currency, Money and Time

### 10.1 Money

Every monetary record must store its amount and currency.

Examples:

``` text
amount_minor: 500000
currency_code: NGN
```

Use integer minor units where supported by the currency. Account for
currencies that do not use two decimal places. Never use floating-point
arithmetic for financial calculations.

Do not silently convert currencies. If conversion is introduced, store
the original amount, original currency, converted amount, target
currency, exchange rate, rate source and timestamp.

### 10.2 Currency consistency

An event should have a clearly defined ticket currency. Orders, payment
attempts, fees, refunds and settlements must retain explicit currency
information. Avoid combining amounts from different currencies in one
total.

### 10.3 Timezones

Store event timestamps consistently, preferably as `timestamptz`, and
store the event's IANA timezone separately, such as `Africa/Lagos` or
`Africa/Nairobi`. Display event times using the event timezone and make
the timezone clear to users.

## 11. Localization

Prepare the application for localization from the beginning.

Initial languages may be English and French. Future candidates include
Arabic, Portuguese and Swahili.

Use translation keys rather than embedding user-facing strings
throughout components. Store user language preference where appropriate.
Do not infer a user's language solely from country.

## 12. Identity, Organizations and Permissions

### 12.1 Profiles

Maintain an application profile associated with the Supabase Auth user
ID. Do not duplicate credentials or expose internal authentication data.

Potential fields:

-   `id` (references `auth.users.id`)
-   `first_name`
-   `last_name`
-   `phone`
-   `country_id`
-   `avatar_path`
-   `account_status`
-   `created_at`
-   `updated_at`

### 12.2 Organizations

Organizations are separate from users. An organization can own multiple
events and have multiple members.

Suggested `organizations` fields:

-   `id`
-   `name`
-   `slug`
-   `description`
-   `logo_path`
-   `country_id`
-   `website`
-   `verification_status`
-   `owner_id`
-   `created_at`
-   `updated_at`

### 12.3 Organization membership

Use a membership table linking users to organizations. Support
invitations, accepted membership, suspension and removal. Avoid shared
credentials.

### 12.4 Permissions

Use explicit permissions such as:

-   `events.create`
-   `events.edit`
-   `events.publish`
-   `attendees.view`
-   `attendees.export`
-   `tickets.manage`
-   `orders.view`
-   `payments.view`
-   `refunds.manage`
-   `analytics.view`
-   `checkin.scan`
-   `team.manage`
-   `organization.manage`

Enforce permissions on the server and in RLS where applicable. UI
visibility is supplementary.

## 13. Event Management

### 13.1 Event capabilities

Support:

-   physical, virtual and hybrid events
-   event title, slug and descriptions
-   event category
-   country and city
-   venue and address
-   coordinates where useful
-   event timezone
-   start and end times
-   banner and media
-   capacity
-   organizer/organization ownership
-   publication and visibility settings
-   ticket sales windows
-   event status lifecycle

### 13.2 Event status

Suggested lifecycle:

-   `DRAFT`
-   `PENDING_REVIEW`
-   `PUBLISHED`
-   `SALES_PAUSED`
-   `SOLD_OUT`
-   `ONGOING`
-   `COMPLETED`
-   `POSTPONED`
-   `CANCELLED`
-   `ARCHIVED`

Define permitted state transitions and who can perform them.

### 13.3 Visibility

Support public, unlisted, private and invite-only events where
appropriate.

### 13.4 Categories

Categories should be admin-managed. Examples include technology,
business, education, entertainment, music, sports, culture, fashion,
conferences, networking, workshops, community and health.

## 14. Registration and Ticketing

### 14.1 Ticket types

Support free, regular, early-bird, VIP, VVIP, student, group, table and
corporate ticket types.

A ticket type is an inventory/pricing definition. An issued ticket is a
separate record representing an individual attendee's entitlement.

### 14.2 Orders

An order groups a user's purchase or registration. It should contain a
unique non-predictable reference, user, event, currency, subtotal,
discounts, fees, total, status and timestamps.

### 14.3 Issued tickets

Each ticket should have a unique identifier, order, event, ticket type,
holder, status and secure QR credential. Do not expose sequential
database IDs in QR codes.

Suggested statuses:

-   `VALID`
-   `USED`
-   `CANCELLED`
-   `REFUNDED`
-   `TRANSFERRED`
-   `EXPIRED`

### 14.4 Ticket wallet

Attendees should be able to see upcoming, past, transferred and
cancelled tickets. Ticket details should include event information,
holder, type, QR code, status and relevant actions.

### 14.5 Group tickets

Support purchases for multiple attendees. Define whether one purchaser
can allocate attendee details later and how each individual ticket is
validated.

### 14.6 Ticket transfers

A transfer must be atomic and auditable. On successful transfer, revoke
the previous credential and issue or activate a new credential for the
new owner. Prevent simultaneous acceptance and replay.

### 14.7 Custom registration forms

Organizers may configure validated fields such as text, email, phone,
number, select, radio, checkbox, date and textarea. Keep form
definitions separate from submitted responses. Restrict file uploads by
type, size and access policy.

### 14.8 Applications and waitlists

Future modules can support approval-based applications and waitlists.
Define offer expiry, inventory reservation and re-entry behaviour before
implementation.

### 14.9 Guest lists

Support complimentary attendees such as speakers, sponsors, media,
staff, volunteers and VIP guests. Guest tickets should use the same
secure ticket validation system.

## 15. Payments and Financial Operations

### 15.1 Payment provider abstraction

Keep event and order business logic independent of any single payment
gateway.

Define a provider contract for:

-   initialize payment
-   verify payment
-   retrieve payment status
-   process refund where supported
-   validate and process webhook events

Implement provider adapters only for markets and providers actually
approved for launch.

### 15.2 Provider configuration

Store non-secret provider metadata in the database. Store credentials in
a secure secrets manager or environment configuration. Never expose
service-role keys or payment secrets to the browser.

### 15.3 Country payment configuration

Map countries to enabled providers, supported channels and priority. A
provider being integrated does not mean it is enabled in every country.

### 15.4 Payment records

Keep payment attempts and transactions separate from orders. Store
provider reference, amount, currency, channel, status, timestamps and
safe metadata.

### 15.5 Webhooks and idempotency

Verify webhook signatures. Store event identifiers and enforce
idempotent processing. Receiving the same successful webhook more than
once must not issue duplicate tickets, duplicate credits or duplicate
refunds.

### 15.6 Ticket issuance

Only issue paid tickets after trusted payment verification. Do not trust
a client redirect, browser state or client-supplied `payment_status`.

### 15.7 Refunds and payouts

Model refunds, organizer balances, payout accounts, payout requests and
payout transactions separately. Define reconciliation, settlement
timing, provider limitations and country-specific compliance before
enabling payouts.

## 16. Check-in and Event Operations

### 16.1 Check-in subsystem

Provide a dedicated check-in interface with QR scanning, attendee
search, recent scans and attendance counts.

### 16.2 Validation outcomes

The scanner should distinguish valid, already used, invalid, cancelled,
refunded, expired and wrong-event tickets.

### 16.3 Gates and staff

Support multiple event gates and assigned staff. Limit staff to their
assigned event and allowed actions.

### 16.4 Offline check-in

Design for unreliable connectivity:

1.  Authorized staff download the event's required validation data.
2.  Data is stored securely on the authorized device.
3.  Scans are recorded in a local queue.
4.  The app synchronizes when connectivity returns.
5.  Conflicts are reported and resolved safely.

Offline validation has limitations: two disconnected devices may accept
the same ticket. The product must define device assignment, data
freshness, conflict detection and reconciliation. Do not claim global
duplicate prevention while devices are disconnected.

## 17. Discovery and Marketplace

The event marketplace is a feature-controlled module.

When enabled, support discovery by:

-   country
-   city
-   category
-   date
-   price
-   event type
-   organizer
-   keyword
-   popularity or relevance

Potential experiences:

-   events near the attendee
-   this weekend
-   trending events
-   free events
-   country and city pages
-   organizer public profiles
-   saved events
-   organizer following

When disabled, hide entry points and reject protected server requests.
Do not delete marketplace data.

## 18. Engagement and Notifications

Build a central notification service rather than calling providers
directly from UI components.

Potential channels:

-   in-app
-   email
-   SMS
-   WhatsApp
-   push

Only expose a channel after its provider integration, consent
requirements, templates, delivery logging and failure handling are
ready.

Potential domain events:

-   `registration.confirmed`
-   `ticket.issued`
-   `payment.completed`
-   `payment.failed`
-   `event.updated`
-   `event.cancelled`
-   `event.postponed`
-   `event.reminder`
-   `ticket.transferred`
-   `refund.completed`
-   `payout.completed`

Support organizer announcements to all attendees or selected audiences.
Respect user preferences for non-essential notifications while
preserving necessary transactional notices.

## 19. Marketing and Growth

Potential modules:

-   promo codes
-   referral/tracking links
-   affiliate/promoter management
-   email campaigns
-   WhatsApp sharing
-   SMS campaigns
-   event reviews
-   organizer following

Promo validation and commission calculations must be
server-authoritative. Track attribution transparently and avoid
collecting unnecessary personal data.

## 20. Analytics

Organizer analytics may include:

-   tickets sold
-   registrations
-   gross and net revenue
-   refunds
-   check-in rate
-   sales by ticket type
-   daily sales
-   payment channel performance
-   promotion performance
-   referral performance
-   traffic and conversion where measurement is implemented lawfully

Platform analytics may include users, organizers, organizations, events,
tickets, payment success rate, refunds, active countries and platform
growth.

Use indexed queries, aggregate tables, views or materialized views where
justified. Do not repeatedly scan large transactional tables on every
dashboard request. Clearly distinguish gross sales, platform fees,
taxes, refunds and organizer settlements.

## 21. Future and Optional Modules

These should be independently deployable and controlled through feature
management:

-   reserved seating
-   certificates
-   exhibitor and vendor management
-   event service marketplace
-   sponsorship marketplace
-   AI organizer assistant
-   recommendations
-   API access
-   webhooks for customers
-   white-label event pages
-   custom domains
-   digital wallet integrations

Do not build every advanced module before the platform foundation and
core transaction flows are stable.

## 22. Supabase Database Design Principles

The exact schema must be derived from the repository audit and existing
migrations. The following is a logical model, not an instruction to
create duplicate tables blindly.

### 22.1 Main entity groups

**Identity and access** - profiles - platform_admins or equivalent
protected admin-role records - roles - permissions - role_permissions -
user_role_assignments

**Organizations** - organizations - organization_members -
organization_invitations

**Geography** - countries - cities - country_settings -
country_payment_providers

**Platform control** - platform_features - feature_country_settings -
feature_audit_logs - audit_logs - integrations or provider metadata -
maintenance settings

**Events** - event_categories - events - event_media - event_sessions -
speakers - event_sponsors

**Registration and ticketing** - ticket_types -
registration_form_fields - registrations - orders - order_items -
tickets - ticket_transfers - event_applications - waitlist_entries -
guest_list_entries

**Payments** - payment_providers - payment_transactions -
payment_webhook_events - refund_requests - organizer_balances or ledger
entries - payout_accounts - payout_requests - payout_transactions

**Operations** - event_gates - checkin_devices - checkins -
checkin_sync_batches

**Engagement** - notifications - notification_preferences -
event_announcements - organizer_followers - saved_events - event_reviews

**Growth** - promo_codes - promo_redemptions - tracking_links -
affiliate_partners - affiliate_conversions - affiliate_commissions

### 22.2 Schema rules

-   Use UUIDs or suitable non-predictable identifiers for externally
    exposed records.
-   Add foreign keys and appropriate delete behaviour.
-   Use unique constraints for stable identifiers and idempotency keys.
-   Add timestamps consistently.
-   Use explicit currency codes for all financial records.
-   Store event timezone separately from timestamps.
-   Use `jsonb` for genuinely flexible structured data, not as a
    replacement for relational modelling.
-   Define indexes based on actual query patterns.
-   Keep audit records append-only for ordinary application roles.
-   Avoid duplicating existing V1 tables without a migration plan.

## 23. Supabase Security and RLS

RLS is mandatory for exposed tables containing user, organization,
ticket, order, payment or administrative data.

### 23.1 Security rules

-   Attendees can access only their permitted profile, orders,
    registrations and tickets.
-   Organization members can access only organization resources
    permitted by their membership and permissions.
-   Check-in staff can access only assigned events and check-in
    functions.
-   Organizers cannot access platform-wide feature controls.
-   Only authorized EventPass administrators can modify platform
    features and country activation.
-   Payment secrets and service-role credentials must never reach the
    browser.
-   Sensitive operations must be performed through trusted server-side
    code or carefully secured database functions.

### 23.2 RLS implementation

Review current policies before changing them. Avoid policies that
recursively query protected tables in unsafe ways. Use carefully
designed helper functions where needed. Test policies with
representative attendee, organizer, staff and admin identities.

Never disable RLS simply to make a query work.

## 24. Service and Application Structure

Adapt the current repository rather than forcing a folder structure that
does not fit.

A possible organization:

``` text
src/
├── app/
│   ├── (public)/
│   ├── attendee/
│   ├── organizer/
│   ├── checkin/
│   └── admin/
├── components/
├── features/
│   ├── events/
│   ├── ticketing/
│   ├── payments/
│   ├── organizations/
│   ├── discovery/
│   └── analytics/
├── services/
├── repositories/
├── lib/
│   ├── supabase/
│   ├── auth/
│   ├── permissions/
│   ├── features/
│   └── validation/
├── hooks/
├── types/
└── config/
```

Keep boundaries practical. Do not create a repository or abstraction
layer for every trivial query.

## 25. Admin Control Center

Suggested navigation:

``` text
Overview

Platform
├── Features
├── Countries
├── Categories
├── Configuration
├── Maintenance
└── Integrations

Users
├── Attendees
├── Organizers
├── Organizations
└── Administrators

Events
├── All Events
├── Pending Review
├── Reported Events
└── Categories

Finance
├── Transactions
├── Refunds
├── Payouts
└── Reconciliation

Operations
├── Notifications
├── Check-in Activity
├── Moderation
└── Support

System
├── Audit Logs
├── Health
├── Errors
└── Security
```

Build real functionality progressively. Do not create placeholder pages
just to fill navigation.

## 26. Maintenance Controls

Support controlled maintenance at appropriate scopes:

-   global platform
-   country
-   individual module

A maintenance state is distinct from a feature being disabled. Define
user-facing messages, admin bypass rules and which critical workflows
remain available.

## 27. UI/UX Requirements

**Public experience** - event-first - simple discovery - clear event
details - trustworthy checkout - fast and mobile-first

**Attendee experience** - clear ticket wallet - simple registration and
payment - accessible event information - understandable ticket status

**Organizer experience** - clear event lifecycle - actionable
dashboards - straightforward attendee and ticket management - contextual
event settings

**Admin experience** - operational clarity - safe confirmations for
sensitive actions - visible status and audit history - no accidental
feature activation

**Check-in experience** - minimal navigation - large scan interaction -
fast feedback - accessible manual search fallback

Preserve the existing EventPass brand. Improve consistency without
replacing the identity with a generic dashboard template.

## 28. Performance and Reliability

Review and address:

-   N+1 queries
-   unindexed filters
-   unbounded data fetching
-   oversized payloads
-   unnecessary client components
-   repeated permission checks
-   unnecessary realtime subscriptions
-   slow dashboard aggregations
-   inefficient image delivery

Use pagination, selective queries, appropriate caching and database
indexes. Cache public or stable data carefully; do not cache
authorization or payment decisions in a way that creates stale access.

## 29. Testing Strategy

### Unit tests

-   pricing and fees
-   discounts
-   permission evaluation
-   feature evaluation
-   event state transitions
-   ticket state transitions
-   currency formatting and calculations

### Integration tests

-   RLS access
-   organization membership
-   event creation
-   inventory reservation
-   payment verification
-   idempotent webhooks
-   ticket issuance
-   transfers
-   check-in
-   refunds

### End-to-end tests

-   account registration and login
-   organizer creates an event
-   event is published
-   attendee registers or purchases
-   ticket is issued
-   staff validates ticket
-   admin enables/disables a feature
-   unauthorized user is blocked from admin controls

## 30. Deployment and Environments

Maintain separate Development, Staging and Production environments where
practical.

-   Use Supabase migrations for schema changes.
-   Never test destructive migrations against production first.
-   Use separate provider test credentials in non-production.
-   Run lint, type checks, tests and production builds in CI.
-   Review migrations before production application.
-   Keep rollback and recovery procedures documented.
-   Feature flags control release after deployment.

## 31. Observability and Recovery

Monitor:

-   application errors
-   failed payments
-   webhook failures
-   ticket issuance failures
-   check-in errors
-   slow database operations
-   Edge Function errors
-   notification delivery failures

Do not log passwords, secrets, access tokens or unnecessary sensitive
payment data.

Maintain backups and test restoration. Document how to recover the
database and required storage assets.

## 32. Implementation Roadmap

The sequence below is a dependency-based roadmap, not a restriction that
V2 must stop at a narrow MVP. The full product vision remains the
target; implementation should be delivered in safe, testable increments.

### Phase 0 --- Existing System Audit

-   inspect repository, routes and dependencies
-   inspect Supabase schema and migrations
-   inspect Auth, roles and RLS
-   map event, ticket, payment and check-in workflows
-   identify reusable components and migration risks
-   document V1-to-V2 transition

### Phase 1 --- Platform Foundation

-   profiles and identity cleanup
-   organization model and membership
-   permissions and protected admin access
-   countries, cities and currency foundations
-   feature management and country feature settings
-   audit logs
-   Admin Control Center foundation

### Phase 2 --- Event Engine

-   event model and lifecycle
-   categories and visibility
-   event creation and publishing
-   registration forms
-   sessions, speakers and sponsors where required

### Phase 3 --- Ticketing Engine

-   ticket types
-   orders and order items
-   individual tickets
-   QR security
-   attendee wallet
-   group and complimentary tickets
-   transfer foundation

### Phase 4 --- Payments and Finance

-   provider abstraction
-   preserve and migrate existing provider integration
-   transaction records
-   secure webhooks and idempotency
-   refunds
-   organizer ledger and payout foundation

### Phase 5 --- Event Operations

-   check-in service
-   event staff and permissions
-   gates and devices
-   attendance dashboard
-   offline check-in and reconciliation

### Phase 6 --- Pan-African Enablement

-   country activation workflow
-   multi-currency correctness
-   timezone and phone handling
-   localization infrastructure
-   country payment configuration
-   country-specific verification and operational rules

### Phase 7 --- Discovery and Marketplace

-   event search
-   country and city pages
-   category discovery
-   organizer profiles
-   saved events and following
-   admin-controlled release

### Phase 8 --- Engagement and Growth

-   notifications
-   announcements
-   promo codes
-   tracking links
-   affiliate/promoter capability
-   reviews
-   SMS and WhatsApp integrations as approved

### Phase 9 --- Advanced and Enterprise Modules

-   applications and waitlists
-   reserved seating
-   certificates
-   vendors and exhibitors
-   sponsorship marketplace
-   APIs and webhooks
-   white-label and custom domains
-   AI-assisted capabilities where valuable

## 33. Definition of Done

A feature is not complete because its page renders.

A production-ready feature must have, as applicable:

-   reviewed requirements
-   database migration
-   constraints and indexes
-   RLS policies
-   server-side authorization
-   domain/service logic
-   UI and responsive behaviour
-   validation
-   error handling
-   audit logging for sensitive actions
-   tests
-   feature-flag enforcement
-   documentation
-   migration and rollback considerations

## 34. V2 Success Criteria

EventPass V2 should be able to:

1.  Operate without assuming Nigeria is the only country.
2.  Represent events, orders and transactions in multiple currencies
    safely.
3.  Enable and disable optional features through an admin-only control.
4.  Enforce feature availability on the backend.
5.  Support organizations and teams with explicit permissions.
6.  Process ticket purchases without duplicate issuance.
7.  validate tickets securely and record check-ins.
8.  Preserve V1 data during migration.
9.  Add countries and providers through configuration and tested
    integrations.
10. Support new modules without repeatedly rewriting core systems.

## 35. Final Product Positioning

**V1:** Event registration and digital ticketing.

**V2:** A platform for discovering, creating, promoting, managing and
attending events across Africa.

**Long-term direction:** The infrastructure powering events across
Africa.
