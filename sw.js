// Service worker: l'app funziona offline. Cambia VERSION a ogni rilascio per aggiornare la cache.
const VERSION = 'formichina-v1.2.0';
const ASSETS = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './app.js', './util.js', './store.js', './calc.js', './charts.js', './csv.js', './xls.js', './sync.js',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png', './shortcut-add.png', './logo.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // Firebase e altri domini: sempre dalla rete
  // pagina: rete prima (per avere gli aggiornamenti), cache se offline
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put('./index.html', copy));
      return res;
    }).catch(() => caches.match('./index.html')));
    return;
  }
  // file statici: cache prima, poi rete
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return res;
  })));
});

// ---------- Notifica serale ----------
// Il servizio del Ricettario manda una "sveglia" vuota all'ora scelta: il testo lo compone il telefono
// leggendo i dati salvati qui (nessuna cifra passa dal servizio).
function readState() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('formichina', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        try {
          const r = req.result.transaction('kv', 'readonly').objectStore('kv').get('state');
          r.onsuccess = () => resolve(r.result || null);
          r.onerror = () => resolve(null);
        } catch { resolve(null); }
      };
    } catch { resolve(null); }
  });
}
const pad2 = (n) => String(n).padStart(2, '0');
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

self.addEventListener('push', (e) => {
  e.waitUntil(readState().then((st) => {
    const today = localToday();
    const spese = ((st && st.transactions) || []).filter((t) => !t.deleted && t.type === 'expense' && t.date === today);
    let body = 'Hai segnato le spese di oggi? Tocca per aggiungerle.';
    let url = './?action=add';
    if (spese.length) {
      const tot = spese.reduce((a, t) => a + (t.amount || 0), 0) / 100;
      body = `Oggi hai segnato ${spese.length === 1 ? '1 spesa' : spese.length + ' spese'} per ${tot.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' })}. Manca qualcosa?`;
      url = './';
    }
    return self.registration.showNotification('Formichina', {
      body, tag: 'formichina-sera', renotify: true, icon: './icon-192.png', badge: './icon-192.png', data: { url },
    });
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const c = list.find((w) => w.url.startsWith(self.registration.scope));
    if (c) return c.navigate(url).then((w) => (w || c).focus()).catch(() => c.focus());
    return self.clients.openWindow(url);
  }));
});
