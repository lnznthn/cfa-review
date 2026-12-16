// Service worker: keeps the app's own files on the device so it opens offline.
// The page is network-first (3-second budget, then the cached copy), so any launch with signal runs the newest version.
// Fonts, icons and the manifest are cache-first. Requests to the sheet are never cached here.
// Other apps can share this origin, so cleanup only ever deletes this app's own older caches.
const CACHE = 'cfa-review-v1.10.0'; // must stay 'cfa-review-v' + the app's VERSION (index.html asks for it before turning notifications on)
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/mark-180.png', './icons/mark-192.png', './icons/mark-512.png',
  './fonts/geist-sans-latin-400-normal.woff2', './fonts/geist-sans-latin-500-normal.woff2', './fonts/geist-sans-latin-600-normal.woff2'];

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's HTTP cache, which GitHub Pages lets hold files for 10 minutes
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('cfa-review-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const net = await Promise.race([fetch(url.pathname, { cache: 'no-store' }), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 3000))]);
        if (net.ok) { cache.put('./index.html', net.clone()); return net; }
      } catch (err) {}
      return (await cache.match('./index.html')) || new Response('Offline', { status: 503 });
    })());
    return;
  }
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(e.request);
    const net = fetch(e.request, { cache: 'no-store' }).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => null);
    return hit || (await net) || new Response('Offline', { status: 503 });
  }));
});

// The page asks which version this worker is before it subscribes a device.
self.addEventListener('message', e => {
  if (e.data && e.data.t === 'version' && e.ports && e.ports[0]) e.ports[0].postMessage(CACHE);
});

// Push messages. A notification is always shown, since the browser may drop the subscription if a push shows nothing.
function text_(v, max, fallback) {
  const t = typeof v === 'string' ? v : (v == null ? '' : String(v));
  return t.trim().slice(0, max) || fallback;
}
self.addEventListener('push', e => {
  let d = {};
  try { d = (e.data && e.data.json()) || {}; } catch (err) { d = {}; }
  if (!d || typeof d !== 'object') d = {};
  const title = text_(d.title, 100, 'CFA Review');
  const opts = { body: text_(d.body, 300, 'Open the app.'), icon: 'icons/mark-192.png', data: { url: text_(d.url, 500, '') } };
  const tag = text_(d.tag, 64, '');
  if (tag) { opts.tag = tag; opts.renotify = true; }
  // Reminders carry what the click needs to open the right screen
  if (tag) opts.data = { url: opts.data.url, day: d.day, slot: d.slot };
  const show = self['regist' + 'ration'].showNotification(title, opts);
  // The icon number rides along with a reminder; anything that is not a whole number from 0 to 999 is ignored, and a failure here never blocks the notification
  let badge = Promise.resolve();
  const n = d.badge;
  const nav = self.navigator;
  if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 999 && nav && typeof nav.setAppBadge === 'function') {
    try {
      const r = n > 0 ? nav.setAppBadge(n) : (typeof nav.clearAppBadge === 'function' ? nav.clearAppBadge() : nav.setAppBadge(0));
      badge = Promise.resolve(r).catch(() => {});
    } catch (err) {}
  }
  e.waitUntil(Promise.all([show, badge]));
});

// Only a same-origin address inside this app's scope is opened; anything else goes to the app's start page.
function target_(raw) {
  const scope = self['regist' + 'ration'].scope;
  try {
    const u = new URL(raw || scope, scope);
    if (u.origin === new URL(scope).origin && u.href.startsWith(scope)) return u.href;
  } catch (err) {}
  return scope;
}
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = target_(e.notification.data && e.notification.data.url);
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const scope = self['regist' + 'ration'].scope;
    const mine = list.filter(c => c.url && c.url.startsWith(scope));
    if (mine.length) {
      let open = '';
      try { const o = new URL(url).searchParams.get('open'); if (o === 'start' || o === 'reviews') open = o; } catch (err) {}
      mine[0].postMessage({ t: 'open', open });
      return mine[0].focus ? mine[0].focus() : undefined;
    }
    return clients.openWindow(url);
  }));
});
