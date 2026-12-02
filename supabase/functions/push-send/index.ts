import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function tokensMatch(expected: string, provided: string): boolean {
  if (!expected || expected.length !== provided.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return mismatch === 0;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Supabase service configuration not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const supabase = createClient(supabaseUrl, serviceKey);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const queueId = Number(payload.queueId);
  const dispatchToken = typeof payload.dispatchToken === 'string' ? payload.dispatchToken : '';
  if (!Number.isSafeInteger(queueId) || queueId < 1) {
    return new Response(JSON.stringify({ error: 'Invalid queue ID' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(dispatchToken)) {
    return new Response(JSON.stringify({ error: 'Invalid dispatch token' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const { data: queue, error: queueReadError } = await supabase
    .from('push_dispatch_queue')
    .select('id, emp_id, title, body, url, tag, dispatch_token')
    .eq('id', queueId)
    .eq('status', 'queued')
    .maybeSingle();
  if (queueReadError) {
    console.error('[push-send] Could not load queued notification:', queueReadError);
    return new Response(JSON.stringify({ error: 'Could not load queued notification' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  if (!queue || !tokensMatch(String(queue.dispatch_token || ''), dispatchToken)) {
    return new Response(JSON.stringify({ error: 'Invalid or already used dispatch token' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const { data: claimedRows, error: claimError } = await supabase
    .from('push_dispatch_queue')
    .update({ status: 'processing', dispatch_token: null })
    .eq('id', queueId)
    .eq('status', 'queued')
    .eq('dispatch_token', dispatchToken)
    .select('id');
  if (claimError) {
    console.error('[push-send] Could not claim queued notification:', claimError);
    return new Response(JSON.stringify({ error: 'Could not claim queued notification' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  if (!Array.isArray(claimedRows) || claimedRows.length !== 1) {
    return new Response(JSON.stringify({ error: 'Notification was already claimed' }), {
      status: 409,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const markQueueFailed = async (errorCode: string, reason: string, error?: unknown) => {
    console.error('[push-send] ' + reason, error);
    const { error: updateError } = await supabase
      .from('push_dispatch_queue')
      .update({ status: 'failed', attempts: 0, error_code: errorCode })
      .eq('id', queueId)
      .eq('status', 'processing');
    if (updateError) {
      console.error('[push-send] Could not mark queue as failed:', {
        queueId,
        error: updateError.message,
      });
    }
  };

  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY') || '';
  if (!privateKey) {
    await markQueueFailed('VAPID_PRIVATE_KEY_MISSING', 'VAPID private key is not configured');
    return new Response(JSON.stringify({ error: 'VAPID private key not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const { data: vapidSetting, error: vapidSettingError } = await supabase
    .from('system_settings')
    .select('default_value')
    .eq('key_name', 'pushVapidPublicKey')
    .maybeSingle();
  if (vapidSettingError) {
    await markQueueFailed('VAPID_PUBLIC_KEY_LOOKUP_FAILED', 'Could not load VAPID Public Key from system settings:', vapidSettingError);
    return new Response(JSON.stringify({ error: 'Could not load VAPID Public Key from system settings' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const publicKey = String(vapidSetting?.default_value || '').trim();
  if (!publicKey) {
    await markQueueFailed('VAPID_PUBLIC_KEY_MISSING', 'VAPID Public Key is not configured in system settings');
    return new Response(JSON.stringify({ error: 'VAPID Public Key not configured in system settings' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    webpush.setVapidDetails(
      Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@hrbtc.local',
      publicKey,
      privateKey,
    );
  } catch (error) {
    await markQueueFailed('VAPID_CONFIGURATION_INVALID', 'Invalid VAPID configuration:', error);
    return new Response(JSON.stringify({ error: 'Invalid VAPID configuration' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  let query = supabase
    .from('push_subscriptions')
    .select('id,endpoint,p256dh,auth')
    .eq('active', true)
    .eq('client_type', 'mobile_pwa');
  if (queue.emp_id) query = query.eq('emp_id', queue.emp_id);

  const { data: subscriptions, error } = await query;
  if (error) {
    await markQueueFailed('SUBSCRIPTION_LOOKUP_FAILED', 'Could not load active subscriptions:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const notificationUrl = typeof queue.url === 'string' &&
    queue.url.startsWith('/') && !queue.url.startsWith('//') ? queue.url : '/';
  const message = JSON.stringify({
    title: queue.title || 'HRBTC',
    body: queue.body || 'มีการแจ้งเตือนใหม่',
    tag: queue.tag || 'hrbtc-notification',
    data: { url: notificationUrl },
  });

  let sent = 0;
  let failed = 0;
  let attempted = 0;
  let deliveryErrorCode = '';
  for (const subscription of subscriptions || []) {
    attempted++;
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        },
      }, message);
      sent++;
    } catch (sendError: any) {
      failed++;
      const statusCode = sendError?.statusCode;
      deliveryErrorCode = Number.isInteger(statusCode)
        ? 'WEB_PUSH_HTTP_' + statusCode
        : 'WEB_PUSH_DELIVERY_FAILED';
      console.error('[push-send] Delivery failed:', {
        queueId,
        subscriptionId: subscription.id,
        statusCode,
      });
      if (statusCode === 404 || statusCode === 410) {
        const { error: deactivateError } = await supabase
          .from('push_subscriptions')
          .update({ active: false })
          .eq('id', subscription.id);
        if (deactivateError) {
          console.error('[push-send] Could not deactivate expired subscription:', {
            subscriptionId: subscription.id,
            error: deactivateError.message,
          });
        }
      }
    }
  }

  const queueStatus = sent === 0 ? 'failed' : failed > 0 ? 'partial' : 'sent';
  const errorCode = sent === 0
    ? attempted === 0 ? 'NO_ACTIVE_SUBSCRIPTIONS' : deliveryErrorCode || 'WEB_PUSH_DELIVERY_FAILED'
    : failed > 0 ? 'PARTIAL_DELIVERY' : null;
  const { error: queueUpdateError } = await supabase
    .from('push_dispatch_queue')
    .update({
      status: queueStatus,
      attempts: attempted,
      error_code: errorCode,
      sent_at: sent > 0 ? new Date().toISOString() : null,
    })
    .eq('id', queueId)
    .eq('status', 'processing');
  if (queueUpdateError) {
    console.error('[push-send] Could not update queue status:', {
      queueId,
      error: queueUpdateError.message,
    });
    return new Response(JSON.stringify({ error: 'Could not update push queue status' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({
    status: queueStatus,
    sent,
    attempted,
    failed,
  }), {
    status: sent === 0 && attempted > 0 ? 502 : 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
