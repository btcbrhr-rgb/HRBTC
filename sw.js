const CACHE_VERSION = 'hrbtc-pwa-v12';
const APP_SHELL = [
  '/',
  '/index.html',
  '/config.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/badge-96.png'
];

function createOfflineNavigationResponse() {
  return new Response(
    '<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ไม่สามารถเชื่อมต่อระบบได้</title></head><body><main><h1>ไม่สามารถเชื่อมต่อระบบได้</h1><p>กรุณาตรวจสอบอินเทอร์เน็ต แล้วลองโหลดหน้าใหม่อีกครั้ง</p></main></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function (cache) {
      return Promise.all(APP_SHELL.map(function (url) {
        return fetch(new Request(url, { cache: 'reload' })).then(function (response) {
          if (response && response.ok) {
            return cache.put(url, response);
          }
          return cache.add(url);
        });
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys
        .filter(function (key) { return key !== CACHE_VERSION; })
        .map(function (key) { return caches.delete(key); }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('push', function (event) {
  var payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    payload = { title: 'HRBTC', body: 'มีการแจ้งเตือนใหม่' };
  }

  var notifTitle = String(payload.title || 'HRBTC').trim() || 'HRBTC';
  var notifBody = String(payload.body || 'มีการแจ้งเตือนใหม่').trim() || 'มีการแจ้งเตือนใหม่';
  var notifData = payload.data || { url: '/index.html?mode=employee&hrbtc_page=home' };
  var notifTag = payload.tag || 'hrbtc-notification';

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(notifTitle, {
        body: notifBody,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data: notifData,
        tag: notifTag,
        vibrate: [200, 100, 200],
        timestamp: Date.now(),
        renotify: true
      }).catch(function () {
        return self.registration.showNotification(notifTitle, {
          body: notifBody,
          data: notifData,
          tag: notifTag
        });
      }),
      clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
        clientList.forEach(function (client) {
          try {
            client.postMessage({
              type: 'HRBTC_PUSH_RECEIVED',
              tag: payload.tag || '',
              queueId: payload.data && payload.data.queueId ? payload.data.queueId : null
            });
          } catch (e) {}
        });
      })
    ])
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var notifData = event.notification && event.notification.data ? event.notification.data : {};
  var targetUrl = notifData.url ? notifData.url : '/index.html?mode=employee&hrbtc_page=home';
  var queueId = notifData.queueId || null;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      var resolvedTarget = new URL(targetUrl, self.location.origin);
      if (queueId) {
        resolvedTarget.searchParams.set('push_queue_id', String(queueId));
      }
      var appShellPaths = ['/', '/index.html', '/employee.html'];
      var targetIsAppShell = appShellPaths.indexOf(resolvedTarget.pathname) >= 0;
      var targetPage = resolvedTarget.searchParams.get('hrbtc_page') || '';
      var openNotifications = resolvedTarget.searchParams.get('open_notifications') === '1';

      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        var clientOriginUrl = null;
        try {
          clientOriginUrl = new URL(client.url);
        } catch (e) {
          clientOriginUrl = null;
        }
        if (!clientOriginUrl || clientOriginUrl.origin !== resolvedTarget.origin) continue;
        var clientMatchesTarget = clientOriginUrl.href === resolvedTarget.href ||
          (targetIsAppShell && appShellPaths.indexOf(clientOriginUrl.pathname) >= 0);
        if (clientMatchesTarget && 'focus' in client) {
          return client.focus().then(function (focusedClient) {
            try {
              (focusedClient || client).postMessage({
                type: 'HRBTC_PUSH_CLICKED',
                url: resolvedTarget.href,
                page: targetPage,
                queueId: queueId,
                openNotifications: openNotifications
              });
            } catch (e) {}
            return focusedClient || client;
          }).catch(function () {
            if (clients.openWindow) return clients.openWindow(resolvedTarget.href);
          });
        }
      }
      if (clients.openWindow) return clients.openWindow(resolvedTarget.href);
    })
  );
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  if (event.request.cache === 'only-if-cached' && event.request.mode !== 'same-origin') return;

  var url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;
  if (event.request.mode !== 'navigate' && url.pathname === '/' && url.search) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then(function (response) {
        if (!response || response.type === 'error') {
          return caches.match('/index.html').then(function (cached) {
            return cached || createOfflineNavigationResponse();
          });
        }
        if (response.ok) {
          var copy = response.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put('/index.html', copy);
          });
        }
        return response;
      }).catch(function (error) {
        console.warn('[PWA] Navigation request failed; using offline fallback:', error);
        return caches.match('/index.html').then(function (cached) {
          return cached || createOfflineNavigationResponse();
        }).catch(function (cacheError) {
          console.error('[PWA] Offline shell lookup failed:', cacheError);
          return createOfflineNavigationResponse();
        });
      })
    );
    return;
  }

  function createSubresourceOfflineFallback() {
    var accept = '';
    try { accept = event.request.headers.get('accept') || ''; } catch (e) {}
    if (event.request.destination === 'document' || accept.indexOf('text/html') !== -1) {
      return caches.match('/index.html').then(function (shell) {
        return shell || createOfflineNavigationResponse();
      }).catch(function () {
        return createOfflineNavigationResponse();
      });
    }
    return new Response('', { status: 503, statusText: 'Offline' });
  }

  event.respondWith(
    caches.match(event.request).then(function (cached) {
      var network = fetch(event.request).then(function (response) {
        if (!response || response.type === 'error') {
          return cached || createSubresourceOfflineFallback();
        }
        if (response.ok) {
          var copy = response.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put(event.request, copy);
          });
        }
        return response;
      }).catch(function () {
        return cached || createSubresourceOfflineFallback();
      });
      return cached || network;
    }).catch(function () {
      return createSubresourceOfflineFallback();
    })
  );
});
