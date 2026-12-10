/* Hanasu Cards service worker: network first, cache fallback, so the app works offline after one online visit.
   The app's own files are always revalidated with the server (the host lets browsers keep them for 10 minutes otherwise),
   so a deploy shows up on the next online load. */
const CACHE = 'hanasu-v9';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'lessons.js', 'strokes.js', 'kana.js', 'kanji-data.js', 'manifest.webmanifest', 'icon.svg', 'apple-touch-icon.png', 'icon-512.png', 'icon-192.png', 'icon-32.png', 'favicon.ico', 'decks/index.json', 'audio/index.json'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const fresh = u => new Request(u, { cache: 'reload' });
    await cache.addAll(SHELL.map(fresh));
    try { const decks = await (await fetch('decks/index.json', { cache: 'no-cache' })).json(); await cache.addAll(decks.map(f => fresh('decks/' + f))); } catch {}
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && !k.startsWith('hanasu-audio-')) await caches.delete(k); // the page owns the audio cache
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const sameOrigin = url.origin === location.origin;
  const qrLib = url.hostname === 'cdnjs.cloudflare.com';
  if (!sameOrigin && !qrLib) return;
  if (sameOrigin && /\/audio\/.+\.mp3$/.test(url.pathname)) return; // voice clips: the page stores these itself (app.js, AUDIO_CACHE)
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(sameOrigin ? new Request(e.request.url, { cache: 'no-cache' }) : e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      if (e.request.mode === 'navigate') return cache.match('index.html');
      throw new Error('offline');
    }
  })());
});
