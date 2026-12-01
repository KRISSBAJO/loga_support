// Shows notifications from the desk when its tab is closed or in the background.
//
// A message says what happened and where: { title, url, tag, badge, alertId }.
// It never carries what someone wrote. Opening one says so to the server,
// which marks it read everywhere, and brings the desk forward at the right
// place. An alert can be acknowledged from the notification itself.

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
  const alertId = typeof message.alertId === "string" && /^[0-9a-f-]{36}$/.test(message.alertId) ? message.alertId : null;
  const replyTo = typeof message.replyTo === "string" && /^\d{1,18}$/.test(message.replyTo) ? message.replyTo : null;
  // A teammate's words can be answered from the notification, where the browser offers a text box (Chrome).
  const actions = alertId
    ? [{ action: "acknowledge", title: "Acknowledge" }, { action: "open", title: "Open" }]
    : replyTo
      ? [{ action: "reply", type: "text", title: "Reply", placeholder: "Reply to your team" }, { action: "open", title: "Open" }]
      : [];
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        // The same thing told twice replaces itself instead of piling up.
        tag: typeof message.tag === "string" ? message.tag : undefined,
        renotify: typeof message.tag === "string",
        icon: "/logasupport.svg",
        requireInteraction: message.urgent === true,
        actions,
        data: { url: message.url, tag: message.tag, alertId, replyTo },
      }),
      // The unread count on the installed app's icon, where the browser shows one.
      typeof message.badge === "number" && self.navigator.setAppBadge
        ? (message.badge > 0 ? self.navigator.setAppBadge(message.badge) : self.navigator.clearAppBadge()).catch(() => undefined)
        : Promise.resolve(),
    ]),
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
  // Acknowledged from the notification: the alert stops escalating, and nothing opens.
  if (event.action === "acknowledge" && typeof data.alertId === "string") {
    event.waitUntil(
      fetch(`/v1/agent/alerts/${data.alertId}/acknowledge`, { method: "POST", credentials: "same-origin" }).then(
        (answer) => (answer.ok ? undefined : self.clients.openWindow(target)),
        () => self.clients.openWindow(target),
      ),
    );
    return;
  }
  // Answered from the notification: sent where it belongs, and nothing opens. Without a text box, it opens instead.
  if (event.action === "reply" && typeof data.replyTo === "string" && typeof event.reply === "string" && event.reply.trim()) {
    event.waitUntil(
      fetch(`/v1/agent/activity/${data.replyTo}/reply`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: event.reply.trim() }),
      }).then(
        (answer) => (answer.ok ? undefined : self.clients.openWindow(target)),
        () => self.clients.openWindow(target),
      ),
    );
    return;
  }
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
