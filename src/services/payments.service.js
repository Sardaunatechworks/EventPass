// ============================================================
// EventPass: src/services/payments.service.js
// Payment engine abstraction, provider adapters (Paystack,
// Flutterwave, Mock), transaction ledger, and organizer balances
// ============================================================
import { supabase } from './supabase.js';

export const PaymentsService = {
  /**
   * Fetch active payment providers available for a country/currency.
   */
  async getActiveProviders(countryCode = null, currency = null) {
    const { data, error } = await supabase
      .from('payment_providers')
      .select('*')
      .eq('is_active', true)
      .order('is_default', { ascending: false });

    if (error) throw new Error(error.message);
    const providers = data || [];

    if (!countryCode && !currency) return providers;

    return providers.filter(p => {
      const matchCountry = !countryCode || p.supported_countries.includes('*') || p.supported_countries.includes(countryCode);
      const matchCurrency = !currency || p.supported_currencies.includes('*') || p.supported_currencies.includes(currency);
      return matchCountry && matchCurrency;
    });
  },

  /**
   * Create an initiated transaction in the ledger.
   */
  async initiateTransaction({
    orderId,
    orgId,
    providerSlug = 'paystack',
    amountMinor,
    currency = 'NGN',
    customerEmail,
    customerName = null,
    metadata = {},
  }) {
    const txnRef = `TXN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    const { data, error } = await supabase
      .from('payment_transactions')
      .insert({
        transaction_reference: txnRef,
        order_id: orderId,
        organization_id: orgId,
        provider_slug: providerSlug,
        amount_minor: Math.max(0, parseInt(amountMinor, 10) || 0),
        currency: currency.toUpperCase().slice(0, 3),
        customer_email: customerEmail.trim().toLowerCase(),
        customer_name: customerName ? customerName.trim() : null,
        metadata: metadata || {},
        status: 'initiated',
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Record payment success atomically and credit organizer balance.
   */
  async recordSuccess({ transactionRef, gatewayRef = null, metadata = {} }) {
    const { data, error } = await supabase.rpc('record_successful_payment', {
      p_transaction_ref: transactionRef,
      p_gateway_ref: gatewayRef,
      p_metadata: metadata,
    });

    if (error) throw new Error(error.message);
    if (!data.success) throw new Error(data.message || data.error);
    return data;
  },

  /**
   * Fetch organizer balances, payout accounts, and recent transactions.
   */
  async getFinancialSummary(orgId) {
    const { data, error } = await supabase.rpc('get_organizer_financial_summary', {
      p_organization_id: orgId,
    });

    if (error) throw new Error(error.message);
    return data || { balances: [], recent_transactions: [], payout_accounts: [] };
  },

  /**
   * Save or update an organizer payout bank account.
   */
  async savePayoutAccount(orgId, accountData) {
    const {
      countryCode = 'NG',
      currency = 'NGN',
      bankName,
      bankCode,
      accountNumber,
      accountName,
      isPrimary = true,
    } = accountData;

    const { data, error } = await supabase
      .from('payout_accounts')
      .insert({
        organization_id: orgId,
        country_code: countryCode.toUpperCase().slice(0, 2),
        currency: currency.toUpperCase().slice(0, 3),
        bank_name: bankName.trim(),
        bank_code: bankCode.trim(),
        account_number: accountNumber.trim(),
        account_name: accountName.trim(),
        is_primary: Boolean(isPrimary),
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Submit a refund request for an order.
   */
  async requestRefund(orderId, orgId, { amountMinor, currency = 'NGN', reason }) {
    const { data, error } = await supabase
      .from('refund_requests')
      .insert({
        order_id: orderId,
        organization_id: orgId,
        amount_minor: Math.max(0, parseInt(amountMinor, 10) || 0),
        currency: currency.toUpperCase().slice(0, 3),
        reason: reason.trim(),
        status: 'pending',
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Abstracted Checkout execution: loads SDK or handles mock gateway.
   */
  async checkout({
    providerSlug,
    transaction,
    eventTitle,
    onSuccess,
    onCancel,
    onError,
  }) {
    if (providerSlug === 'mock') {
      // Simulate fast checkout confirmation for sandbox/mock
      try {
        const result = await this.recordSuccess({
          transactionRef: transaction.transaction_reference,
          gatewayRef: `MOCK-${Date.now()}`,
          metadata: { provider: 'mock_sandbox', simulated: true },
        });
        if (onSuccess) onSuccess(result);
      } catch (err) {
        if (onError) onError(err);
      }
      return;
    }

    if (providerSlug === 'paystack') {
      await loadScript('https://js.paystack.co/v1/inline.js');
      if (!window.PaystackPop) {
        throw new Error('Paystack SDK failed to load');
      }

      // Test key or live key from environment/config
      const paystackKey = import.meta?.env?.VITE_PAYSTACK_PUBLIC_KEY || 'pk_test_placeholder_key';

      const handler = window.PaystackPop.setup({
        key: paystackKey,
        email: transaction.customer_email,
        amount: transaction.amount_minor, // In kobo/minor units
        currency: transaction.currency,
        ref: transaction.transaction_reference,
        metadata: {
          custom_fields: [
            { display_name: 'Event', variable_name: 'event_title', value: eventTitle },
            { display_name: 'Order ID', variable_name: 'order_id', value: transaction.order_id },
          ],
        },
        callback: async (response) => {
          try {
            const confirmed = await PaymentsService.recordSuccess({
              transactionRef: transaction.transaction_reference,
              gatewayRef: response.reference || response.trxref,
              metadata: response,
            });
            if (onSuccess) onSuccess(confirmed);
          } catch (err) {
            if (onError) onError(err);
          }
        },
        onClose: () => {
          if (onCancel) onCancel();
        },
      });

      handler.openIframe();
      return;
    }

    if (providerSlug === 'flutterwave') {
      await loadScript('https://checkout.flutterwave.com/v3.js');
      if (!window.FlutterwaveCheckout) {
        throw new Error('Flutterwave SDK failed to load');
      }

      const flwKey = import.meta?.env?.VITE_FLUTTERWAVE_PUBLIC_KEY || 'FLWPUBK_TEST-placeholder';

      window.FlutterwaveCheckout({
        public_key: flwKey,
        tx_ref: transaction.transaction_reference,
        amount: (transaction.amount_minor / 100), // In standard units
        currency: transaction.currency,
        payment_options: 'card,mobilemoney,ussd,banktransfer',
        customer: {
          email: transaction.customer_email,
          name: transaction.customer_name || 'Attendee',
        },
        customizations: {
          title: eventTitle,
          description: `Ticket payment for ${eventTitle}`,
          logo: 'https://eventpass.ng/logo.png',
        },
        callback: async (response) => {
          try {
            const confirmed = await PaymentsService.recordSuccess({
              transactionRef: transaction.transaction_reference,
              gatewayRef: response.transaction_id ? String(response.transaction_id) : response.tx_ref,
              metadata: response,
            });
            if (onSuccess) onSuccess(confirmed);
          } catch (err) {
            if (onError) onError(err);
          }
        },
        onclose: () => {
          if (onCancel) onCancel();
        },
      });
      return;
    }

    throw new Error(`Unsupported payment provider: ${providerSlug}`);
  },
};

/**
 * Dynamically load third-party payment scripts.
 */
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}
