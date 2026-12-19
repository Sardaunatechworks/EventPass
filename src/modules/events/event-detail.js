// ============================================================
// EventPass: src/modules/events/event-detail.js
// Event detail page with stats, actions, ticket tiers management,
// and tab navigation
// ============================================================
import { EventsService } from '../../services/events.service.js';
import { TicketingService } from '../../services/ticketing.service.js';
import { AttendanceService } from '../../services/attendance.service.js';
import { Toast } from '../../components/toast.js';
import { confirmModal, openModal } from '../../components/modal.js';
import {
  formatDate,
  formatDateRange,
  formatNumber,
  formatMinorCurrency,
  renderStatusBadge,
} from '../../utils/formatters.js';

export async function renderEventDetail(container, session, eventId) {
  const { org, permissions } = session;

  container.innerHTML = `<div class="page-loading"><div class="loading-spinner"></div></div>`;

  let event, stats, ticketTypes, opsSummary;
  try {
    [event, stats, ticketTypes, opsSummary] = await Promise.all([
      EventsService.getEvent(eventId, org.id),
      EventsService.getEventStats(eventId),
      TicketingService.getTicketTypes(eventId, { includeInactive: true }),
      AttendanceService.getOperationsSummary(eventId).catch(() => ({ gates: [] })),
    ]);
  } catch (err) {
    container.innerHTML = `
      <div class="page-content">
        <div class="empty-state">
          <div class="empty-state-icon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
          <div class="empty-state-title">Event not found</div>
          <a href="#/events" class="btn btn-secondary" style="display:inline-flex;align-items:center;gap:6px;"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg> Back to Events</a>
        </div>
      </div>
    `;
    return;
  }

  const regUrl = `${window.location.origin}/register#event=${event.id}`;
  const canEdit = permissions?.can('events:create') && event.status !== 'archived';
  const canPublish = permissions?.can('events:publish');
  const currency = event.currency || event.countries?.currency_code || 'NGN';

  const totalTierCapacity = ticketTypes.reduce((acc, t) => acc + (t.capacity || 0), 0);
  const totalTierSold = ticketTypes.reduce((acc, t) => acc + (t.sold_count || 0), 0);

  container.innerHTML = `
    <div style="padding:var(--space-6);max-width:1100px;">
      <!-- Header -->
      <div style="margin-bottom:var(--space-6);">
        <a href="#/events" class="text-sm text-muted" style="text-decoration:none;display:inline-flex;align-items:center;gap:5px;"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg> Events</a>
        <div class="flex items-start justify-between mt-3 flex-wrap-mobile">
          <div>
            <div class="flex items-center gap-3 mb-1 flex-wrap">
              ${event.countries?.flag_emoji ? `<span title="${event.countries.name}" style="font-size:22px;">${event.countries.flag_emoji}</span>` : ''}
              <h1 class="page-title">${event.title}</h1>
              ${renderStatusBadge(event.status)}
              ${event.event_categories?.name ? `<span class="badge badge-neutral" style="font-size:11px;">${event.event_categories.name}</span>` : ''}
              ${event.event_format === 'virtual' ? '<span class="badge badge-blue" style="font-size:11px;">💻 Virtual</span>' : (event.event_format === 'hybrid' ? '<span class="badge badge-purple" style="font-size:11px;">🌐 Hybrid</span>' : '<span class="badge badge-neutral" style="font-size:11px;">🏛️ In-Person</span>')}
            </div>
            <div class="flex gap-4 flex-wrap mt-2">
              <span class="text-sm text-muted" style="display:inline-flex;align-items:center;gap:5px;">
                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                ${formatDateRange(event.start_date, event.end_date)} (${event.timezone || 'Africa/Lagos'})
              </span>
              ${event.location_name ? `<span class="text-sm text-muted" style="display:inline-flex;align-items:center;gap:5px;">📍 ${event.location_name}</span>` : ''}
              ${event.countries?.name ? `<span class="text-sm text-muted">🌍 ${event.countries.name} (${currency})</span>` : ''}
            </div>
          </div>
          <div class="flex gap-2 flex-wrap-mobile">
            ${canEdit ? `<a href="#/events/${event.id}/edit" class="btn btn-secondary btn-sm" style="display:inline-flex;align-items:center;gap:5px;"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> Edit</a>` : ''}
            ${canPublish && (event.status === 'draft' || event.status === 'pending_review') ? `
              <button class="btn btn-primary btn-sm" id="publish-btn" style="display:inline-flex;align-items:center;gap:5px;">🚀 Publish</button>
            ` : ''}
            ${canPublish && event.status === 'published' ? `
              <button class="btn btn-secondary btn-sm" id="pause-btn">⏸ Pause Sales</button>
            ` : ''}
            ${canPublish && event.status === 'sales_paused' ? `
              <button class="btn btn-primary btn-sm" id="resume-btn">▶ Resume Sales</button>
            ` : ''}
            ${canPublish && event.status === 'published' ? `
              <button class="btn btn-secondary btn-sm" id="unpublish-btn">Unpublish</button>
            ` : ''}
            ${['published', 'sales_paused'].includes(event.status) ? `
              <button class="btn btn-secondary btn-sm" id="copy-link-btn" style="display:inline-flex;align-items:center;gap:5px;">🔗 Copy Link</button>
            ` : ''}
          </div>
        </div>
      </div>

      <!-- Stats -->
      <div class="stats-grid mb-6">
        <div class="stat-card">
          <div class="stat-label">Total Registrations</div>
          <div class="stat-value">${formatNumber(stats?.total_registrations || 0)}</div>
          <div class="stat-change">${formatNumber(stats?.confirmed || 0)} confirmed</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Attendance</div>
          <div class="stat-value">${formatNumber(stats?.checked_in || 0)}</div>
          <div class="stat-change">${stats?.attendance_rate || 0}% attendance rate</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Capacity & Tickets</div>
          <div class="stat-value">${event.capacity ? formatNumber(event.capacity) : (totalTierCapacity ? formatNumber(totalTierCapacity) : '∞')}</div>
          <div class="stat-change">
            ${event.capacity
              ? `${Math.round(((stats?.total_registrations || 0) / event.capacity) * 100)}% filled`
              : (totalTierCapacity ? `${totalTierSold} / ${totalTierCapacity} sold across tiers` : 'Unlimited')}
          </div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Certificates</div>
          <div class="stat-value">${formatNumber(stats?.certificates_issued || 0)}</div>
          <div class="stat-change">${event.certificate_enabled ? 'Enabled' : 'Disabled'}</div>
        </div>
      </div>

      <!-- Action Cards -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(240px, 1fr));gap:var(--space-4);margin-bottom:var(--space-6);">
        ${permissions?.can('registrations:view') ? `
        <a href="#/events/${event.id}/registrations" class="card" style="text-decoration:none;transition:border-color 0.1s;"
          onmouseover="this.style.borderColor='var(--color-primary)'"
          onmouseout="this.style.borderColor='var(--color-border)'">
          <div class="card-body" style="text-align:center;padding:var(--space-6);">
            <div style="width:40px;height:40px;background:var(--color-surface-2);border-radius:10px;display:flex;align-items:center;justify-content:center;margin:0 auto var(--space-3);"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--color-text-3)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div>
            <div class="font-semibold">Registrations</div>
            <div class="text-sm text-muted mt-1">${formatNumber(stats?.total_registrations || 0)} registered</div>
          </div>
        </a>
        ` : ''}
        ${permissions?.can('attendance:record') ? `
        <a href="#/events/${event.id}/attendance" class="card" style="text-decoration:none;transition:border-color 0.1s;"
          onmouseover="this.style.borderColor='var(--color-success)'"
          onmouseout="this.style.borderColor='var(--color-border)'">
          <div class="card-body" style="text-align:center;padding:var(--space-6);">
            <div style="width:40px;height:40px;background:var(--color-success-bg);border-radius:10px;display:flex;align-items:center;justify-content:center;margin:0 auto var(--space-3);"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--color-success)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div>
            <div class="font-semibold">Attendance</div>
            <div class="text-sm text-muted mt-1">${formatNumber(stats?.checked_in || 0)} checked in</div>
          </div>
        </a>
        ` : ''}
        ${permissions?.can('certificates:issue') ? `
        <a href="#/events/${event.id}/certificates" class="card" style="text-decoration:none;transition:border-color 0.1s;"
          onmouseover="this.style.borderColor='var(--color-warning)'"
          onmouseout="this.style.borderColor='var(--color-border)'">
          <div class="card-body" style="text-align:center;padding:var(--space-6);">
            <div style="width:40px;height:40px;background:var(--color-warning-bg);border-radius:10px;display:flex;align-items:center;justify-content:center;margin:0 auto var(--space-3);"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--color-warning)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89L17 22l-5-3-5 3 1.523-9.11"/></svg></div>
            <div class="font-semibold">Certificates</div>
            <div class="text-sm text-muted mt-1">${formatNumber(stats?.certificates_issued || 0)} issued</div>
          </div>
        </a>
        ` : ''}
      </div>

      <!-- Ticket Tiers & Inventory Section -->
      <div class="card mb-6">
        <div class="card-header flex items-center justify-between">
          <div class="flex items-center gap-2">
            <h2 class="card-title">Ticket Tiers & Inventory</h2>
            <span class="badge badge-neutral" style="font-size:11px;">${ticketTypes.length} Tiers</span>
          </div>
          ${canEdit ? `
            <button class="btn btn-primary btn-sm" id="add-tier-btn" style="display:inline-flex;align-items:center;gap:5px;">
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              Add Ticket Tier
            </button>
          ` : ''}
        </div>
        <div class="card-body">
          ${ticketTypes.length === 0 ? `
            <div style="text-align:center;padding:var(--space-8) var(--space-4);">
              <div style="font-size:32px;margin-bottom:var(--space-2);">🎟️</div>
              <div class="font-semibold" style="margin-bottom:var(--space-1);">No ticket tiers created yet</div>
              <div class="text-sm text-muted" style="margin-bottom:var(--space-4);">Add tiered tickets (e.g. VIP, Early Bird, General Admission) with custom pricing and capacities.</div>
              ${canEdit ? `<button class="btn btn-secondary btn-sm" id="add-first-tier-btn">+ Create First Tier</button>` : ''}
            </div>
          ` : `
            <div class="table-container">
              <table class="table">
                <thead>
                  <tr>
                    <th>Tier Name</th>
                    <th>Price</th>
                    <th>Capacity & Sold</th>
                    <th>Order Limit</th>
                    <th>Status</th>
                    ${canEdit ? '<th style="text-align:right;">Actions</th>' : ''}
                  </tr>
                </thead>
                <tbody>
                  ${ticketTypes.map(tier => {
                    const pctSold = tier.capacity > 0 ? Math.min(Math.round((tier.sold_count / tier.capacity) * 100), 100) : 0;
                    return `
                      <tr>
                        <td>
                          <div class="font-semibold">${tier.name}</div>
                          ${tier.description ? `<div class="text-xs text-muted" style="margin-top:2px;">${tier.description}</div>` : ''}
                        </td>
                        <td>
                          <span class="font-semibold" style="color:var(--color-primary);">
                            ${formatMinorCurrency(tier.price_minor, tier.currency)}
                          </span>
                        </td>
                        <td style="min-width:180px;">
                          <div class="flex items-center justify-between text-xs mb-1">
                            <span>${tier.sold_count} / ${tier.capacity} sold</span>
                            <span class="text-muted">${tier.capacity - tier.sold_count} left</span>
                          </div>
                          <div style="height:6px;background:var(--color-surface-2);border-radius:3px;overflow:hidden;">
                            <div style="width:${pctSold}%;height:100%;background:${pctSold >= 100 ? 'var(--color-danger)' : 'var(--color-primary)'};transition:width 0.3s;"></div>
                          </div>
                        </td>
                        <td>
                          <span class="text-xs text-muted">${tier.min_per_order} – ${tier.max_per_order} tickets</span>
                        </td>
                        <td>
                          ${tier.is_active ? '<span class="badge badge-green">Active</span>' : '<span class="badge badge-gray">Paused</span>'}
                        </td>
                        ${canEdit ? `
                          <td style="text-align:right;">
                            <div class="flex items-center justify-end gap-1">
                              <button class="btn btn-ghost btn-xs edit-tier-btn" data-tier-id="${tier.id}" title="Edit Tier">
                                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                              </button>
                              <button class="btn btn-ghost btn-xs toggle-tier-btn" data-tier-id="${tier.id}" data-active="${tier.is_active}" title="${tier.is_active ? 'Pause Tier' : 'Activate Tier'}">
                                ${tier.is_active ? '⏸' : '▶'}
                              </button>
                            </div>
                          </td>
                        ` : ''}
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>

      <!-- Gates & Operations Section -->
      <div class="card mb-6">
        <div class="card-header flex items-center justify-between">
          <div class="flex items-center gap-2">
            <h2 class="card-title">Gates & Operations</h2>
            <span class="badge badge-neutral" style="font-size:11px;">${(opsSummary?.gates || []).length} Gates</span>
          </div>
          <div class="flex gap-2">
            <a href="#/events/${eventId}/attendance" class="btn btn-secondary btn-sm" style="display:inline-flex;align-items:center;gap:5px;">
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
              Open Scanner
            </a>
            ${canEdit ? `
              <button class="btn btn-primary btn-sm" id="add-gate-btn" style="display:inline-flex;align-items:center;gap:5px;">
                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                Add Gate
              </button>
            ` : ''}
          </div>
        </div>
        <div class="card-body">
          ${(opsSummary?.gates || []).length === 0 ? `
            <div style="text-align:center;padding:var(--space-6) var(--space-4);">
              <div style="font-size:28px;margin-bottom:var(--space-2);">🚪</div>
              <div class="font-semibold" style="margin-bottom:var(--space-1);">Single Main Gate (Default)</div>
              <div class="text-sm text-muted" style="margin-bottom:var(--space-4);">Check-ins currently operate through general admission. Add dedicated gates (e.g. VIP Entrance, North Hall) to track multi-terminal entry points.</div>
              ${canEdit ? `<button class="btn btn-secondary btn-sm" id="add-first-gate-btn">+ Add Entry Gate</button>` : ''}
            </div>
          ` : `
            <div class="table-container">
              <table class="table">
                <thead>
                  <tr>
                    <th>Gate Name & Code</th>
                    <th>Location / Notes</th>
                    <th>Scans Recorded</th>
                    <th>Status</th>
                    ${canEdit ? '<th style="text-align:right;">Actions</th>' : ''}
                  </tr>
                </thead>
                <tbody>
                  ${(opsSummary?.gates || []).map(gate => `
                    <tr>
                      <td>
                        <div class="font-semibold">${gate.name}</div>
                        ${gate.code ? `<span class="badge badge-neutral" style="font-size:10px;font-family:var(--font-mono);">${gate.code}</span>` : ''}
                      </td>
                      <td class="text-sm text-muted">${gate.description || '—'}</td>
                      <td>
                        <span class="font-semibold">${formatNumber(gate.checkin_count || 0)}</span> check-ins
                      </td>
                      <td>
                        <span class="badge ${gate.is_active ? 'badge-success' : 'badge-neutral'}">
                          ${gate.is_active ? 'Active' : 'Closed'}
                        </span>
                      </td>
                      ${canEdit ? `
                        <td style="text-align:right;">
                          <div class="flex items-center justify-end gap-2">
                            <a href="#/events/${eventId}/attendance" class="btn btn-ghost btn-sm" style="font-size:11px;" title="Launch scanner at this gate">Scan Here</a>
                            <button class="btn btn-ghost btn-sm toggle-gate-btn" data-id="${gate.id}" data-active="${gate.is_active}" style="font-size:11px;">
                              ${gate.is_active ? 'Close Gate' : 'Reopen'}
                            </button>
                          </div>
                        </td>
                      ` : ''}
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>

      <!-- Event Description -->
      ${event.description ? `
        <div class="card mb-6">
          <div class="card-header"><h2 class="card-title">Description</h2></div>
          <div class="card-body">
            <p class="text-secondary" style="white-space:pre-wrap;line-height:1.7;">${event.description}</p>
          </div>
        </div>
      ` : ''}

      <!-- Registration Link -->
      ${['published', 'sales_paused'].includes(event.status) ? `
        <div class="card">
          <div class="card-header"><h2 class="card-title">Public Registration Link</h2></div>
          <div class="card-body">
            <div class="flex items-center gap-3">
              <input type="text" class="input flex-1" value="${regUrl}" readonly id="reg-link-input"
                style="font-family:var(--font-mono);font-size:12px;">
              <button class="btn btn-secondary" id="copy-reg-link">Copy</button>
              <a href="${regUrl}" target="_blank" class="btn btn-ghost" style="display:inline-flex;align-items:center;gap:5px;"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg> Open</a>
            </div>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  // Attach Ticket Tier Handlers
  function openTierModal(tier = null) {
    const isEdit = Boolean(tier);
    const modalContent = `
      <form id="tier-form" style="display:flex;flex-direction:column;gap:var(--space-4);">
        <div>
          <label class="form-label" for="tier-name">Tier Name <span class="text-danger">*</span></label>
          <input type="text" id="tier-name" class="input" placeholder="e.g. VIP All-Access, Early Bird, General" value="${tier?.name || ''}" required>
        </div>
        <div>
          <label class="form-label" for="tier-desc">Description & Perks</label>
          <input type="text" id="tier-desc" class="input" placeholder="Includes VIP seating, swag pack, and lunch" value="${tier?.description || ''}">
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3);">
          <div>
            <label class="form-label" for="tier-price">Price (${currency})</label>
            <input type="number" id="tier-price" class="input" min="0" step="any" placeholder="0 for Free" value="${tier ? (tier.price_minor / 100) : '0'}" required>
          </div>
          <div>
            <label class="form-label" for="tier-capacity">Capacity <span class="text-danger">*</span></label>
            <input type="number" id="tier-capacity" class="input" min="1" placeholder="100" value="${tier?.capacity || 100}" required>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3);">
          <div>
            <label class="form-label" for="tier-min">Min Per Order</label>
            <input type="number" id="tier-min" class="input" min="1" max="10" value="${tier?.min_per_order || 1}">
          </div>
          <div>
            <label class="form-label" for="tier-max">Max Per Order</label>
            <input type="number" id="tier-max" class="input" min="1" max="50" value="${tier?.max_per_order || 10}">
          </div>
        </div>
        <div class="flex items-center gap-2 mt-2">
          <input type="checkbox" id="tier-active" ${tier ? (tier.is_active ? 'checked' : '') : 'checked'} style="width:16px;height:16px;accent-color:var(--color-primary);">
          <label for="tier-active" class="text-sm font-medium" style="cursor:pointer;">Active for purchase & registration</label>
        </div>
      </form>
    `;

    openModal({
      title: isEdit ? `Edit Tier: ${tier.name}` : 'Add New Ticket Tier',
      content: modalContent,
      actions: [
        { label: 'Cancel', class: 'btn-secondary', closeOnClick: true },
        {
          label: isEdit ? 'Save Changes' : 'Create Tier',
          class: 'btn-primary',
          closeOnClick: false,
          onClick: async () => {
            const form = document.getElementById('tier-form');
            const name = form.querySelector('#tier-name').value.trim();
            const desc = form.querySelector('#tier-desc').value.trim();
            const price = parseFloat(form.querySelector('#tier-price').value) || 0;
            const cap = parseInt(form.querySelector('#tier-capacity').value, 10) || 0;
            const min = parseInt(form.querySelector('#tier-min').value, 10) || 1;
            const max = parseInt(form.querySelector('#tier-max').value, 10) || 10;
            const active = form.querySelector('#tier-active').checked;

            if (!name) {
              Toast.error('Please enter a tier name');
              return;
            }
            if (cap <= 0) {
              Toast.error('Please enter a valid capacity');
              return;
            }

            const payload = {
              name,
              description: desc || null,
              priceMinor: Math.round(price * 100),
              currency,
              capacity: cap,
              minPerOrder: min,
              maxPerOrder: max,
              isActive: active,
            };

            try {
              if (isEdit) {
                await TicketingService.updateTicketType(tier.id, payload);
                Toast.success('Ticket tier updated successfully!');
              } else {
                await TicketingService.createTicketType(event.id, payload);
                Toast.success('Ticket tier created successfully!');
              }
              document.querySelector('.modal-overlay')?.remove();
              document.body.style.overflow = '';
              renderEventDetail(container, session, eventId);
            } catch (err) {
              Toast.error(err.message);
            }
          },
        },
      ],
    });
  }

  container.querySelector('#add-tier-btn')?.addEventListener('click', () => openTierModal());
  container.querySelector('#add-first-tier-btn')?.addEventListener('click', () => openTierModal());

  container.querySelectorAll('.edit-tier-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tierId = btn.getAttribute('data-tier-id');
      const tier = ticketTypes.find(t => t.id === tierId);
      if (tier) openTierModal(tier);
    });
  });

  container.querySelectorAll('.toggle-tier-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tierId = btn.getAttribute('data-tier-id');
      const isActive = btn.getAttribute('data-active') === 'true';
      try {
        await TicketingService.updateTicketType(tierId, { isActive: !isActive });
        Toast.success(`Ticket tier ${!isActive ? 'activated' : 'paused'}`);
        renderEventDetail(container, session, eventId);
      } catch (err) {
        Toast.error(err.message);
      }
    });
  });

  // Publish
  container.querySelector('#publish-btn')?.addEventListener('click', async () => {
    try {
      await EventsService.publishEvent(event.id, org.id);
      Toast.success('Event published! Registration is now open.');
      renderEventDetail(container, session, eventId);
    } catch (err) { Toast.error(err.message); }
  });

  // Pause Sales
  container.querySelector('#pause-btn')?.addEventListener('click', () => {
    confirmModal({
      title: 'Pause Ticket Sales',
      message: 'This will temporarily stop new registrations and ticket sales. Existing attendees and tickets are unaffected.',
      confirmLabel: 'Pause Sales',
      confirmClass: 'btn-warning',
      onConfirm: async () => {
        try {
          await EventsService.pauseSales(event.id, org.id);
          Toast.success('Ticket sales paused.');
          renderEventDetail(container, session, eventId);
        } catch (err) { Toast.error(err.message); }
      },
    });
  });

  // Resume Sales
  container.querySelector('#resume-btn')?.addEventListener('click', async () => {
    try {
      await EventsService.resumeSales(event.id, org.id);
      Toast.success('Ticket sales resumed!');
      renderEventDetail(container, session, eventId);
    } catch (err) { Toast.error(err.message); }
  });

  // Gate Handlers
  function openGateModal() {
    openModal({
      title: 'Add Entry Gate',
      content: `
        <form id="gate-form" style="display:flex;flex-direction:column;gap:var(--space-4);">
          <div>
            <label class="form-label" for="g-name">Gate Name <span class="text-danger">*</span></label>
            <input type="text" id="g-name" class="input" placeholder="e.g. VIP Entrance, West Wing Gate" required>
          </div>
          <div>
            <label class="form-label" for="g-code">Gate Code</label>
            <input type="text" id="g-code" class="input" placeholder="e.g. GATE-VIP, GATE-1">
          </div>
          <div>
            <label class="form-label" for="g-desc">Description / Instructions</label>
            <input type="text" id="g-desc" class="input" placeholder="VIP badge verification and badge pick-up">
          </div>
          <div id="g-error" class="field-error" style="display:none;" role="alert"></div>
        </form>
      `,
      actions: [
        { label: 'Cancel', class: 'btn-secondary', closeOnClick: true },
        {
          label: 'Create Gate',
          class: 'btn-primary',
          closeOnClick: false,
          onClick: async (e) => {
            const form = document.getElementById('gate-form');
            const errEl = form.querySelector('#g-error');
            const name = form.querySelector('#g-name').value.trim();
            const code = form.querySelector('#g-code').value.trim();
            const description = form.querySelector('#g-desc').value.trim();

            if (!name) {
              errEl.textContent = 'Gate name is required.';
              errEl.style.display = 'block';
              return;
            }

            e.target.disabled = true;
            e.target.innerHTML = '<span class="loading-spinner sm"></span>';

            try {
              await AttendanceService.createGate(eventId, org.id, { name, code, description });
              closeModal();
              Toast.success(`Gate "${name}" created!`);
              renderEventDetail(container, session, eventId);
            } catch (err) {
              errEl.textContent = err.message;
              errEl.style.display = 'block';
              e.target.disabled = false;
              e.target.innerHTML = 'Create Gate';
            }
          },
        },
      ],
      size: 'md',
    });
  }

  container.querySelector('#add-gate-btn')?.addEventListener('click', openGateModal);
  container.querySelector('#add-first-gate-btn')?.addEventListener('click', openGateModal);

  // Toggle Gate Status
  container.querySelectorAll('.toggle-gate-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const gateId = btn.dataset.id;
      const currentActive = btn.dataset.active === 'true';
      btn.disabled = true;
      try {
        await AttendanceService.updateGate(gateId, org.id, { is_active: !currentActive });
        Toast.success(currentActive ? 'Gate closed' : 'Gate reopened');
        renderEventDetail(container, session, eventId);
      } catch (err) {
        Toast.error(err.message);
        btn.disabled = false;
      }
    });
  });

  // Unpublish
  container.querySelector('#unpublish-btn')?.addEventListener('click', () => {
    confirmModal({
      title: 'Unpublish Event',
      message: 'This will close registration and hide the event from the public. You can re-publish at any time.',
      confirmLabel: 'Unpublish',
      confirmClass: 'btn-danger',
      onConfirm: async () => {
        await EventsService.unpublishEvent(event.id, org.id);
        Toast.success('Event unpublished');
        renderEventDetail(container, session, eventId);
      },
    });
  });

  // Copy link
  const copyLink = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      Toast.success('Link copied to clipboard!');
    } catch {
      document.querySelector('#reg-link-input')?.select();
    }
  };

  container.querySelector('#copy-link-btn')?.addEventListener('click', () => copyLink(regUrl));
  container.querySelector('#copy-reg-link')?.addEventListener('click', () => copyLink(regUrl));
}
