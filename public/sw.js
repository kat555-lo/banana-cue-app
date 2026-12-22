// Offline cache so the app keeps working at venues with no signal.
const CACHE = "bananacue-v53";
const CORE = [
  "/", "/index.html", "/manifest.webmanifest", "/favicon.png", "/apple-touch-icon.png", "/icon-192.png",
  "/.netlify/images?url=/img/banana-cue-logo.jpg&w=162&fm=webp",
];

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
  // Shared presets always come from the network.
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) return;

  // Pages: network first, fall back to cache when offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res && res.ok) {
            try { await (await caches.open(CACHE)).put("/", res.clone()); } catch (_) {}
          }
          return res;
        })
        .catch(async () => (await caches.match("/")) || new Response("Offline and no cached Banana Cue shell is available.", {
          status: 503, headers: { "content-type": "text/plain; charset=utf-8" }
        }))
    );
    return;
  }

  // Same-origin assets and Google Fonts: cache first, refresh in background.
  if (url.origin === location.origin || /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(
      caches.match(req).then((hit) => {
        const net = fetch(req)
          .then((res) => {
            if (res && (res.ok || res.type === "opaque")) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => hit);
        return hit || net;
      })
    );
  }
});
