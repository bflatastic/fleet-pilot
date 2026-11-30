// Service worker for phone access. Its only job is showing notifications the computer pushes
// (see src/main/engine/push.ts); it caches nothing.
self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch {
    // Not ours: show the generic title below.
  }
  event.waitUntil(self.registration.showNotification(message.title || 'Fleet Pilot', { body: message.body || '', icon: './apple-touch-icon.png' }))
})

// Tapping a notification brings Fleet Pilot to the front, or opens it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow('./'))))
})
