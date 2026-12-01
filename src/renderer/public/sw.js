// Service worker for phone access. Its only job is showing notifications the computer pushes
// (see src/main/engine/push.ts); it caches nothing.
self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch {
    // Not ours: show the generic title below.
  }
  event.waitUntil(self.registration.showNotification(message.title || 'Fleet Pilot', { body: message.body || '', icon: './apple-touch-icon.png', data: { session: message.session || null } }))
})

// Tapping a notification brings Fleet Pilot to the front, or opens it, on the session it is about
// (see the phone part after `openSession` in src/lib/store.ts).
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const session = event.notification.data?.session
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
      if (!open[0]) return self.clients.openWindow(session ? `./?session=${encodeURIComponent(session)}` : './')
      if (session) open[0].postMessage({ type: 'openSession', session })
      return open[0].focus()
    }),
  )
})
