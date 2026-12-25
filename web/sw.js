/* Включает изоляцию страницы (COOP/COEP) на обычном хостинге, где заголовки задать нельзя. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const r = e.request; if (r.cache === 'only-if-cached' && r.mode !== 'same-origin') return;
  e.respondWith(fetch(r).then(a => {
    if (!a.status) return a; const h = new Headers(a.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(a.body, { status: a.status, statusText: a.statusText, headers: h });
  }));
});
