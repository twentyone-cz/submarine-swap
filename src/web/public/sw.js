// Jen upozornění. Nic neukládá a do načítání stránky nezasahuje, takže nemůže podstrčit starou verzi.
addEventListener('install', () => self.skipWaiting());
addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
addEventListener('push', (event) => event.waitUntil(self.registration.showNotification('Submarine Swap 21', {
  body: 'Výměna čeká na tebe. Otevři ji a uvidíš, co je na řadě.', tag: 'swap21', renotify: true, icon: './icon-192.png',
})));
addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    const swap = open.find(({ url }) => url.includes('#')) ?? open[0];
    return swap ? swap.focus() : self.clients.openWindow('./');
  }));
});
