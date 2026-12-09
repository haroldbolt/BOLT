const orderPath = /^\/pedido\/[A-Za-z0-9_-]{1,150}$/;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let alert;
  try { alert = event.data?.json(); } catch { return; }
  if (!alert || typeof alert.title !== 'string' || typeof alert.body !== 'string' ||
      typeof alert.tag !== 'string' || typeof alert.path !== 'string' || !orderPath.test(alert.path)) return;
  event.waitUntil(self.registration.showNotification(alert.title, {
    body: alert.body,
    icon: '/icons/bolt-192.png',
    tag: alert.tag,
    renotify: false,
    data: { path: alert.path },
  }));
});

self.addEventListener('notificationclick', event => {
  const path = event.notification.data?.path;
  event.notification.close();
  if (typeof path !== 'string' || !orderPath.test(path)) return;
  event.waitUntil((async () => {
    const url = new URL(path, self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url === url);
    if (existing) return existing.focus();
    return self.clients.openWindow(url);
  })());
});
