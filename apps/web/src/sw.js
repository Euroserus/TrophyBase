// Keeps the whole app on the device, so it opens with no signal at all.
// __FILES__ and __VERSION__ are filled in by vite.config.ts.
const FILES = __FILES__;
const CACHE = "app-__VERSION__";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});

// A new version waits until the person agrees, so nothing changes under a judge's hands.
self.addEventListener("message", (e) => {
  if (e.data === "update") self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith("app-") && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/hub/")) return;
  const wanted = e.request.mode === "navigate" ? "/" : url.pathname;
  e.respondWith(caches.open(CACHE).then((c) => c.match(wanted)).then((hit) => hit ?? fetch(e.request)));
});
