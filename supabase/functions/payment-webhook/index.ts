// ============================================================
// EventPass Edge Function: payment-webhook
// Secure, idempotent webhook processor for Paystack & Flutterwave
// ============================================================
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PAYSTACK_SECRET_KEY = Deno.env.get('PAYSTACK_SECRET_KEY') || '';
const FLUTTERWAVE_WEBHOOK_HASH = Deno.env.get('FLUTTERWAVE_WEBHOOK_HASH') || '';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-paystack-signature, verif-hash',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

async function verifyPaystackSignature(rawBody: string, signature: string | null): Promise<boolean> {
  if (!PAYSTACK_SECRET_KEY || !signature) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(PAYSTACK_SECRET_KEY),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  const computedHex = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return computedHex.toLowerCase() === signature.toLowerCase();
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const rawBody = await req.text();
    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON payload' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const paystackSignature = req.headers.get('x-paystack-signature');
    const flutterwaveHash = req.headers.get('verif-hash');

    let provider = 'unknown';
    let eventType = body.event || body['event.type'] || 'unknown';
    let txnReference: string | null = null;
    let gatewayReference: string | null = null;
    let idempotencyKey: string | null = null;
    let amountMinor: number | null = null;
    let currency: string | null = null;

    if (paystackSignature || body.event) {
      provider = 'paystack';
      if (!(await verifyPaystackSignature(rawBody, paystackSignature))) {
        return new Response(JSON.stringify({ error: 'Invalid Paystack webhook signature' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      eventType = body.event;
      txnReference = body.data?.reference || null;
      gatewayReference = body.data?.id ? String(body.data.id) : null;
      amountMinor = typeof body.data?.amount === 'number' ? body.data.amount : null;
      currency = body.data?.currency || null;
      idempotencyKey = `paystack-${eventType}-${txnReference || body.data?.id || Date.now()}`;
    } else if (flutterwaveHash || body.tx_ref || body.data?.tx_ref) {
      provider = 'flutterwave';
      if (!FLUTTERWAVE_WEBHOOK_HASH || flutterwaveHash !== FLUTTERWAVE_WEBHOOK_HASH) {
        return new Response(JSON.stringify({ error: 'Invalid Flutterwave webhook signature' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      eventType = body.event || 'charge.completed';
      txnReference = body.data?.tx_ref || body.tx_ref || null;
      gatewayReference = body.data?.id ? String(body.data.id) : null;
      const flwAmount = body.data?.amount ?? body.amount;
      amountMinor = typeof flwAmount === 'number' ? Math.round(flwAmount * 100) : null;
      currency = body.data?.currency || body.currency || null;
      idempotencyKey = `flw-${eventType}-${txnReference || body.data?.id || Date.now()}`;
    } else {
      return new Response(JSON.stringify({ error: 'Unrecognized payment provider' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

    // 1. Idempotency Check in payment_webhook_events
    const { data: existingEvent } = await supabase
      .from('payment_webhook_events')
      .select('id, status')
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingEvent) {
      return new Response(JSON.stringify({
        received: true,
        already_processed: true,
        message: 'Duplicate webhook event skipped',
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 2. Record incoming webhook event
    const { data: recordedEvent } = await supabase
      .from('payment_webhook_events')
      .insert({
        provider_slug: provider,
        event_type: eventType,
        idempotency_key: idempotencyKey,
        payload: body,
        status: 'received',
      })
      .select()
      .single();

    // 3. Process Charge Success Event
    const isSuccess = (
      (provider === 'paystack' && eventType === 'charge.success' && body.data?.status === 'success') ||
      (provider === 'flutterwave' && (body.data?.status === 'successful' || body.status === 'successful'))
    );

    if (isSuccess && txnReference) {
      const { data: recordResult, error: rpcError } = await supabase.rpc('record_successful_payment', {
        p_transaction_ref: txnReference,
        p_gateway_ref: gatewayReference,
        p_amount_minor: amountMinor,
        p_currency: currency,
        p_metadata: {
          webhook_event_id: recordedEvent?.id,
          provider,
          channel: body.data?.channel || body.data?.payment_type,
          paid_at: body.data?.paid_at || new Date().toISOString(),
        },
      });

      if (rpcError || !recordResult?.success) {
        const errMsg = rpcError?.message || recordResult?.message || 'Payment confirmation failed';
        console.error('RPC record_successful_payment error:', errMsg);
        if (recordedEvent) {
          await supabase
            .from('payment_webhook_events')
            .update({ status: 'failed', error_log: errMsg })
            .eq('id', recordedEvent.id);
        }
      } else if (recordedEvent) {
        await supabase
          .from('payment_webhook_events')
          .update({ status: 'processed', processed_at: new Date().toISOString() })
          .eq('id', recordedEvent.id);
      }
    } else if (recordedEvent) {
      await supabase
        .from('payment_webhook_events')
        .update({ status: 'ignored', processed_at: new Date().toISOString() })
        .eq('id', recordedEvent.id);
    }

    return new Response(JSON.stringify({
      received: true,
      provider,
      event: eventType,
      transaction_reference: txnReference,
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error) {
    console.error('Webhook execution error:', error);
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
