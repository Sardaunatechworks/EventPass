// ============================================================
// EventPass: src/modules/attendance/attendance.js
// Advanced Check-In Operations: Multi-gate entry, offline
// queue caching, conflict reconciliation, audio feedback & scanner
// ============================================================

import { AttendanceService } from '../../services/attendance.service.js';
import { OfflineCheckinService } from '../../services/offline-checkin.service.js';
import { EventsService } from '../../services/events.service.js';
import { RegistrationsService } from '../../services/registrations.service.js';
import { DataTable } from '../../components/table.js';
import { Toast } from '../../components/toast.js';
import { openModal, closeModal } from '../../components/modal.js';
import { formatDate, formatNumber } from '../../utils/formatters.js';

let _scanner = null;
let _realtimeChannel = null;
let _networkCheckInterval = null;

export async function renderAttendance(container, session, eventId) {
  const { org, user, permissions } = session;

  if (!permissions?.can('attendance:record')) {
    container.innerHTML = `<div class="page-content"><p class="text-danger">Permission denied.</p></div>`;
    return;
  }

  container.innerHTML = `<div class="page-loading"><div class="loading-spinner"></div></div>`;

  let event, stats, gates = [];
  try {
    [event, stats, gates] = await Promise.all([
      EventsService.getEvent(eventId, org.id),
      EventsService.getEventStats(eventId),
      AttendanceService.getEventGates(eventId),
    ]);
  } catch (err) {
    container.innerHTML = `<div class="page-content"><p class="text-danger">Event not found.</p></div>`;
    return;
  }

  const attendanceCount = stats?.checked_in || 0;
  const totalRegistered = stats?.confirmed || 0;
  let activeGateId = sessionStorage.getItem(`ep_active_gate_${eventId}`) || '';

  // Get initial offline queued count
  let queuedCount = await OfflineCheckinService.getPendingQueueCount(eventId);

  container.innerHTML = `
    <div style="padding:var(--space-6);max-width:1150px;">
      <!-- Header -->
      <div class="page-header" style="flex-wrap:wrap;gap:var(--space-4);">
        <div>
          <a href="#/events/${eventId}" class="text-sm text-muted" style="text-decoration:none;display:inline-flex;align-items:center;gap:5px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            ${event.title}
          </a>
          <div class="flex items-center gap-3 mt-1">
            <h1 class="page-title" style="margin:0;">Attendance & Operations</h1>
            <span id="conn-status-badge" class="badge ${OfflineCheckinService.isOnline() ? 'badge-success' : 'badge-warning'}" style="font-size:11px;padding:3px 8px;border-radius:12px;">
              ${OfflineCheckinService.isOnline() ? '● Online' : '⚡ Offline Mode'}
            </span>
          </div>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <button class="btn btn-secondary btn-sm" id="download-cache-btn" title="Download tickets to this device for zero-connectivity scanning" style="display:inline-flex;align-items:center;gap:5px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            Cache Offline
          </button>

          <button class="btn btn-secondary btn-sm" id="sync-queue-btn" style="display:${queuedCount > 0 ? 'inline-flex' : 'none'};align-items:center;gap:5px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
            Sync Queue (<span id="queue-count-badge">${queuedCount}</span>)
          </button>

          <button class="btn btn-secondary btn-sm" id="view-conflicts-btn" style="display:none;align-items:center;gap:5px;border-color:var(--color-danger);color:var(--color-danger);">
            ⚠️ Conflicts (<span id="conflicts-count-badge">0</span>)
          </button>

          <button class="btn btn-secondary btn-sm" id="walk-in-btn">+ Walk-in</button>
          <button class="btn btn-secondary btn-sm" id="export-btn" style="display:inline-flex;align-items:center;gap:5px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            Export
          </button>
        </div>
      </div>

      <!-- Gate Selection & Device Banner -->
      <div class="card mb-5" style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:var(--radius-lg);">
        <div class="card-body" style="padding:var(--space-4) var(--space-5);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--space-3);">
          <div class="flex items-center gap-3">
            <span class="text-sm font-semibold" style="display:flex;align-items:center;gap:6px;">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18M3 10h18M5 6l7-3 7 3M4 10v11M20 10v11M8 14v7M12 14v7M16 14v7"/></svg>
              Active Gate:
            </span>
            <select id="active-gate-select" class="input" style="max-width:220px;padding:5px 10px;font-size:13px;">
              <option value="">All Gates / Main Entry</option>
              ${gates.map(g => `<option value="${g.id}" ${g.id === activeGateId ? 'selected' : ''}>${g.name} ${g.code ? `(${g.code})` : ''}</option>`).join('')}
            </select>
            ${permissions?.isAdmin ? `
              <button class="btn btn-ghost btn-sm" id="create-gate-btn" title="Add New Gate" style="font-size:12px;padding:4px 8px;">
                + Add Gate
              </button>
            ` : ''}
          </div>

          <div class="text-xs text-muted flex items-center gap-3">
            <span>Device: <strong style="font-family:var(--font-mono);">${OfflineCheckinService.getDeviceName()}</strong></span>
            <span id="manifest-info-text"></span>
          </div>
        </div>
      </div>

      <!-- Scanner & Counter Grid -->
      <div class="grid-2 gap-5 mb-6">
        <!-- Scanner Column -->
        <div class="qr-scanner-wrapper" style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:var(--radius-lg);overflow:hidden;">
          <div class="qr-scanner-header" style="padding:var(--space-4) var(--space-5);border-bottom:1px solid var(--color-border);">
            <h2 class="font-semibold text-base mb-1">Check-in Scanner</h2>
            <p class="text-xs text-muted" style="margin:0;">Supports live optical camera and high-speed offline validation</p>
          </div>

          <div style="padding:var(--space-5);">
            <div id="qr-reader" style="border-radius:8px;overflow:hidden;background:#050505;"></div>
            <div style="margin-top:var(--space-4);display:flex;gap:var(--space-3);">
              <button class="btn btn-primary flex-1" id="start-scanner-btn" style="display:inline-flex;align-items:center;justify-content:center;gap:8px;">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><circle cx="12" cy="14" r="4"/><line x1="12" y1="6" x2="12.01" y2="6"/></svg>
                Start Camera Scanner
              </button>
              <button class="btn btn-secondary" id="stop-scanner-btn" style="display:none;align-items:center;gap:6px;">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/></svg>
                Stop
              </button>
            </div>

            <!-- Dynamic Scan Feedback Notification -->
            <div id="scan-result" style="margin-top:var(--space-4);display:none;"></div>
          </div>

          <!-- Manual Lookup -->
          <div style="padding:0 var(--space-5) var(--space-5);border-top:1px solid var(--color-border);padding-top:var(--space-4);">
            <label class="form-label" style="font-size:12px;">Manual Ticket Entry / Barcode Scanner</label>
            <div class="flex gap-2 mt-2">
              <input type="text" id="manual-ticket" class="input flex-1" placeholder="TKT-20261108-ABCD12"
                style="text-transform:uppercase;font-family:var(--font-mono);font-size:14px;letter-spacing:0.5px;">
              <button class="btn btn-secondary" id="manual-checkin-btn" style="min-width:100px;">Check In</button>
            </div>
          </div>
        </div>

        <!-- Attendance Stats Column -->
        <div>
          <div class="attendance-counter mb-5" style="border-radius:var(--radius-lg);padding:var(--space-6);">
            <div class="attendance-number" id="attendance-count">${formatNumber(attendanceCount)}</div>
            <div class="attendance-label">Checked in today</div>
            <div class="text-sm text-muted mt-2">of ${formatNumber(totalRegistered)} registered</div>
          </div>

          <div class="card mb-4">
            <div class="card-body">
              <div class="flex justify-between mb-2">
                <span class="text-sm text-muted">Attendance rate</span>
                <span class="font-semibold">${stats?.attendance_rate || 0}%</span>
              </div>
              <div style="height:8px;background:var(--color-surface-2);border-radius:4px;overflow:hidden;">
                <div style="height:100%;width:${Math.min(stats?.attendance_rate || 0, 100)}%;background:var(--color-success);border-radius:4px;transition:width 0.5s;"></div>
              </div>
            </div>
          </div>

          <!-- Operations Checklist Card -->
          <div class="card">
            <div class="card-header" style="padding:var(--space-3) var(--space-4);"><h3 class="card-title text-sm">Gate Operational Tips</h3></div>
            <div class="card-body" style="padding:var(--space-4);font-size:12px;line-height:1.6;color:var(--color-text-secondary);">
              <ul style="padding-left:18px;margin:0;">
                <li>Click <strong>Cache Offline</strong> before gates open to ensure check-in works seamlessly through connectivity drops.</li>
                <li>Device will automatically queue scans if the venue internet fluctuates.</li>
                <li>When reconnected, click <strong>Sync Queue</strong> to push offline scans and reconcile timestamps.</li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      <!-- Attendance Table -->
      <div id="attendance-table"></div>
    </div>
  `;

  // Update cached manifest status label
  async function refreshManifestStatus() {
    const meta = await OfflineCheckinService.getManifestMetadata(eventId);
    const metaEl = container.querySelector('#manifest-info-text');
    if (metaEl) {
      if (meta) {
        metaEl.innerHTML = `Offline Cache: <strong>${meta.ticket_count} tickets</strong> (Updated ${new Date(meta.synced_at).toLocaleTimeString()})`;
      } else {
        metaEl.innerHTML = `Offline Cache: <span class="text-muted">Not downloaded</span>`;
      }
    }
  }
  refreshManifestStatus();

  // Gate Selector Change
  const gateSelect = container.querySelector('#active-gate-select');
  gateSelect.addEventListener('change', (e) => {
    activeGateId = e.target.value;
    sessionStorage.setItem(`ep_active_gate_${eventId}`, activeGateId);
  });

  // Create Gate Handler
  const createGateBtn = container.querySelector('#create-gate-btn');
  if (createGateBtn) {
    createGateBtn.addEventListener('click', () => {
      openModal({
        title: 'Add Entry Gate',
        content: `
          <form id="new-gate-form" style="display:flex;flex-direction:column;gap:var(--space-4);">
            <div>
              <label class="form-label">Gate Name <span class="text-danger">*</span></label>
              <input type="text" id="gate-name" class="input" placeholder="e.g. VIP Entrance, North Gate" required>
            </div>
            <div>
              <label class="form-label">Gate Code</label>
              <input type="text" id="gate-code" class="input" placeholder="e.g. GATE-VIP, GATE-A">
            </div>
            <div>
              <label class="form-label">Description / Location Notes</label>
              <input type="text" id="gate-desc" class="input" placeholder="Ground floor entrance near lobby">
            </div>
            <div id="gate-error" class="field-error" style="display:none;" role="alert"></div>
          </form>
        `,
        actions: [
          { label: 'Cancel', class: 'btn-secondary', closeOnClick: true },
          {
            label: 'Create Gate',
            class: 'btn-primary',
            closeOnClick: false,
            onClick: async (e) => {
              const name = document.getElementById('gate-name')?.value.trim();
              const code = document.getElementById('gate-code')?.value.trim();
              const description = document.getElementById('gate-desc')?.value.trim();
              const errEl = document.getElementById('gate-error');

              if (!name) {
                errEl.textContent = 'Please provide a gate name';
                errEl.style.display = 'block';
                return;
              }

              e.target.disabled = true;
              e.target.innerHTML = '<span class="loading-spinner sm"></span>';

              try {
                const newGate = await AttendanceService.createGate(eventId, org.id, { name, code, description });
                closeModal();
                Toast.success(`Gate "${newGate.name}" created!`);

                // Append to selector
                const opt = document.createElement('option');
                opt.value = newGate.id;
                opt.textContent = `${newGate.name} ${newGate.code ? `(${newGate.code})` : ''}`;
                opt.selected = true;
                gateSelect.appendChild(opt);
                activeGateId = newGate.id;
                sessionStorage.setItem(`ep_active_gate_${eventId}`, activeGateId);
              } catch (err) {
                errEl.textContent = err.message;
                errEl.style.display = 'block';
                e.target.disabled = false;
                e.target.innerHTML = 'Create Gate';
              }
            },
          },
        ],
      });
    });
  }

  // Network status listener
  function updateNetworkPill() {
    const isOnline = OfflineCheckinService.isOnline();
    const pill = container.querySelector('#conn-status-badge');
    if (pill) {
      pill.className = `badge ${isOnline ? 'badge-success' : 'badge-warning'}`;
      pill.textContent = isOnline ? '● Online' : '⚡ Offline Mode';
    }
  }

  window.addEventListener('online', updateNetworkPill);
  window.addEventListener('offline', updateNetworkPill);

  // Download Offline Cache button
  const downloadCacheBtn = container.querySelector('#download-cache-btn');
  downloadCacheBtn.addEventListener('click', async () => {
    downloadCacheBtn.disabled = true;
    downloadCacheBtn.innerHTML = '<span class="loading-spinner sm"></span> Caching...';

    try {
      const res = await OfflineCheckinService.downloadEventManifest(eventId);
      Toast.success(`Downloaded ${res.count} tickets for offline verification!`);
      await refreshManifestStatus();
    } catch (err) {
      Toast.error(`Manifest cache failed: ${err.message}`);
    } finally {
      downloadCacheBtn.disabled = false;
      downloadCacheBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        Cache Offline
      `;
    }
  });

  // Sync Queue button
  const syncBtn = container.querySelector('#sync-queue-btn');
  const queueBadge = container.querySelector('#queue-count-badge');
  const conflictsBtn = container.querySelector('#view-conflicts-btn');
  const conflictsBadge = container.querySelector('#conflicts-count-badge');

  async function updateQueueUI() {
    queuedCount = await OfflineCheckinService.getPendingQueueCount(eventId);
    if (queueBadge) queueBadge.textContent = queuedCount;
    if (syncBtn) syncBtn.style.display = queuedCount > 0 ? 'inline-flex' : 'none';

    // Check for conflicts
    const allScans = await OfflineCheckinService.getQueuedScans(eventId);
    const conflicts = allScans.filter(s => s.status === 'conflict');
    if (conflictsBtn && conflictsBadge) {
      conflictsBadge.textContent = conflicts.length;
      conflictsBtn.style.display = conflicts.length > 0 ? 'inline-flex' : 'none';
    }
  }

  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    syncBtn.innerHTML = '<span class="loading-spinner sm"></span> Syncing...';

    try {
      const res = await OfflineCheckinService.syncQueueToServer(eventId, activeGateId);
      if (res.conflicts > 0) {
        Toast.warning(`Synced ${res.synced} tickets. Detected ${res.conflicts} conflicts.`, 'Batch Reconciled');
      } else {
        Toast.success(`Successfully synchronized ${res.synced} tickets!`, 'Sync Complete');
      }
      await updateQueueUI();
      attendanceTable.refresh();
      updateAttendanceCount(container);
    } catch (err) {
      Toast.error(err.message, 'Sync Error');
    } finally {
      syncBtn.disabled = false;
      syncBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        Sync Queue (<span id="queue-count-badge">${queuedCount}</span>)
      `;
    }
  });

  // Conflicts modal
  conflictsBtn.addEventListener('click', async () => {
    const allScans = await OfflineCheckinService.getQueuedScans(eventId);
    const conflicts = allScans.filter(s => s.status === 'conflict');

    openModal({
      title: 'Offline Sync Conflicts & Reconciliations',
      content: `
        <p class="text-sm text-muted mb-4">The following scans were accepted offline on this device, but were already checked in on another terminal.</p>
        <div style="max-height:350px;overflow-y:auto;display:flex;flex-direction:column;gap:var(--space-3);">
          ${conflicts.map(c => `
            <div style="padding:var(--space-3) var(--space-4);background:var(--color-surface-2);border-left:4px solid var(--color-danger);border-radius:4px;">
              <div class="flex justify-between items-center mb-1">
                <span class="font-mono text-xs font-bold">${c.ticket_number}</span>
                <span class="text-xs text-muted">${new Date(c.scanned_at).toLocaleTimeString()}</span>
              </div>
              <div class="text-sm font-semibold">${c.participant_name || 'Attendee'}</div>
              <div class="text-xs text-danger mt-1">${c.error_message || 'Duplicate scan detected across terminals.'}</div>
            </div>
          `).join('')}
        </div>
      `,
      actions: [
        { label: 'Close', class: 'btn-secondary', closeOnClick: true },
        {
          label: 'Dismiss All Conflicts',
          class: 'btn-danger',
          closeOnClick: true,
          onClick: async () => {
            await OfflineCheckinService.clearCompletedQueue(eventId);
            await updateQueueUI();
            Toast.info('Conflicts dismissed.');
          },
        },
      ],
      size: 'md',
    });
  });

  // Scanner Controls
  const startBtn = container.querySelector('#start-scanner-btn');
  const stopBtn = container.querySelector('#stop-scanner-btn');
  const scanResult = container.querySelector('#scan-result');

  startBtn.addEventListener('click', async () => {
    if (typeof Html5Qrcode === 'undefined') {
      Toast.error('QR scanner library not loaded. Check connection.');
      return;
    }

    try {
      _scanner = new Html5Qrcode('qr-reader');
      await _scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 250, height: 250 } },
        async (qrData) => {
          await processCheckIn(qrData, 'qr');
        },
        () => {}
      );
      startBtn.style.display = 'none';
      stopBtn.style.display = 'inline-flex';
    } catch (err) {
      Toast.error('Camera access denied or unavailable. Use manual ticket entry.', 'Scanner Error');
    }
  });

  stopBtn.addEventListener('click', async () => {
    await stopScanner();
    startBtn.style.display = 'inline-flex';
    stopBtn.style.display = 'none';
  });

  // Manual Check-in
  const manualInput = container.querySelector('#manual-ticket');
  const manualBtn = container.querySelector('#manual-checkin-btn');

  async function handleManualSubmit() {
    const ticketNumber = manualInput.value.trim().toUpperCase();
    if (!ticketNumber) return;
    await processCheckIn(ticketNumber, 'manual');
    manualInput.value = '';
  }

  manualBtn.addEventListener('click', handleManualSubmit);
  manualInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleManualSubmit();
  });

  // Core Check-in Processor with Offline Support
  async function processCheckIn(rawCode, method) {
    let cleanTicket = rawCode;
    try {
      const decoded = atob(rawCode.replace(/\n/g, ''));
      const parsed = JSON.parse(decoded);
      if (parsed.tc) cleanTicket = parsed.tc;
    } catch {
      // Plain code
    }

    const isOnline = OfflineCheckinService.isOnline();

    if (!isOnline) {
      // Direct Offline check-in
      const res = await OfflineCheckinService.checkInOffline(cleanTicket, eventId, activeGateId, method);
      displayScanResult(scanResult, res);
      await updateQueueUI();
      return;
    }

    // Try online check-in first
    try {
      const res = await AttendanceService.checkInByTicket(cleanTicket, eventId, {
        method,
        gateId: activeGateId || null,
        deviceIdentifier: OfflineCheckinService.getDeviceId(),
      });

      if (res.success) {
        OfflineCheckinService.playAudioAlert('success');
      } else if (res.error === 'ALREADY_CHECKED_IN') {
        OfflineCheckinService.playAudioAlert('warning');
      } else {
        OfflineCheckinService.playAudioAlert('error');
      }

      displayScanResult(scanResult, res);

      if (res.success) {
        updateAttendanceCount(container);
        attendanceTable.refresh();
      }
    } catch (err) {
      // If server or network error occurs, seamlessly fallback to offline check-in queue
      try {
        const offRes = await OfflineCheckinService.checkInOffline(cleanTicket, eventId, activeGateId, method);
        displayScanResult(scanResult, {
          ...offRes,
          message: 'Saved to local offline queue (network fallback)',
        });
        await updateQueueUI();
      } catch (offErr) {
        displayScanResult(scanResult, {
          success: false,
          error: 'CHECKIN_FAILED',
          message: err.message,
        });
      }
    }
  }

  // Walk-in Registration
  container.querySelector('#walk-in-btn').addEventListener('click', () => {
    showWalkInModal(eventId, org, user, () => {
      updateAttendanceCount(container);
      attendanceTable.refresh();
    });
  });

  // Export
  container.querySelector('#export-btn').addEventListener('click', async () => {
    try {
      const rows = await AttendanceService.exportAttendance(eventId, org.id);
      downloadCSV(rows, `attendance_${event.title}_${formatDate(new Date(), 'iso')}.csv`);
    } catch (err) {
      Toast.error(err.message);
    }
  });

  // Real-time subscription for live attendance updates
  _realtimeChannel = AttendanceService.subscribeToAttendance(eventId, () => {
    updateAttendanceCount(container);
    attendanceTable.refresh();
  });

  // Attendance Data Table
  const attendanceTable = new DataTable(container.querySelector('#attendance-table'), {
    columns: [
      {
        label: 'Participant',
        render: (row) => `
          <div>
            <div class="font-medium">${row.participants?.first_name || ''} ${row.participants?.last_name || ''}</div>
            <div class="text-xs text-muted">${row.participants?.email || ''}</div>
          </div>
        `,
      },
      {
        key: 'registrations',
        label: 'Ticket',
        render: (row) => `<span class="text-mono text-xs font-semibold">${row.registrations?.ticket_number || '—'}</span>`,
        width: '160px',
      },
      {
        key: 'event_gates',
        label: 'Gate',
        render: (row) => row.event_gates?.name ? `<span class="badge badge-neutral" style="font-size:11px;">${row.event_gates.name}</span>` : '<span class="text-xs text-muted">Main Entry</span>',
        width: '130px',
      },
      {
        key: 'checked_in_at',
        label: 'Checked In',
        type: 'datetime',
        sortKey: 'checked_in_at',
        width: '150px',
      },
      {
        key: 'check_in_method',
        label: 'Method',
        type: 'badge',
        badgeConfig: (v) => ({
          qr: { label: 'QR Scan', class: 'badge-green' },
          manual: { label: 'Manual', class: 'badge-blue' },
          'walk-in': { label: 'Walk-in', class: 'badge-purple' },
        }[v] || { label: v, class: 'badge-gray' }),
        width: '100px',
      },
      {
        key: 'sync_status',
        label: 'Sync Status',
        render: (row) => {
          if (row.sync_status === 'offline_synced') {
            return `<span class="badge badge-warning" style="font-size:10px;">Offline Synced</span>`;
          }
          return `<span class="badge badge-success" style="font-size:10px;">Live</span>`;
        },
        width: '110px',
      },
    ],
    fetchData: async (params) => {
      const result = await AttendanceService.listAttendance(eventId, org.id, {
        page: params.page,
        pageSize: params.pageSize,
      });
      return { data: result.attendance, total: result.total };
    },
    emptyTitle: 'No check-ins yet',
    emptyText: 'Use the QR scanner or enter a ticket number to check in participants.',
    emptyIcon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    searchable: false,
    actions: permissions?.isAdmin ? [{
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
      label: 'Remove',
      onClick: async (row) => {
        try {
          await AttendanceService.removeCheckIn(row.id, org.id);
          Toast.success('Check-in record removed');
          attendanceTable.refresh();
          updateAttendanceCount(container);
        } catch (err) {
          Toast.error(err.message);
        }
      },
    }] : [],
  });

  await attendanceTable.render();

  // Clean up on navigate away
  window.addEventListener('hashchange', () => {
    stopScanner();
    window.removeEventListener('online', updateNetworkPill);
    window.removeEventListener('offline', updateNetworkPill);
    if (_realtimeChannel) {
      _realtimeChannel.unsubscribe();
      _realtimeChannel = null;
    }
  }, { once: true });
}

function displayScanResult(container, result) {
  container.style.display = 'block';

  let icon, type, title, detail, badge = '';

  if (result.success) {
    if (result.offline) {
      icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>';
      type = 'warning';
      title = result.participant_name || 'Ticket Validated';
      badge = `<span class="badge badge-warning" style="margin-left:8px;font-size:11px;">Queued Offline</span>`;
      detail = `${result.tier_name ? `Tier: ${result.tier_name} • ` : ''}Stored locally on device`;
    } else {
      icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
      type = 'success';
      title = result.participant_name || 'Valid Ticket';
      badge = `<span class="badge badge-success" style="margin-left:8px;font-size:11px;">Checked In</span>`;
      detail = `${result.tier_name ? `Tier: <strong>${result.tier_name}</strong> • ` : ''}${result.gate_name ? `Gate: ${result.gate_name} • ` : ''}${new Date(result.checked_in_at).toLocaleTimeString()}`;
    }
  } else if (result.error === 'ALREADY_CHECKED_IN' || result.error === 'ALREADY_SCANNED_LOCALLY') {
    icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
    type = 'warning';
    title = result.participant_name || 'Already Checked In';
    badge = `<span class="badge badge-danger" style="margin-left:8px;font-size:11px;">Duplicate</span>`;
    detail = result.message || 'Ticket was previously checked in';
    if (result.checked_in_at) {
      detail += ` at ${new Date(result.checked_in_at).toLocaleTimeString()}`;
    }
  } else {
    icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
    type = 'error';
    title = result.error || 'Access Denied';
    badge = `<span class="badge badge-danger" style="margin-left:8px;font-size:11px;">Rejected</span>`;
    detail = result.message || 'Ticket verification failed';
  }

  container.innerHTML = `
    <div class="qr-result ${type}" style="border-radius:var(--radius-md);box-shadow:var(--shadow-sm);padding:var(--space-4);">
      <div class="qr-result-icon">${icon}</div>
      <div style="flex:1;">
        <div class="flex items-center">
          <div class="qr-result-name font-bold" style="font-size:15px;">${title}</div>
          ${badge}
        </div>
        <div class="qr-result-detail text-sm mt-1">${detail}</div>
      </div>
    </div>
  `;

  // Auto-clear after 6 seconds
  setTimeout(() => {
    if (container) container.style.display = 'none';
  }, 6000);
}

async function updateAttendanceCount(scope) {
  const countEl = (scope || document).querySelector('#attendance-count');
  if (!countEl) return;
  const eventId = window.location.hash.match(/events\/([^/]+)\/attendance/)?.[1];
  if (!eventId) return;
  try {
    const count = await AttendanceService.getAttendanceCount(eventId);
    countEl.textContent = formatNumber(count);
  } catch {
    // ignore
  }
}

async function stopScanner() {
  if (_scanner) {
    try { await _scanner.stop(); } catch {}
    _scanner = null;
  }
}

function showWalkInModal(eventId, org, user, onSuccess) {
  openModal({
    title: 'Walk-in Registration',
    content: `
      <form id="walk-in-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="wi-email">Email *</label>
          <input type="email" id="wi-email" name="email" class="input" placeholder="attendee@email.com" required>
        </div>
        <div class="grid-2">
          <div class="form-group">
            <label class="form-label" for="wi-first">First Name *</label>
            <input type="text" id="wi-first" name="first_name" class="input" required>
          </div>
          <div class="form-group">
            <label class="form-label" for="wi-last">Last Name *</label>
            <input type="text" id="wi-last" name="last_name" class="input" required>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="wi-phone">Phone (optional)</label>
          <input type="tel" id="wi-phone" name="phone" class="input" placeholder="+234...">
        </div>
        <div id="wi-error" class="field-error" style="display:none;" role="alert"></div>
      </form>
    `,
    actions: [
      { label: 'Cancel', class: 'btn-secondary', closeOnClick: true },
      {
        label: 'Register & Check In',
        class: 'btn btn-primary',
        closeOnClick: false,
        onClick: async (e) => {
          const form = document.getElementById('walk-in-form');
          const errEl = form.querySelector('#wi-error');
          errEl.style.display = 'none';

          const data = {
            email: form.email.value.trim(),
            first_name: form.first_name.value.trim(),
            last_name: form.last_name.value.trim(),
            phone: form.phone.value.trim() || null,
          };

          if (!data.email || !data.first_name || !data.last_name) {
            errEl.textContent = 'Please fill in all required fields.';
            errEl.style.display = 'block';
            return;
          }

          const btn = e.target;
          btn.disabled = true;
          btn.innerHTML = '<span class="loading-spinner sm"></span>';

          try {
            await RegistrationsService.walkInRegistration(eventId, org.id, user.id, data);
            closeModal();
            Toast.success(`${data.first_name} registered and checked in!`);
            if (onSuccess) onSuccess();
          } catch (err) {
            errEl.textContent = err.message;
            errEl.style.display = 'block';
            btn.disabled = false;
            btn.innerHTML = 'Register & Check In';
          }
        },
      },
    ],
    size: 'md',
  });
}

function downloadCSV(rows, filename) {
  const headers = ['First Name', 'Last Name', 'Email', 'Phone', 'Ticket Number', 'Gate', 'Checked In At', 'Method', 'Sync Status'];
  const csv = [
    headers.join(','),
    ...rows.map(r => [
      r.participants?.first_name,
      r.participants?.last_name,
      r.participants?.email,
      r.participants?.phone,
      r.registrations?.ticket_number,
      r.event_gates?.name || 'Main Entry',
      r.checked_in_at ? new Date(r.checked_in_at).toISOString() : '',
      r.check_in_method,
      r.sync_status || 'online',
    ].map(v => `"${(v || '').replace(/"/g, '""')}"`).join(',')),
  ].join('\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
