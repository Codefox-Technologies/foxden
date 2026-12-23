// Only public, local shell assets may enter Cache Storage. Never persist a page or API response.
const shell = "sechura-shell-v1";
const assets = ["/offline.html", "/brand/sechura-192.png", "/brand/sechura-512.png", "/manifest.webmanifest"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(shell).then((cache) => cache.addAll(assets)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("sechura-shell-") && key !== shell) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method !== "GET") {
    if (!self.navigator.onLine) event.respondWith(Response.error());
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("/offline.html", { cacheName: shell })));
  } else if (!url.search && assets.includes(url.pathname)) {
    event.respondWith(caches.match(request, { cacheName: shell }).then((res) => res || fetch(request)));
  }
});
self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    const device = await self.registration.pushManager.getSubscription();
    if (!device) return;
    const response = await fetch("/api/push/pending", {
      method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: device.endpoint }),
    });
    if (!response.ok) return;
    for (const { title, body, tag, url } of await response.json()) {
      await self.registration.showNotification(title, { body, tag, icon: "/brand/sechura-192.png", data: { url } });
    }
  })());
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  if (typeof url !== "string" || !/^\/(records\/[a-f0-9-]+|b\/[a-z0-9_.]+)$/i.test(url)) return;
  event.waitUntil((async () => {
    for (const client of await self.clients.matchAll({ type: "window" })) {
      if (new URL(client.url).pathname === url) return client.focus();
    }
    return self.clients.openWindow(url);
  })());
});
