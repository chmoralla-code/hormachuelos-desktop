// The phone app's shell cache.
//
// Network-first on purpose: the app talks to Supabase live, and a stale shell
// would keep old UI around after a deploy. The cache only answers when the
// network is gone, so the app still opens with the last good build.
const CACHE = "hormachuelos-phone-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;

  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const copy = response.clone();
          caches
            .open(CACHE)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return response;
      } catch (error) {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const shell = await caches.match("/app/");
          if (shell) return shell;
        }
        throw error;
      }
    })()
  );
});

// Tapping a question notification brings the app back to the front, where the
// question card is waiting in the chat.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => client.url.includes("/app"));
      if (open) return open.focus();
      return self.clients.openWindow("/app/");
    })()
  );
});
