// ============================================================
// EventPass Edge Function: payment-webhook
// Secure, idempotent webhook processor for Paystack & Flutterwave
// ============================================================
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-paystack-signature, verif-hash',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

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

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

    // Identify provider: Paystack vs Flutterwave
    const paystackSignature = req.headers.get('x-paystack-signature');
    const flutterwaveHash = req.headers.get('verif-hash');

    let provider = 'unknown';
    let eventType = body.event || body['event.type'] || 'unknown';
    let txnReference: string | null = null;
    let gatewayReference: string | null = null;
    let idempotencyKey: string | null = null;

    if (paystackSignature || body.event) {
      provider = 'paystack';
      eventType = body.event;
      txnReference = body.data?.reference || null;
      gatewayReference = body.data?.id ? String(body.data.id) : null;
      idempotencyKey = `paystack-${eventType}-${txnReference || body.data?.id || Date.now()}`;
    } else if (flutterwaveHash || body.tx_ref || body.data?.tx_ref) {
      provider = 'flutterwave';
      eventType = body.event || 'charge.completed';
      txnReference = body.data?.tx_ref || body.tx_ref || null;
      gatewayReference = body.data?.id ? String(body.data.id) : null;
      idempotencyKey = `flw-${eventType}-${txnReference || body.data?.id || Date.now()}`;
    }

    if (!idempotencyKey) {
      idempotencyKey = `webhook-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    }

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
        p_metadata: {
          webhook_event_id: recordedEvent?.id,
          provider,
          channel: body.data?.channel || body.data?.payment_type,
          paid_at: body.data?.paid_at || new Date().toISOString(),
        },
      });

      if (rpcError) {
        console.error('RPC record_successful_payment error:', rpcError);
        await supabase
          .from('payment_webhook_events')
          .update({ status: 'failed', error_log: rpcError.message })
          .eq('id', recordedEvent.id);
      } else {
        await supabase
          .from('payment_webhook_events')
          .update({ status: 'processed', processed_at: new Date().toISOString() })
          .eq('id', recordedEvent.id);
      }
    } else {
      // Ignored non-payment event (e.g. refund notifications or transfer events)
      if (recordedEvent) {
        await supabase
          .from('payment_webhook_events')
          .update({ status: 'ignored', processed_at: new Date().toISOString() })
          .eq('id', recordedEvent.id);
      }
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
