import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-push-dispatch-secret',
};

function secretsMatch(expected: string, provided: string): boolean {
  if (!expected || expected.length !== provided.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return mismatch === 0;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const dispatchSecret = Deno.env.get('PUSH_DISPATCH_SECRET') || '';
  if (!dispatchSecret) {
    return new Response(JSON.stringify({ error: 'Push dispatch authentication is not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  if (!secretsMatch(dispatchSecret, req.headers.get('x-push-dispatch-secret') || '')) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const subject = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@hrbtc.local';
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY') || '';
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!privateKey || !supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Push secrets not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  const { data: vapidSetting, error: vapidSettingError } = await supabase
    .from('system_settings')
    .select('default_value')
    .eq('key_name', 'pushVapidPublicKey')
    .maybeSingle();
  if (vapidSettingError) {
    return new Response(JSON.stringify({ error: 'Could not load VAPID Public Key from system settings' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const publicKey = String(vapidSetting?.default_value || '').trim();
  if (!publicKey) {
    return new Response(JSON.stringify({ error: 'VAPID Public Key not configured in system settings' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);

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
  if (!Number.isSafeInteger(queueId) || queueId < 1) {
    return new Response(JSON.stringify({ error: 'Invalid queue ID' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const { data: queue, error: queueReadError } = await supabase
    .from('push_dispatch_queue')
    .select('id, emp_id, title, body, url, tag')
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
  if (!queue) {
    return new Response(JSON.stringify({ error: 'Notification is not queued or was already claimed' }), {
      status: 409,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const { data: claimedRows, error: claimError } = await supabase
    .from('push_dispatch_queue')
    .update({ status: 'processing' })
    .eq('id', queueId)
    .eq('status', 'queued')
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

  let query = supabase
    .from('push_subscriptions')
    .select('id,endpoint,p256dh,auth')
    .eq('active', true)
    .eq('client_type', 'mobile_pwa');
  if (queue.emp_id) query = query.eq('emp_id', queue.emp_id);

  const { data: subscriptions, error } = await query;
  if (error) {
    console.error('[push-send] Could not load active subscriptions:', error);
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
  const { error: queueUpdateError } = await supabase
    .from('push_dispatch_queue')
    .update({
      status: queueStatus,
      attempts: attempted,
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
