// ============================================================
// EventPass: src/modules/admin/admin.js
// Platform Super Admin Dashboard — tabbed layout, KPIs, Chart.js, Orgs, Audit Logs
// ============================================================
import { AdminService } from '../../services/admin.service.js';
import { FeatureService } from '../../services/features.service.js';
import { CountryService } from '../../services/countries.service.js';
import { DataTable } from '../../components/table.js';
import { Toast } from '../../components/toast.js';
import { openModal, confirmModal } from '../../components/modal.js';
import { icon } from '../../utils/icons.js';
import { formatNumber, formatDate } from '../../utils/formatters.js';

let chartInstance = null;
let cachedOrgs = null;
let cachedLogs = null;
let cachedFeatures = null;
let cachedCountries = null;

/**
 * Load Chart.js dynamically from CDN.
 */
async function loadChartJS() {
  if (window.Chart) return window.Chart;
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
    script.onload = () => resolve(window.Chart);
    script.onerror = () => reject(new Error('Failed to load Chart.js library'));
    document.head.appendChild(script);
  });
}

export async function renderAdmin(container, session) {
  // Reset local cache on each mount
  cachedOrgs = null;
  cachedLogs = null;
  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }

  container.innerHTML = `
    <style>
      .admin-container {
        padding: var(--space-6);
        max-width: 1200px;
        margin: 0 auto;
      }
      .admin-tabs {
        display: flex;
        gap: var(--space-2);
        border-bottom: 1px solid var(--color-border);
        margin-bottom: var(--space-6);
      }
      .admin-tab-btn {
        padding: var(--space-3) var(--space-4);
        font-weight: 500;
        font-size: 14px;
        color: var(--color-text-3);
        background: transparent;
        border: none;
        border-bottom: 2px solid transparent;
        cursor: pointer;
        transition: all 0.2s;
        display: flex;
        align-items: center;
        gap: var(--space-2);
      }
      .admin-tab-btn:hover {
        color: var(--color-text);
        border-bottom-color: var(--color-border);
      }
      .admin-tab-btn.active {
        color: var(--color-primary);
        border-bottom-color: var(--color-primary);
        font-weight: 600;
      }
      .admin-panel {
        display: none;
      }
      .admin-panel.active {
        display: block;
        animation: adminFadeIn 0.3s ease;
      }
      @keyframes adminFadeIn {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: translateY(0); }
      }

      /* KPI Cards styling */
      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: var(--space-5);
        margin-bottom: var(--space-6);
      }
      .kpi-card {
        background: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-lg);
        padding: var(--space-5);
        box-shadow: var(--shadow-xs);
        transition: transform 0.2s, box-shadow 0.2s;
        position: relative;
        overflow: hidden;
      }
      .kpi-card::after {
        content: '';
        position: absolute;
        top: 0; left: 0; right: 0; height: 3px;
        background: transparent;
      }
      .kpi-card.kpi-orgs::after { background: var(--color-primary); }
      .kpi-card.kpi-events::after { background: var(--color-info); }
      .kpi-card.kpi-regs::after { background: var(--color-warning); }
      .kpi-card.kpi-certs::after { background: #7C3AED; }

      .kpi-card:hover {
        transform: translateY(-2px);
        box-shadow: var(--shadow-sm);
      }
      .kpi-icon-box {
        width: 40px;
        height: 40px;
        border-radius: var(--radius-md);
        display: flex;
        align-items: center;
        justify-content: center;
        margin-bottom: var(--space-4);
      }
      .kpi-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--color-text-3);
        text-transform: uppercase;
        letter-spacing: 0.5px;
        margin-bottom: var(--space-1);
      }
      .kpi-value {
        font-size: 28px;
        font-weight: 800;
        color: var(--color-text);
        line-height: 1.1;
      }
      .badge-action-btn {
        cursor: pointer;
        border: none;
        background: transparent;
        padding: 0;
        display: inline-flex;
      }
      .badge-action-btn:hover {
        opacity: 0.8;
      }

      /* Features & Country Styles */
      .feature-cat-badge {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        padding: 2px 8px;
        border-radius: 9999px;
      }
      .cat-core { background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; }
      .cat-discovery { background: #dbeafe; color: #1e40af; border: 1px solid #bfdbfe; }
      .cat-operations { background: #ccfbf1; color: #0f766e; border: 1px solid #99f6e4; }
      .cat-growth { background: #ede9fe; color: #6d28d9; border: 1px solid #ddd6fe; }
      .cat-finance { background: #fef3c7; color: #92400e; border: 1px solid #fde68a; }
    </style>

    <div class="admin-container">
      <div class="page-header" style="margin-bottom:var(--space-6);">
        <div>
          <h1 class="page-title">Super Admin Dashboard</h1>
          <p class="page-subtitle">Oversee all organizations, platform statistics, and global activities.</p>
        </div>
      </div>

      <!-- Navigation Tabs -->
      <div class="admin-tabs" role="tablist">
        <button class="admin-tab-btn active" data-tab="dashboard" role="tab" aria-selected="true">
          ${icon('dashboard')}
          <span>Dashboard</span>
        </button>
        <button class="admin-tab-btn" data-tab="features" role="tab" aria-selected="false">
          ${icon('settings')}
          <span>Feature Flags</span>
        </button>
        <button class="admin-tab-btn" data-tab="countries" role="tab" aria-selected="false">
          ${icon('globe')}
          <span>Countries</span>
        </button>
        <button class="admin-tab-btn" data-tab="organizations" role="tab" aria-selected="false">
          ${icon('building')}
          <span>Organizations</span>
        </button>
        <button class="admin-tab-btn" data-tab="logs" role="tab" aria-selected="false">
          ${icon('reports')}
          <span>System Logs</span>
        </button>
      </div>

      <!-- Tab Panels -->
      <!-- 1. Dashboard Tab -->
      <div class="admin-panel active" id="panel-dashboard" role="tabpanel">
        <!-- KPI Cards Grid -->
        <div class="kpi-grid">
          <div class="kpi-card kpi-orgs">
            <div class="kpi-icon-box" style="background:rgba(22, 163, 74, 0.08);color:var(--color-primary);">
              ${icon('building')}
            </div>
            <div class="kpi-label">Total Organizations</div>
            <div class="kpi-value" id="kpi-orgs">-</div>
          </div>
          <div class="kpi-card kpi-events">
            <div class="kpi-icon-box" style="background:rgba(37, 99, 235, 0.08);color:var(--color-info);">
              ${icon('calendar')}
            </div>
            <div class="kpi-label">Total Events</div>
            <div class="kpi-value" id="kpi-events">-</div>
          </div>
          <div class="kpi-card kpi-regs">
            <div class="kpi-icon-box" style="background:rgba(217, 119, 6, 0.08);color:var(--color-warning);">
              ${icon('user')}
            </div>
            <div class="kpi-label">Total Registrations</div>
            <div class="kpi-value" id="kpi-regs">-</div>
          </div>
          <div class="kpi-card kpi-certs">
            <div class="kpi-icon-box" style="background:rgba(124, 58, 237, 0.08);color:#7C3AED;">
              ${icon('certificate')}
            </div>
            <div class="kpi-label">Issued Certificates</div>
            <div class="kpi-value" id="kpi-certs">-</div>
          </div>
        </div>

        <!-- Chart Card -->
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Top Organizations by Scale</h2>
          </div>
          <div class="card-body">
            <div style="position:relative;height:320px;width:100%;">
              <canvas id="admin-analytics-chart"></canvas>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. Feature Flags Tab -->
      <div class="admin-panel" id="panel-features" role="tabpanel">
        <div id="features-panel-container"></div>
      </div>

      <!-- 3. Countries Tab -->
      <div class="admin-panel" id="panel-countries" role="tabpanel">
        <div id="countries-panel-container"></div>
      </div>

      <!-- 4. Organizations Tab -->
      <div class="admin-panel" id="panel-organizations" role="tabpanel">
        <div id="organizations-table-container"></div>
      </div>

      <!-- 5. Logs Tab -->
      <div class="admin-panel" id="panel-logs" role="tabpanel">
        <div id="logs-table-container"></div>
      </div>
    </div>
  `;

  // Bind tabs navigation
  const tabButtons = container.querySelectorAll('.admin-tab-btn');
  const tabPanels = container.querySelectorAll('.admin-panel');

  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.dataset.tab;
      
      tabButtons.forEach(b => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
      });

      tabPanels.forEach(p => {
        const isTarget = p.id === `panel-${tabId}`;
        p.classList.toggle('active', isTarget);
        
        // Render chart when dashboard panel is active and Chart.js is ready
        if (isTarget && tabId === 'dashboard') {
          updateChartData();
        }
      });
    });
  });

  // Initialize and load the dashboards/tables
  await initDashboard(container);
}

async function initDashboard(container) {
  try {
    // 1. Fetch KPI stats
    const stats = await AdminService.getStats();
    if (stats) {
      container.querySelector('#kpi-orgs').textContent = formatNumber(stats.total_organizations);
      container.querySelector('#kpi-events').textContent = formatNumber(stats.total_events);
      container.querySelector('#kpi-regs').textContent = formatNumber(stats.total_registrations);
      container.querySelector('#kpi-certs').textContent = formatNumber(stats.total_certificates);
    }
  } catch (err) {
    console.error('[Admin] KPI loading failed:', err);
    Toast.error('Failed to load platform stats.');
  }

  // 2. Fetch and render data tables & panels
  renderOrgsTable(container.querySelector('#organizations-table-container'));
  renderLogsTable(container.querySelector('#logs-table-container'));
  renderFeaturesPanel(container.querySelector('#features-panel-container'));
  renderCountriesPanel(container.querySelector('#countries-panel-container'));

  // 3. Render chart
  updateChartData();
}

async function updateChartData() {
  try {
    await loadChartJS();
    
    // Fetch organizations if not cached
    if (!cachedOrgs) {
      cachedOrgs = await AdminService.listOrganizations();
    }

    const canvas = document.getElementById('admin-analytics-chart');
    if (!canvas) return;

    const ctx = canvas.getContext('2d');

    // Destroy existing chart if it exists
    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }

    // Sort by events_count desc and take top 8
    const sortedOrgs = [...cachedOrgs]
      .sort((a, b) => (b.events_count || 0) - (a.events_count || 0))
      .slice(0, 8);

    if (sortedOrgs.length === 0) {
      ctx.font = '14px Inter, sans-serif';
      ctx.fillStyle = '#6B7280';
      ctx.textAlign = 'center';
      ctx.fillText('No data available to display.', canvas.width / 2, canvas.height / 2);
      return;
    }

    chartInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: sortedOrgs.map(o => o.name.length > 18 ? o.name.substring(0, 15) + '...' : o.name),
        datasets: [
          {
            label: 'Events Created',
            data: sortedOrgs.map(o => o.events_count || 0),
            backgroundColor: 'rgba(22, 163, 74, 0.75)',
            borderColor: '#16A34A',
            borderWidth: 1.5,
            borderRadius: 6,
          },
          {
            label: 'Staff Members',
            data: sortedOrgs.map(o => o.members_count || 0),
            backgroundColor: 'rgba(37, 99, 235, 0.75)',
            borderColor: '#2563EB',
            borderWidth: 1.5,
            borderRadius: 6,
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'top',
            labels: {
              boxWidth: 12,
              font: { family: 'Inter, sans-serif', size: 12, weight: 500 }
            }
          },
          tooltip: {
            padding: 10,
            cornerRadius: 8,
            titleFont: { family: 'Inter, sans-serif', weight: 700 },
            bodyFont: { family: 'Inter, sans-serif' }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { font: { family: 'Inter, sans-serif', size: 11 } }
          },
          y: {
            beginAtZero: true,
            grid: { color: '#E2EDE9' },
            ticks: {
              stepSize: 1,
              font: { family: 'Inter, sans-serif', size: 11 }
            }
          }
        }
      }
    });
  } catch (err) {
    console.error('[Admin] Chart rendering failed:', err);
  }
}

function renderOrgsTable(container) {
  const table = new DataTable(container, {
    columns: [
      {
        label: 'Organization',
        key: 'name',
        sortKey: 'name',
        render: (row) => {
          const initials = row.name.split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase();
          return `
            <div style="display:flex;align-items:center;gap:12px;">
              <div class="avatar" style="width:36px;height:36px;border-radius:8px;font-size:11px;background:var(--color-primary-bg);color:var(--color-primary);border:1px solid var(--color-primary-border);font-weight:700;">${initials}</div>
              <div>
                <div class="font-medium" style="color:var(--color-text);">${row.name}</div>
                <div style="font-size:12px;color:var(--color-text-3);">${row.slug} &bull; ${row.email || 'No owner email'}</div>
              </div>
            </div>
          `;
        }
      },
      {
        label: 'Created At',
        key: 'created_at',
        sortKey: 'created_at',
        type: 'date'
      },
      {
        label: 'Events Count',
        key: 'events_count',
        sortKey: 'events_count',
        render: (row) => `<span style="font-weight:600;color:var(--color-text);">${row.events_count || 0}</span>`
      },
      {
        label: 'Active Staff',
        key: 'members_count',
        sortKey: 'members_count',
        render: (row) => `<span>${row.members_count || 0}</span>`
      },
      {
        label: 'Status',
        key: 'is_active',
        type: 'badge',
        badgeConfig: (isActive) => isActive
          ? { label: 'Active', class: 'badge-green' }
          : { label: 'Suspended', class: 'badge-red' }
      }
    ],
    fetchData: async (params) => {
      if (!cachedOrgs) {
        cachedOrgs = await AdminService.listOrganizations();
      }

      let filtered = [...cachedOrgs];

      // Local search filtering
      if (params.search) {
        const query = params.search.toLowerCase();
        filtered = filtered.filter(org =>
          org.name.toLowerCase().includes(query) ||
          org.slug.toLowerCase().includes(query) ||
          (org.email && org.email.toLowerCase().includes(query))
        );
      }

      // Local sorting
      if (params.sortBy) {
        filtered.sort((a, b) => {
          let valA = a[params.sortBy];
          let valB = b[params.sortBy];
          
          if (typeof valA === 'string') {
            return params.sortAsc
              ? valA.localeCompare(valB)
              : valB.localeCompare(valA);
          }
          return params.sortAsc ? (valA - valB) : (valB - valA);
        });
      }

      // Paginate
      const start = (params.page - 1) * params.pageSize;
      const end = start + params.pageSize;

      return {
        data: filtered.slice(start, end),
        total: filtered.length
      };
    },
    actions: [
      {
        label: 'Suspend Organization',
        icon: icon('xCircle', 'text-danger'),
        hidden: (row) => !row.is_active,
        onClick: async (row) => {
          if (confirm(`Are you sure you want to suspend "${row.name}"? Members of this organization will not be able to log in.`)) {
            try {
              await AdminService.toggleOrgActive(row.id, false);
              Toast.success(`Suspended "${row.name}" successfully.`);
              cachedOrgs = null; // force reload org list
              await table.refresh();
              updateChartData(); // refresh analytics chart
            } catch (err) {
              Toast.error(err.message || 'Failed to suspend organization.');
            }
          }
        }
      },
      {
        label: 'Activate Organization',
        icon: icon('checkCircle', 'text-success'),
        hidden: (row) => row.is_active,
        onClick: async (row) => {
          try {
            await AdminService.toggleOrgActive(row.id, true);
            Toast.success(`Activated "${row.name}" successfully.`);
            cachedOrgs = null; // force reload org list
            await table.refresh();
            updateChartData(); // refresh analytics chart
          } catch (err) {
            Toast.error(err.message || 'Failed to activate organization.');
          }
        }
      }
    ],
    searchable: true,
    emptyTitle: 'No organizations found',
    emptyText: 'All registered organizations on the platform will appear here.'
  });

  table.render();
}

function renderLogsTable(container) {
  const table = new DataTable(container, {
    columns: [
      {
        label: 'Timestamp',
        key: 'created_at',
        sortKey: 'created_at',
        type: 'datetime'
      },
      {
        label: 'Organization',
        key: 'organization_name',
        sortKey: 'organization_name',
        render: (row) => {
          const isPlatform = row.organization_name === 'Platform';
          return `
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-size:9px;padding:2px 5px;border-radius:4px;font-weight:700;letter-spacing:0.5px;
                ${isPlatform ? 'background:var(--color-surface-2);color:var(--color-text-3);border:1px solid var(--color-border);' : 'background:var(--color-primary-bg);color:var(--color-primary);border:1px solid var(--color-primary-border);'}">
                ${isPlatform ? 'SYSTEM' : 'ORG'}
              </span>
              <span style="font-weight:600;color:var(--color-text);">${row.organization_name}</span>
            </div>
          `;
        }
      },
      {
        label: 'Action Took',
        key: 'action',
        sortKey: 'action',
        render: (row) => `<code style="font-family:monospace;font-size:11px;background:var(--color-surface-2);padding:2px 6px;border-radius:4px;border:1px solid var(--color-border);color:var(--color-primary-d);">${row.action}</code>`
      },
      {
        label: 'Resource Affected',
        key: 'resource_type',
        sortKey: 'resource_type',
        render: (row) => `<span style="font-size:13px;color:var(--color-text-2);text-transform:capitalize;">${row.resource_type || '—'}</span>`
      },
      {
        label: 'Actor Email',
        key: 'user_email',
        sortKey: 'user_email',
        render: (row) => `<span style="font-size:13px;color:var(--color-text-3);">${row.user_email}</span>`
      }
    ],
    fetchData: async (params) => {
      if (!cachedLogs) {
        cachedLogs = await AdminService.listAuditLogs();
      }

      let filtered = [...cachedLogs];

      // Local search filtering
      if (params.search) {
        const query = params.search.toLowerCase();
        filtered = filtered.filter(log =>
          log.organization_name.toLowerCase().includes(query) ||
          log.action.toLowerCase().includes(query) ||
          (log.resource_type && log.resource_type.toLowerCase().includes(query)) ||
          log.user_email.toLowerCase().includes(query)
        );
      }

      // Local sorting
      if (params.sortBy) {
        filtered.sort((a, b) => {
          let valA = a[params.sortBy] || '';
          let valB = b[params.sortBy] || '';
          
          if (typeof valA === 'string') {
            return params.sortAsc
              ? valA.localeCompare(valB)
              : valB.localeCompare(valA);
          }
          return params.sortAsc ? (valA - valB) : (valB - valA);
        });
      }

      // Paginate
      const start = (params.page - 1) * params.pageSize;
      const end = start + params.pageSize;

      return {
        data: filtered.slice(start, end),
        total: filtered.length
      };
    },
    searchable: true,
    emptyTitle: 'No logs found',
    emptyText: 'All global system audit events will be listed here.'
  });

  table.render();
}

// ────────────────────────────────────────────────────────────
// Features Management Switchboard Panel
// ────────────────────────────────────────────────────────────
async function renderFeaturesPanel(container) {
  if (!container) return;

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;padding:40px;">
      <div class="loading-spinner"></div>
    </div>
  `;

  try {
    cachedFeatures = await FeatureService.getFeaturesForAdmin();
    renderFeaturesView();
  } catch (err) {
    console.error('[Admin] Features loading error:', err);
    container.innerHTML = `
      <div class="card p-4 text-center">
        <p class="text-secondary">Failed to load platform features.</p>
        <button class="btn btn-primary btn-sm mt-2" id="retry-features-btn">Retry</button>
      </div>
    `;
    container.querySelector('#retry-features-btn')?.addEventListener('click', () => renderFeaturesPanel(container));
  }

  function renderFeaturesView() {
    let currentCategory = 'all';
    let searchQuery = '';

    function filterFeatures() {
      return (cachedFeatures || []).filter(f => {
        const matchesCategory = currentCategory === 'all' || f.category === currentCategory;
        const matchesSearch = !searchQuery || 
          f.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          f.feature_key.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (f.description && f.description.toLowerCase().includes(searchQuery.toLowerCase()));
        return matchesCategory && matchesSearch;
      });
    }

    function renderContent() {
      const filtered = filterFeatures();
      const totalCount = (cachedFeatures || []).length;
      const enabledCount = (cachedFeatures || []).filter(f => f.enabled).length;

      container.innerHTML = `
        <div style="margin-bottom:var(--space-6);">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:16px;margin-bottom:var(--space-5);">
            <div>
              <h2 style="font-size:20px;font-weight:700;margin-bottom:4px;">Platform Feature Switches</h2>
              <p style="font-size:13px;color:var(--color-text-3);">
                Admin-controlled release switchboard. Deployed capabilities can be released selectively without redeploying code.
              </p>
            </div>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-secondary btn-sm" id="view-feature-audit-btn" style="display:flex;align-items:center;gap:6px;">
                ${icon('reports')}
                <span>Audit History</span>
              </button>
              <button class="btn btn-secondary btn-sm" id="refresh-features-btn" style="display:flex;align-items:center;gap:6px;">
                ${icon('refresh')}
                <span>Refresh</span>
              </button>
            </div>
          </div>

          <!-- Feature metrics -->
          <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:12px;margin-bottom:20px;">
            <div class="card p-3" style="border-left:3px solid var(--color-primary);">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--color-text-3);">Total Catalog</div>
              <div style="font-size:22px;font-weight:800;color:var(--color-text);">${totalCount}</div>
            </div>
            <div class="card p-3" style="border-left:3px solid #16A34A;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--color-text-3);">Globally Active</div>
              <div style="font-size:22px;font-weight:800;color:#16A34A;">${enabledCount}</div>
            </div>
            <div class="card p-3" style="border-left:3px solid #64748B;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--color-text-3);">Disabled (Gated)</div>
              <div style="font-size:22px;font-weight:800;color:#64748B;">${totalCount - enabledCount}</div>
            </div>
          </div>

          <!-- Filter & Search Toolbar -->
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;background:var(--color-surface);border:1px solid var(--color-border);padding:12px 16px;border-radius:var(--radius-lg);margin-bottom:20px;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${['all', 'core', 'discovery', 'operations', 'growth', 'finance'].map(cat => `
                <button
                  class="btn btn-sm ${currentCategory === cat ? 'btn-primary' : 'btn-secondary'}"
                  data-cat="${cat}"
                  style="text-transform:capitalize;font-size:12px;padding:4px 10px;"
                >${cat}</button>
              `).join('')}
            </div>
            <div style="position:relative;min-width:240px;">
              <input
                type="text"
                id="feature-search-input"
                class="form-control"
                placeholder="Search feature key or name..."
                value="${searchQuery}"
                style="height:36px;font-size:13px;padding-left:32px;"
              />
              <span style="position:absolute;left:10px;top:10px;color:var(--color-text-3);pointer-events:none;">
                ${icon('search', 'icon-sm')}
              </span>
            </div>
          </div>

          <!-- Feature Cards Grid -->
          <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(320px, 1fr));gap:16px;">
            ${filtered.length === 0 ? `
              <div style="grid-column:1/-1;" class="empty-state">
                <div class="empty-state-title">No matching features found</div>
                <div class="empty-state-text">Try adjusting your category filter or search query.</div>
              </div>
            ` : filtered.map(f => {
              const catClass = `cat-${f.category || 'core'}`;
              return `
                <div class="card" style="display:flex;flex-direction:column;justify-content:space-between;border:1px solid var(--color-border);border-radius:12px;padding:16px;box-shadow:var(--shadow-xs);">
                  <div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
                      <span class="feature-cat-badge ${catClass}">${f.category}</span>
                      <span class="badge ${f.enabled ? 'badge-success' : 'badge-neutral'}">
                        ${f.enabled ? 'ACTIVE (ON)' : 'DISABLED (OFF)'}
                      </span>
                    </div>

                    <h3 style="font-size:15px;font-weight:700;color:var(--color-text);margin-bottom:4px;">${f.name}</h3>
                    <div style="margin-bottom:8px;">
                      <code style="font-size:11px;background:var(--color-surface-2);color:var(--color-primary);padding:2px 6px;border-radius:4px;border:1px solid var(--color-border);">${f.feature_key}</code>
                    </div>
                    <p style="font-size:13px;color:var(--color-text-3);line-height:1.45;margin-bottom:16px;">
                      ${f.description || 'No description provided.'}
                    </p>
                  </div>

                  <div style="display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--color-border);padding-top:12px;margin-top:auto;">
                    <div style="font-size:11px;color:var(--color-text-3);">
                      ${f.is_core ? '🛡️ Protected Core' : (f.country_overrides_count > 0 ? `🌍 ${f.country_overrides_count} overrides` : '🌐 Global switch')}
                    </div>
                    <div>
                      ${f.is_core ? `
                        <button class="btn btn-secondary btn-sm" disabled style="opacity:0.6;cursor:not-allowed;" title="Core features cannot be disabled">
                          Core Protected
                        </button>
                      ` : `
                        <button
                          class="btn btn-sm ${f.enabled ? 'btn-danger' : 'btn-primary'} toggle-feature-btn"
                          data-key="${f.feature_key}"
                          data-enabled="${f.enabled}"
                          data-name="${f.name}"
                        >
                          ${f.enabled ? 'Disable Feature' : 'Enable Feature'}
                        </button>
                      `}
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;

      // Event listeners
      container.querySelectorAll('button[data-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          currentCategory = btn.dataset.cat;
          renderContent();
        });
      });

      const searchInput = container.querySelector('#feature-search-input');
      searchInput?.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        renderContent();
      });

      container.querySelector('#refresh-features-btn')?.addEventListener('click', async () => {
        try {
          cachedFeatures = await FeatureService.getFeaturesForAdmin();
          Toast.success('Features list refreshed.');
          renderContent();
        } catch (e) {
          Toast.error(e.message);
        }
      });

      container.querySelector('#view-feature-audit-btn')?.addEventListener('click', showFeatureAuditModal);

      container.querySelectorAll('.toggle-feature-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.key;
          const currentEnabled = btn.dataset.enabled === 'true';
          const name = btn.dataset.name;
          const targetState = !currentEnabled;

          openModal({
            title: targetState ? `Enable "${name}"?` : `Disable "${name}"?`,
            content: `
              <div style="display:flex;flex-direction:column;gap:12px;">
                <p style="font-size:14px;color:var(--color-text-2);">
                  ${targetState 
                    ? `Enabling <strong>${name}</strong> (<code>${key}</code>) will make this module live globally across EventPass.` 
                    : `Disabling <strong>${name}</strong> (<code>${key}</code>) will immediately restrict user access. Existing records and data will be safely preserved.`}
                </p>
                <div class="form-group">
                  <label style="font-size:12px;font-weight:600;">Reason for Audit Log (optional)</label>
                  <input type="text" id="toggle-reason-input" class="form-control" placeholder="e.g. Scheduled feature release or maintenance..." />
                </div>
              </div>
            `,
            actions: [
              { label: 'Cancel', class: 'btn-secondary' },
              {
                label: targetState ? 'Enable Feature' : 'Disable Feature',
                class: targetState ? 'btn-primary' : 'btn-danger',
                closeOnClick: true,
                onClick: async () => {
                  const reason = document.getElementById('toggle-reason-input')?.value || null;
                  try {
                    await FeatureService.toggleFeature(key, targetState, reason);
                    Toast.success(`Feature "${name}" is now ${targetState ? 'ENABLED' : 'DISABLED'}.`);
                    cachedFeatures = await FeatureService.getFeaturesForAdmin();
                    renderContent();
                  } catch (err) {
                    Toast.error(err.message || 'Failed to toggle feature.');
                  }
                }
              }
            ]
          });
        });
      });
    }

    renderContent();
  }

  async function showFeatureAuditModal() {
    try {
      const logs = await FeatureService.getAuditLogs(30);
      const rowsHTML = logs.length === 0 
        ? `<tr><td colspan="5" class="text-center text-muted py-4">No feature modifications recorded yet.</td></tr>`
        : logs.map(l => `
          <tr>
            <td style="font-size:12px;color:var(--color-text-3);">${formatDate(l.created_at)}</td>
            <td><code style="font-size:11px;">${l.feature_key}</code></td>
            <td><span class="badge ${l.action.includes('toggled') ? 'badge-primary' : 'badge-neutral'}">${l.action}</span></td>
            <td style="font-size:12px;">${l.actor?.email || 'Admin'}</td>
            <td style="font-size:12px;color:var(--color-text-3);">${l.metadata?.reason || '—'}</td>
          </tr>
        `).join('');

      openModal({
        title: 'Feature Flags Audit History',
        size: 'lg',
        content: `
          <div style="max-height:60vh;overflow-y:auto;">
            <table class="table" style="width:100%;font-size:13px;">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Feature Key</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHTML}
              </tbody>
            </table>
          </div>
        `,
        actions: [{ label: 'Close', class: 'btn-secondary' }]
      });
    } catch (err) {
      Toast.error('Failed to load audit history: ' + err.message);
    }
  }
}

// ────────────────────────────────────────────────────────────
// Pan-African Country Management Panel
// ────────────────────────────────────────────────────────────
async function renderCountriesPanel(container) {
  if (!container) return;

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;padding:40px;">
      <div class="loading-spinner"></div>
    </div>
  `;

  try {
    cachedCountries = await CountryService.getAllCountriesAdmin();
    renderCountriesView();
  } catch (err) {
    console.error('[Admin] Countries loading error:', err);
    container.innerHTML = `
      <div class="card p-4 text-center">
        <p class="text-secondary">Failed to load Pan-African countries.</p>
        <button class="btn btn-primary btn-sm mt-2" id="retry-countries-btn">Retry</button>
      </div>
    `;
    container.querySelector('#retry-countries-btn')?.addEventListener('click', () => renderCountriesPanel(container));
  }

  function renderCountriesView() {
    const activeCount = (cachedCountries || []).filter(c => c.status === 'active').length;
    const betaCount = (cachedCountries || []).filter(c => c.status === 'beta').length;
    const testCount = (cachedCountries || []).filter(c => c.status === 'internal_testing').length;

    container.innerHTML = `
      <div style="margin-bottom:var(--space-6);">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:16px;margin-bottom:var(--space-5);">
          <div>
            <h2 style="font-size:20px;font-weight:700;margin-bottom:4px;">Pan-African Country Management</h2>
            <p style="font-size:13px;color:var(--color-text-3);">
              Configure country-specific activation, currencies, timezones, and regional event/payment permissions.
            </p>
          </div>
          <button class="btn btn-secondary btn-sm" id="refresh-countries-btn" style="display:flex;align-items:center;gap:6px;">
            ${icon('refresh')}
            <span>Refresh</span>
          </button>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:12px;margin-bottom:20px;">
          <div class="card p-3" style="border-left:3px solid #16A34A;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--color-text-3);">Active Markets</div>
            <div style="font-size:22px;font-weight:800;color:#16A34A;">${activeCount}</div>
          </div>
          <div class="card p-3" style="border-left:3px solid #2563EB;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--color-text-3);">Beta Markets</div>
            <div style="font-size:22px;font-weight:800;color:#2563EB;">${betaCount}</div>
          </div>
          <div class="card p-3" style="border-left:3px solid #D97706;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--color-text-3);">Internal Testing</div>
            <div style="font-size:22px;font-weight:800;color:#D97706;">${testCount}</div>
          </div>
        </div>

        <div class="card" style="border:1px solid var(--color-border);border-radius:12px;overflow:hidden;">
          <table class="table" style="width:100%;font-size:13px;">
            <thead>
              <tr>
                <th>Country</th>
                <th>ISO</th>
                <th>Phone</th>
                <th>Currency</th>
                <th>Timezone</th>
                <th>Status</th>
                <th>Operations</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${(cachedCountries || []).map(c => {
                const statusBadge = {
                  active: 'badge-success',
                  beta: 'badge-primary',
                  internal_testing: 'badge-warning',
                  disabled: 'badge-neutral',
                  maintenance: 'badge-danger',
                }[c.status] || 'badge-neutral';

                return `
                  <tr>
                    <td style="font-weight:600;">
                      <span style="font-size:18px;margin-right:6px;">${c.flag_emoji || '🌍'}</span>
                      ${c.name}
                    </td>
                    <td><code>${c.iso_code}</code></td>
                    <td style="color:var(--color-text-3);">${c.phone_code}</td>
                    <td><strong>${c.currency_code}</strong> (${c.currency_symbol})</td>
                    <td style="color:var(--color-text-3);font-size:12px;">${c.timezone}</td>
                    <td><span class="badge ${statusBadge}" style="text-transform:uppercase;font-size:11px;">${c.status.replace('_', ' ')}</span></td>
                    <td style="font-size:12px;">
                      <div style="display:flex;gap:6px;">
                        <span class="badge ${c.event_creation_enabled ? 'badge-success' : 'badge-neutral'}" style="font-size:10px;">
                          Events: ${c.event_creation_enabled ? 'YES' : 'NO'}
                        </span>
                        <span class="badge ${c.payments_enabled ? 'badge-success' : 'badge-neutral'}" style="font-size:10px;">
                          Pay: ${c.payments_enabled ? 'YES' : 'NO'}
                        </span>
                      </div>
                    </td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary btn-sm configure-country-btn" data-iso="${c.iso_code}">
                        Configure
                      </button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#refresh-countries-btn')?.addEventListener('click', async () => {
      try {
        cachedCountries = await CountryService.getAllCountriesAdmin();
        Toast.success('Country list refreshed.');
        renderCountriesView();
      } catch (e) {
        Toast.error(e.message);
      }
    });

    container.querySelectorAll('.configure-country-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const iso = btn.dataset.iso;
        const country = (cachedCountries || []).find(c => c.iso_code === iso);
        if (!country) return;

        openModal({
          title: `Configure ${country.flag_emoji || ''} ${country.name}`,
          content: `
            <div style="display:flex;flex-direction:column;gap:16px;">
              <div class="form-group">
                <label style="font-size:13px;font-weight:600;">Market Status</label>
                <select id="country-status-select" class="form-control">
                  <option value="active" ${country.status === 'active' ? 'selected' : ''}>Active (Public Launch)</option>
                  <option value="beta" ${country.status === 'beta' ? 'selected' : ''}>Beta (Early Access)</option>
                  <option value="internal_testing" ${country.status === 'internal_testing' ? 'selected' : ''}>Internal Testing</option>
                  <option value="maintenance" ${country.status === 'maintenance' ? 'selected' : ''}>Maintenance</option>
                  <option value="disabled" ${country.status === 'disabled' ? 'selected' : ''}>Disabled</option>
                </select>
              </div>

              <div style="display:flex;flex-direction:column;gap:10px;padding:12px;background:var(--color-surface-2);border-radius:8px;">
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                  <input type="checkbox" id="country-event-creation" ${country.event_creation_enabled ? 'checked' : ''} />
                  <span><strong>Event Creation Enabled:</strong> Allow organizers to publish events in this market</span>
                </label>
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                  <input type="checkbox" id="country-payments" ${country.payments_enabled ? 'checked' : ''} />
                  <span><strong>Payments Enabled:</strong> Allow attendees to buy paid tickets in ${country.currency_code}</span>
                </label>
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                  <input type="checkbox" id="country-organizer-reg" ${country.organizer_registration_enabled ? 'checked' : ''} />
                  <span><strong>Organizer Registration:</strong> Allow new organizations to sign up with this country</span>
                </label>
              </div>
            </div>
          `,
          actions: [
            { label: 'Cancel', class: 'btn-secondary' },
            {
              label: 'Save Configuration',
              class: 'btn-primary',
              closeOnClick: true,
              onClick: async () => {
                const status = document.getElementById('country-status-select').value;
                const eventCreation = document.getElementById('country-event-creation').checked;
                const payments = document.getElementById('country-payments').checked;
                const orgReg = document.getElementById('country-organizer-reg').checked;

                try {
                  await CountryService.updateCountryStatus(country.iso_code, status, eventCreation, payments, orgReg);
                  Toast.success(`Updated settings for ${country.name}.`);
                  cachedCountries = await CountryService.getAllCountriesAdmin();
                  renderCountriesView();
                } catch (err) {
                  Toast.error(err.message || 'Failed to update country settings.');
                }
              }
            }
          ]
        });
      });
    });
  }
}

