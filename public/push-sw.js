/* Notifications de Jarvis (V0.23) : chargé par le service worker du Cockpit (workbox importScripts). */

// V0.40.1 : une nouvelle version prend la main dès son installation. Une version cassée (écran blanc) ne pouvait plus
// afficher le bouton « Mettre à jour » et restait coincée : désormais, rouvrir l'app suffit pour recevoir la correction.
self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('push', (event) => {
  let m = {}
  try { m = event.data ? event.data.json() : {} } catch { m = { body: event.data ? event.data.text() : '' } }
  event.waitUntil(self.registration.showNotification(m.title || 'Cockpit', {
    body: m.body || '',
    tag: m.tag || undefined,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: m.url || '' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const scope = self.registration.scope
  const target = new URL(event.notification.data && event.notification.data.url ? event.notification.data.url : '', scope).href
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const w of wins) {
      if (w.url.startsWith(scope)) { await w.focus(); if (target !== scope) w.navigate(target).catch(() => {}); return }
    }
    await self.clients.openWindow(target)
  })())
})
