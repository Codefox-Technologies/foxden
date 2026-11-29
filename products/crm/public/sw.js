/* Fennec service worker: web-push display + click-through. */

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Fennec";
  // Each action button opens its own URL; the notification keeps a map from
  // action name to URL, because the platform hands back only the name.
  const actions = Array.isArray(data.actions) ? data.actions : [];
  const actionUrls = {};
  for (const a of actions) actionUrls[a.action] = a.url;
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      icon: "/icon.png",
      badge: "/icon.png",
      // A tag makes a repeat replace the one already showing instead of
      // stacking; renotify so the replacement still buzzes.
      ...(data.tag ? { tag: data.tag, renotify: true } : {}),
      ...(actions.length ? { actions: actions.map((a) => ({ action: a.action, title: a.title })) } : {}),
      data: { url: data.url || "/", actions: actionUrls },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  // A button's own URL when a button was pressed, the notification's otherwise.
  const url = (event.action && data.actions && data.actions[event.action]) || data.url || "/";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return clients.openWindow(url);
    }),
  );
});
