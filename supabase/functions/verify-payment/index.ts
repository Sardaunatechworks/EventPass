// ============================================================
// EventPass Edge Function: verify-payment
// Verifies a Paystack transaction server-side, confirms the order
// via record_successful_payment(), and returns confirmed tickets.
// ============================================================
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PAYSTACK_SECRET_KEY = Deno.env.get('PAYSTACK_SECRET_KEY') || '';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    if (!PAYSTACK_SECRET_KEY) {
      return jsonResponse({ success: false, error: 'PAYSTACK_NOT_CONFIGURED', message: 'Paystack secret key is not configured on the server.' }, 500);
    }

    const { transaction_reference } = await req.json();
    if (!transaction_reference || typeof transaction_reference !== 'string') {
      return jsonResponse({ success: false, error: 'MISSING_REFERENCE', message: 'transaction_reference is required' }, 400);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

    // 1. Verify transaction directly with Paystack API
    const verifyRes = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(transaction_reference)}`, {
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
      },
    });
    const verifyJson = await verifyRes.json();

    if (!verifyRes.ok || !verifyJson.status || verifyJson.data?.status !== 'success') {
      return jsonResponse({
        success: false,
        error: 'PAYMENT_NOT_VERIFIED',
        message: verifyJson.data?.gateway_response || verifyJson.message || 'Payment could not be verified with Paystack',
      }, 400);
    }

    const pData = verifyJson.data;

    // 2. Atomically confirm order & credit organizer balance (validates amount & currency)
    const { data: rpcResult, error: rpcError } = await supabase.rpc('record_successful_payment', {
      p_transaction_ref: transaction_reference,
      p_gateway_ref: pData.id ? String(pData.id) : transaction_reference,
      p_amount_minor: typeof pData.amount === 'number' ? pData.amount : null,
      p_currency: pData.currency || null,
      p_metadata: {
        verified_via: 'verify-payment',
        channel: pData.channel,
        paid_at: pData.paid_at,
      },
    });

    if (rpcError) {
      return jsonResponse({ success: false, error: 'CONFIRMATION_ERROR', message: rpcError.message }, 500);
    }

    if (!rpcResult?.success) {
      return jsonResponse(rpcResult, 400);
    }

    // 3. Fetch confirmed registrations (with QR payloads) for this order
    const { data: tickets, error: ticketsError } = await supabase
      .from('registrations')
      .select('id, ticket_number, qr_payload, status, ticket_type_id')
      .eq('order_id', rpcResult.order_id)
      .eq('status', 'confirmed')
      .is('deleted_at', null);

    if (ticketsError) {
      return jsonResponse({ success: false, error: 'TICKETS_FETCH_ERROR', message: ticketsError.message }, 500);
    }

    return jsonResponse({
      success: true,
      order_id: rpcResult.order_id,
      order_number: rpcResult.order_number,
      amount_minor: rpcResult.amount_minor,
      currency: rpcResult.currency,
      tickets: tickets || [],
    });
  } catch (error) {
    console.error('verify-payment error:', error);
    return jsonResponse({ success: false, error: 'SERVER_ERROR', message: (error as Error).message }, 500);
  }
});
