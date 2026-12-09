/* global self, URL */
self.addEventListener('push', event => {
  const payload = event.data?.json() ?? {}
  event.waitUntil(self.registration.showNotification(payload.title || 'Gym Nexus', {
    body: payload.body,
    icon: payload.icon || '/icons/icon-192x192.png',
    data: payload.data,
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = new URL(event.notification.data?.url || '/', self.location.origin)
  event.waitUntil(self.clients.openWindow(target.origin === self.location.origin ? target.href : '/'))
})
