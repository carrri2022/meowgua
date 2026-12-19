"use strict";

self.addEventListener("push", (event) => {
    let payload = {};
    const raw = event.data ? event.data.text() : "";
    try {
        payload = raw ? JSON.parse(raw) : {};
    } catch {
        payload = { body: raw };
    }

    const title = payload.title || "MeowGua water check-in";
    const options = {
        body: payload.body || "Your daily cat water update is ready.",
        tag: "meowgua-daily-water-checkin",
        data: { url: payload.url || "./" }
    };
    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const notificationData = event.notification.data || {};
    const scope = new URL(self.registration.scope);
    const requestedUrl = new URL(notificationData.url || "./", scope);
    const destination = requestedUrl.origin === scope.origin ? requestedUrl.href : scope.href;
    event.waitUntil((async() => {
        const clientsList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clientsList) {
            if (client.url === destination && "focus" in client) return client.focus();
        }
        return self.clients.openWindow(destination);
    })());
});
