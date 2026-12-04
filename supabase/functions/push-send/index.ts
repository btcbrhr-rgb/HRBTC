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

function decodeVapidKey(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '');
    const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function encodeVapidKey(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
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

  const { data: serverConfig, error: serverConfigError } = await supabase
    .from('push_server_config')
    .select('vapid_public_key,vapid_private_key,vapid_subject,enabled')
    .eq('id', 1)
    .maybeSingle();
  if (serverConfigError && !/does not exist|schema cache/i.test(String(serverConfigError.message || ''))) {
    await markQueueFailed('PUSH_CONFIG_LOOKUP_FAILED', 'Could not load push_server_config:', serverConfigError);
    return new Response(JSON.stringify({ error: 'Could not load Push configuration' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  if (serverConfig && serverConfig.enabled === false) {
    await markQueueFailed('PUSH_DISABLED_BY_ADMIN', 'Web Push notifications are paused in Admin Settings');
    return new Response(JSON.stringify({ status: 'failed', error: 'PUSH_DISABLED_BY_ADMIN' }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const privateKey = String(serverConfig?.vapid_private_key || '').trim() || Deno.env.get('VAPID_PRIVATE_KEY') || '';
  if (!privateKey) {
    await markQueueFailed('VAPID_PRIVATE_KEY_MISSING', 'VAPID private key is not configured');
    return new Response(JSON.stringify({ error: 'VAPID private key not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  let publicKey = String(serverConfig?.vapid_public_key || '').trim();
  if (!publicKey) {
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
    publicKey = String(vapidSetting?.default_value || '').trim();
  }
  if (!publicKey) {
    await markQueueFailed('VAPID_PUBLIC_KEY_MISSING', 'VAPID Public Key is not configured');
    return new Response(JSON.stringify({ error: 'VAPID Public Key not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const publicBytes = decodeVapidKey(publicKey);
  if (!publicBytes || publicBytes.length !== 65 || publicBytes[0] !== 4) {
    await markQueueFailed('VAPID_PUBLIC_KEY_INVALID', 'VAPID Public Key must be an uncompressed P-256 key');
    return new Response(JSON.stringify({ error: 'Invalid VAPID Public Key format' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const privateBytes = decodeVapidKey(privateKey);
  if (!privateBytes || privateBytes.length !== 32) {
    await markQueueFailed('VAPID_PRIVATE_KEY_INVALID', 'VAPID Private Key must be a 32-byte base64url key');
    return new Response(JSON.stringify({ error: 'Invalid VAPID Private Key format' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const x = encodeVapidKey(publicBytes.slice(1, 33));
  const y = encodeVapidKey(publicBytes.slice(33, 65));
  try {
    const cryptoPublicKey = await crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x, y, ext: true, key_ops: ['verify'] },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const cryptoPrivateKey = await crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x, y, d: encodeVapidKey(privateBytes), ext: true, key_ops: ['sign'] },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoPrivateKey,
      challenge,
    );
    const pairMatches = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoPublicKey,
      signature,
      challenge,
    );
    if (!pairMatches) {
      await markQueueFailed('VAPID_KEY_PAIR_MISMATCH', 'VAPID Public and Private Keys do not match');
      return new Response(JSON.stringify({ error: 'VAPID Public and Private Keys do not match' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  } catch (error) {
    await markQueueFailed('VAPID_KEY_PAIR_INVALID', 'Could not validate VAPID key pair:', error);
    return new Response(JSON.stringify({ error: 'Could not validate VAPID key pair' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const rawSubject = String(serverConfig?.vapid_subject || '').trim() ||
    Deno.env.get('VAPID_SUBJECT') ||
    'mailto:admin@hrbtc.local';
  const vapidSubject = /^(mailto:|https?:\/\/)/i.test(rawSubject)
    ? rawSubject
    : 'mailto:' + rawSubject;

  try {
    webpush.setVapidDetails(
      vapidSubject,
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
    .select('id,emp_id,endpoint,p256dh,auth')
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

  let disabledAnnouncementEmps = new Set<string>();
  if (!queue.emp_id) {
    const { data: prefs } = await supabase
      .from('employee_notification_prefs')
      .select('emp_id')
      .eq('announcement', false);
    if (Array.isArray(prefs)) {
      disabledAnnouncementEmps = new Set(
        prefs.map((p) => String(p.emp_id || '').trim().toUpperCase()).filter(Boolean),
      );
    }
  }

  const notificationUrl = typeof queue.url === 'string' &&
    queue.url.startsWith('/') && !queue.url.startsWith('//') ? queue.url : '/';
  const message = JSON.stringify({
    title: queue.title || 'HRBTC',
    body: queue.body || 'มีการแจ้งเตือนใหม่',
    tag: queue.tag || 'hrbtc-notification',
    data: {
      url: notificationUrl,
      queueId: queue.id,
      tag: queue.tag || 'hrbtc-notification',
    },
  });

  let sent = 0;
  let failed = 0;
  let attempted = 0;
  let deliveryErrorCode = '';
  const subscriptionList = (subscriptions || []).filter((subscription) => {
    if (queue.emp_id) return true;
    const empKey = String(subscription.emp_id || '').trim().toUpperCase();
    return empKey && empKey !== 'ADMIN' && !disabledAnnouncementEmps.has(empKey);
  });
  const batchSize = 10;
  for (let i = 0; i < subscriptionList.length; i += batchSize) {
    const batch = subscriptionList.slice(i, i + batchSize);
    await Promise.allSettled(batch.map(async (subscription) => {
      attempted++;
      try {
        await webpush.sendNotification({
          endpoint: subscription.endpoint,
          keys: {
            p256dh: subscription.p256dh,
            auth: subscription.auth,
          },
        }, message, {
          TTL: 86400,
          urgency: 'high',
        });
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
    }));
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
