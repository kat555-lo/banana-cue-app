// Offline cache so the app keeps working at venues with no signal.
const CACHE = "bananacue-v78-stream";
const CACHE_MAX_ENTRIES = 24;
const CORE = [
  "/", "/index.html", "/manifest.webmanifest", "/favicon.png", "/apple-touch-icon.png", "/icon-192.png",
  "/.netlify/images?url=/img/banana-cue-logo.jpg&w=162&fm=webp",
];
const CORE_KEYS = new Set(CORE.map((path) => {
  const url = new URL(path, self.location.origin);
  return `${url.pathname}${url.search}`;
}));
let cacheWriteQueue = Promise.resolve();

function isCacheable(url) {
  if (url.origin === self.location.origin) return CORE_KEYS.has(`${url.pathname}${url.search}`);
  return url.protocol === "https:" && /^(fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(url.hostname);
}

function putBounded(cache, request, response) {
  const write = cacheWriteQueue.then(async () => {
    await cache.put(request, response);
    const keys = await cache.keys();
    const excess = keys.length - CACHE_MAX_ENTRIES;
    if (excess > 0) {
      const removable = keys.filter((key) => {
        const url = new URL(key.url);
        return url.origin !== self.location.origin || !CORE_KEYS.has(`${url.pathname}${url.search}`);
      });
      await Promise.all(removable.slice(0, excess).map((key) => cache.delete(key)));
    }
  });
  cacheWriteQueue = write.catch(() => {});
  return write;
}

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Shared presets and account APIs always come from the network.
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) return;

  // Pages: network first, fall back to the single cached app shell.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res && res.ok) {
            try { await putBounded(await caches.open(CACHE), "/", res.clone()); } catch (_) {}
          }
          return res;
        })
        .catch(async () => (await (await caches.open(CACHE)).match("/")) || new Response("Offline and no cached Banana Cue shell is available.", {
          status: 503, headers: { "content-type": "text/plain; charset=utf-8" }
        }))
    );
    return;
  }

  // Cache only the fixed app shell and Google Fonts; leave all other URLs network-only.
  if (!isCacheable(url)) return;
  const cachePromise = caches.open(CACHE);
  const update = fetch(req).then(async (res) => {
    if (res && (res.ok || res.type === "opaque")) {
      const cache = await cachePromise;
      await putBounded(cache, req, res.clone());
    }
    return res;
  });
  e.waitUntil(update.then(() => undefined, () => undefined));
  e.respondWith(cachePromise.then((cache) => cache.match(req)).then((hit) => hit || update));
});
