// Diamond Pitch service worker: web push only (no offline caching yet).
self.addEventListener("push", (event) => {
  let msg = { title: "Diamond Pitch", body: "", url: "/notifications", tag: "dp" };
  try { msg = { ...msg, ...event.data.json() }; } catch { /* plain text or empty */ }
  event.waitUntil(self.registration.showNotification(msg.title, { body: msg.body, tag: msg.tag, icon: "/icon.svg", badge: "/icon.svg", data: { url: msg.url } }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = all.find((c) => c.url.startsWith(self.location.origin));
    if (open) { await open.focus(); return open.navigate(url); }
    return clients.openWindow(url);
  })());
});
