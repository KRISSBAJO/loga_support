// Shows notifications from the desk when its tab is closed or in the background.
//
// A message says what happened and where: { title, url, tag }. It never
// carries what someone wrote. Opening one says so to the server, which marks
// it read everywhere, and brings the desk forward at the right place.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // Something this desk did not send: shown as a plain nudge.
  }
  const title = typeof message.title === "string" && message.title ? message.title : "Something is waiting for you";
  event.waitUntil(
    self.registration.showNotification(title, {
      // The same thing told twice replaces itself instead of piling up.
      tag: typeof message.tag === "string" ? message.tag : undefined,
      renotify: typeof message.tag === "string",
      icon: "/logasupport.svg",
      requireInteraction: message.urgent === true,
      data: { url: message.url, tag: message.tag },
    }),
  );
});

/** Only ever a page of this desk, whatever the message said. */
function destination(url) {
  try {
    const asked = new URL(typeof url === "string" ? url : "/", self.location.origin);
    return self.location.origin + asked.pathname + asked.search + asked.hash;
  } catch {
    return self.location.origin + "/";
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = destination(data.url);
  event.waitUntil(
    (async () => {
      const activity = /^activity-(\d+)$/.exec(typeof data.tag === "string" ? data.tag : "");
      if (activity) {
        await fetch("/v1/staff/notifications/opened", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ activity_id: activity[1] }),
        }).catch(() => undefined);
      }
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of open) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        const moved = await client.navigate(target).catch(() => null);
        return (moved || client).focus();
      }
      return self.clients.openWindow(target);
    })(),
  );
});
