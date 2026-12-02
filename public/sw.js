// Service worker: aplicația se deschide instant din cache și se actualizează în fundal.
// Datele (/api) vin mereu din rețea, nu din cache: o stare veche a stației ar înșela.
const CACHE = 'ev-charger-v2';
const SHELL = ['/', '/index.html', '/app.css', '/app.js', '/chart.js', '/i18n.js', '/manifest.webmanifest',
  '/img/icon-192.png', '/img/icon-512.png', '/img/icon-maskable-512.png', '/img/icon.svg', '/img/logo.svg', '/img/car-toy-side.png',
  '/fonts/inter-tight-normal-latin.woff2', '/fonts/inter-tight-normal-latin-ext.woff2'];

self.addEventListener('install', e => {
  // cache: 'reload' ocolește memoria HTTP a browserului: luăm sigur fișierele noi
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // pagina: din cache, iar în fundal se ia versiunea nouă (stale-while-revalidate)
  // navigarea spre aplicație folosește pagina din cache
  const key = e.request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html') ? '/index.html' : e.request;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(key);
    const fresh = fetch(e.request).then(res => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    }).catch(() => cached);
    return cached || fresh;
  }));
});

// notificările: serverul trimite titlul, textul și pagina de deschis (criptate)
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data?.json() ?? {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Stația EV', {
    body: d.body || '', tag: d.tag || 'ev', renotify: true,
    icon: '/img/icon-192.png', badge: '/img/icon-192.png',
    actions: (d.actions || []).slice(0, 2),
    data: { url: d.url || '/#/acum', session: d.session, lang: d.lang },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  // butonul unei mașini: o punem la sesiune fără să deschidem aplicația
  const car = /^car:(\d+)$/.exec(e.action || '');
  const session = e.notification.data?.session;
  if (car && session) {
    e.waitUntil(fetch(`/api/sessions/${session}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json', 'x-lang': e.notification.data?.lang ?? 'ro' }, body: JSON.stringify({ car_id: Number(car[1]) }),
    }).then(r => { if (!r.ok) throw new Error('parola'); return r.json(); }).then(s => self.registration.showNotification(`${s.car_name}: ${e.notification.data?.lang === 'en' ? 'logged' : 'notat'}`, {
      body: e.notification.data?.lang === 'en' ? (s.applied?.length ? `Its habits are set too: ${s.applied.join(', ')}.` : 'The session is logged for this car.') : (s.applied?.length ? `Am pus și obiceiurile ei: ${s.applied.join(', ')}.` : 'Sesiunea intră la ea în evidență.'),
      tag: 'connect', icon: '/img/icon-192.png', badge: '/img/icon-192.png', silent: true, data: { url: '/#/acum' },
    })).catch(() => self.clients.openWindow('/#/acum')));
    return;
  }
  const url = e.notification.data?.url || '/#/acum';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const w = list.find(c => new URL(c.url).origin === location.origin);
    if (w) { w.navigate(url).catch(() => {}); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
