import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (anonKey && req.headers.get('apikey') !== anonKey) {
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

  const empId = typeof payload.empId === 'string' ? payload.empId : null;
  let query = supabase
    .from('push_subscriptions')
    .select('id,endpoint,p256dh,auth')
    .eq('active', true);
  if (empId) query = query.eq('emp_id', empId);

  const { data: subscriptions, error } = await query;
  if (error) {
    console.error('[push-send] Could not load active subscriptions:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const message = JSON.stringify({
    title: payload.title || 'HRBTC',
    body: payload.body || 'มีการแจ้งเตือนใหม่',
    tag: payload.tag || 'hrbtc-notification',
    data: { url: payload.url || '/' },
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
        queueId: payload.queueId,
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
  if (typeof payload.queueId === 'number') {
    const { error: queueUpdateError } = await supabase
      .from('push_dispatch_queue')
      .update({
        status: queueStatus,
        attempts: attempted,
        sent_at: sent > 0 ? new Date().toISOString() : null,
      })
      .eq('id', payload.queueId);
    if (queueUpdateError) {
      console.error('[push-send] Could not update queue status:', {
        queueId: payload.queueId,
        error: queueUpdateError.message,
      });
      return new Response(JSON.stringify({ error: 'Could not update push queue status' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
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
