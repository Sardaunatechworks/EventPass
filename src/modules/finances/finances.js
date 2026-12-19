// ============================================================
// EventPass: src/modules/finances/finances.js
// Organizer financial dashboard: revenue, balances, payout bank
// accounts, and payment transaction ledger
// ============================================================
import { PaymentsService } from '../../services/payments.service.js';
import { Toast } from '../../components/toast.js';
import { openModal } from '../../components/modal.js';
import { formatNumber, formatMinorCurrency, formatDate, renderStatusBadge } from '../../utils/formatters.js';

export async function renderFinances(container, session) {
  const { org, permissions } = session;

  container.innerHTML = `<div class="page-loading"><div class="loading-spinner"></div></div>`;

  let summary = { balances: [], recent_transactions: [], payout_accounts: [] };
  let providers = [];

  try {
    [summary, providers] = await Promise.all([
      PaymentsService.getFinancialSummary(org.id),
      PaymentsService.getActiveProviders(),
    ]);
  } catch (err) {
    Toast.error('Failed to load financial records: ' + err.message);
  }

  const balances = summary.balances || [];
  const transactions = summary.recent_transactions || [];
  const payoutAccounts = summary.payout_accounts || [];

  const primaryBalance = balances[0] || {
    currency: org.currency || 'NGN',
    total_revenue_minor: 0,
    available_balance_minor: 0,
    pending_balance_minor: 0,
  };

  const primaryAccount = payoutAccounts.find(a => a.is_primary) || payoutAccounts[0] || null;

  container.innerHTML = `
    <div style="padding:var(--space-6);max-width:1100px;">
      <!-- Header -->
      <div class="flex items-start justify-between mb-6 flex-wrap-mobile">
        <div>
          <h1 class="page-title">Finances & Payouts</h1>
          <p class="text-sm text-muted mt-1">Track event revenues, manage settlement bank accounts, and view transaction records.</p>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-secondary btn-sm" id="refresh-finances-btn" style="display:inline-flex;align-items:center;gap:5px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            Refresh
          </button>
        </div>
      </div>

      <!-- Financial Metrics Cards -->
      <div class="stats-grid mb-6">
        <div class="stat-card">
          <div class="stat-label">Total Revenue</div>
          <div class="stat-value" style="color:var(--color-primary);">
            ${formatMinorCurrency(primaryBalance.total_revenue_minor, primaryBalance.currency, { showFree: false })}
          </div>
          <div class="stat-change">Lifetime ticket earnings</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Available for Payout</div>
          <div class="stat-value">
            ${formatMinorCurrency(primaryBalance.available_balance_minor, primaryBalance.currency, { showFree: false })}
          </div>
          <div class="stat-change">Ready for settlement transfer</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Pending Clearance</div>
          <div class="stat-value">
            ${formatMinorCurrency(primaryBalance.pending_balance_minor, primaryBalance.currency, { showFree: false })}
          </div>
          <div class="stat-change">Processing by gateways</div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:2fr 1fr;gap:var(--space-6);margin-bottom:var(--space-6);" class="flex-wrap-mobile">
        <!-- Payout Bank Account Card -->
        <div class="card">
          <div class="card-header flex items-center justify-between">
            <h2 class="card-title">Settlement Bank Account</h2>
            <button class="btn btn-primary btn-xs" id="manage-bank-btn">
              ${primaryAccount ? 'Update Bank' : '+ Link Bank Account'}
            </button>
          </div>
          <div class="card-body">
            ${primaryAccount ? `
              <div style="display:flex;align-items:center;gap:var(--space-4);">
                <div style="width:48px;height:48px;background:var(--color-primary)15;border-radius:12px;display:flex;align-items:center;justify-content:center;color:var(--color-primary);font-size:20px;">
                  🏛️
                </div>
                <div>
                  <div class="font-semibold" style="font-size:16px;">${primaryAccount.bank_name}</div>
                  <div class="text-mono text-sm" style="color:var(--color-text-secondary);margin-top:2px;">
                    Account: <strong>${primaryAccount.account_number}</strong> (${primaryAccount.account_name})
                  </div>
                  <div class="flex items-center gap-2 mt-2">
                    <span class="badge badge-green" style="font-size:11px;">Primary Settlement</span>
                    <span class="badge badge-neutral" style="font-size:11px;">${primaryAccount.currency} (${primaryAccount.country_code})</span>
                  </div>
                </div>
              </div>
            ` : `
              <div style="text-align:center;padding:var(--space-6) var(--space-4);">
                <div style="font-size:28px;margin-bottom:var(--space-2);">💳</div>
                <div class="font-medium">No bank account linked yet</div>
                <div class="text-xs text-muted" style="margin-top:4px;margin-bottom:var(--space-3);">Link your local bank account to receive automatic ticket revenue payouts.</div>
                <button class="btn btn-secondary btn-sm" id="link-bank-empty-btn">+ Link Account</button>
              </div>
            `}
          </div>
        </div>

        <!-- Active Gateways Card -->
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Active Gateways</h2>
          </div>
          <div class="card-body">
            <div style="display:flex;flex-direction:column;gap:var(--space-3);">
              ${providers.map(p => `
                <div class="flex items-center justify-between" style="padding:8px 0;border-bottom:1px solid var(--color-surface-2);">
                  <div>
                    <div class="font-medium text-sm">${p.name}</div>
                    <div class="text-xs text-muted">${p.supported_currencies.slice(0, 4).join(', ')}</div>
                  </div>
                  <span class="badge badge-green" style="font-size:10px;">Enabled</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>

      <!-- Transactions Ledger Table -->
      <div class="card">
        <div class="card-header flex items-center justify-between">
          <div class="flex items-center gap-2">
            <h2 class="card-title">Recent Payment Transactions</h2>
            <span class="badge badge-neutral" style="font-size:11px;">${transactions.length} Records</span>
          </div>
        </div>
        <div class="card-body">
          ${transactions.length === 0 ? `
            <div style="text-align:center;padding:var(--space-8) var(--space-4);">
              <div style="font-size:32px;margin-bottom:var(--space-2);">📋</div>
              <div class="font-semibold">No payment transactions recorded yet</div>
              <div class="text-sm text-muted">Paid ticket transactions and receipts will appear in this ledger.</div>
            </div>
          ` : `
            <div class="table-container">
              <table class="table">
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Customer</th>
                    <th>Amount</th>
                    <th>Provider</th>
                    <th>Status</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  ${transactions.map(txn => `
                    <tr>
                      <td>
                        <span class="text-mono text-xs font-semibold">${txn.transaction_reference}</span>
                      </td>
                      <td>
                        <div class="text-sm">${txn.customer_email}</div>
                      </td>
                      <td>
                        <span class="font-semibold">
                          ${formatMinorCurrency(txn.amount_minor, txn.currency, { showFree: false })}
                        </span>
                      </td>
                      <td>
                        <span class="badge badge-purple" style="font-size:11px;text-transform:capitalize;">${txn.provider_slug}</span>
                      </td>
                      <td>
                        ${txn.status === 'successful'
                          ? '<span class="badge badge-green">Successful</span>'
                          : (txn.status === 'pending'
                            ? '<span class="badge badge-yellow">Pending</span>'
                            : '<span class="badge badge-red">' + txn.status + '</span>')}
                      </td>
                      <td>
                        <span class="text-xs text-muted">${formatDate(txn.paid_at || txn.created_at, 'datetime')}</span>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>
    </div>
  `;

  // Bank Account Modal
  function openBankModal() {
    const modalContent = `
      <form id="bank-form" style="display:flex;flex-direction:column;gap:var(--space-4);">
        <div>
          <label class="form-label" for="bk-country">Country <span class="text-danger">*</span></label>
          <select id="bk-country" class="input">
            <option value="NG" ${primaryAccount?.country_code === 'NG' ? 'selected' : ''}>Nigeria (NGN)</option>
            <option value="GH" ${primaryAccount?.country_code === 'GH' ? 'selected' : ''}>Ghana (GHS)</option>
            <option value="KE" ${primaryAccount?.country_code === 'KE' ? 'selected' : ''}>Kenya (KES)</option>
            <option value="ZA" ${primaryAccount?.country_code === 'ZA' ? 'selected' : ''}>South Africa (ZAR)</option>
          </select>
        </div>
        <div>
          <label class="form-label" for="bk-name">Bank Name <span class="text-danger">*</span></label>
          <input type="text" id="bk-name" class="input" placeholder="e.g. Access Bank, GTBank, Standard Bank" value="${primaryAccount?.bank_name || ''}" required>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3);">
          <div>
            <label class="form-label" for="bk-number">Account Number <span class="text-danger">*</span></label>
            <input type="text" id="bk-number" class="input" placeholder="0123456789" value="${primaryAccount?.account_number || ''}" required>
          </div>
          <div>
            <label class="form-label" for="bk-code">Bank Code / Sort Code</label>
            <input type="text" id="bk-code" class="input" placeholder="044" value="${primaryAccount?.bank_code || '000'}">
          </div>
        </div>
        <div>
          <label class="form-label" for="bk-holder">Account Name (Beneficiary) <span class="text-danger">*</span></label>
          <input type="text" id="bk-holder" class="input" placeholder="Registered Organization Name" value="${primaryAccount?.account_name || org.name}" required>
        </div>
      </form>
    `;

    openModal({
      title: primaryAccount ? 'Update Settlement Bank Account' : 'Link Settlement Bank Account',
      content: modalContent,
      actions: [
        { label: 'Cancel', class: 'btn-secondary', closeOnClick: true },
        {
          label: 'Save Account',
          class: 'btn-primary',
          closeOnClick: false,
          onClick: async () => {
            const form = document.getElementById('bank-form');
            const country = form.querySelector('#bk-country').value;
            const bank = form.querySelector('#bk-name').value.trim();
            const accNum = form.querySelector('#bk-number').value.trim();
            const bankCode = form.querySelector('#bk-code').value.trim() || '000';
            const accName = form.querySelector('#bk-holder').value.trim();

            if (!bank || !accNum || !accName) {
              Toast.error('Please fill in all required bank details');
              return;
            }

            const currMap = { NG: 'NGN', GH: 'GHS', KE: 'KES', ZA: 'ZAR' };

            try {
              await PaymentsService.savePayoutAccount(org.id, {
                countryCode: country,
                currency: currMap[country] || 'NGN',
                bankName: bank,
                bankCode,
                accountNumber: accNum,
                accountName: accName,
                isPrimary: true,
              });
              Toast.success('Settlement account saved successfully!');
              document.querySelector('.modal-overlay')?.remove();
              document.body.style.overflow = '';
              renderFinances(container, session);
            } catch (err) {
              Toast.error(err.message);
            }
          },
        },
      ],
    });
  }

  container.querySelector('#manage-bank-btn')?.addEventListener('click', openBankModal);
  container.querySelector('#link-bank-empty-btn')?.addEventListener('click', openBankModal);
  container.querySelector('#refresh-finances-btn')?.addEventListener('click', () => renderFinances(container, session));
}
