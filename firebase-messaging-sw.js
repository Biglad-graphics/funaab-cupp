// firebase-messaging-sw.js
// Place this file in your repo ROOT (same level as index.html)

importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyBXzf3nv-w_DpwBmBPP3bt9i35Rmzy1rKI',
  authDomain: 'funaab-cup.firebaseapp.com',
  projectId: 'funaab-cup',
  storageBucket: 'funaab-cup.firebasestorage.app',
  messagingSenderId: '211640179995',
  appId: '1:211640179995:web:5bd341ab14479ec4ff47be'
});

const messaging = firebase.messaging();

// Handle background messages (app closed or in background)
messaging.onBackgroundMessage(function(payload) {
  var notification = payload.notification || {};
  var data = payload.data || {};

  var title = notification.title || 'FUNAAB FA Cup';
  var body  = notification.body  || '';

  // Icon based on type
  var iconMap = {
    'goal':     'https://img.icons8.com/color/96/football2.png',
    'red-card': 'https://img.icons8.com/color/96/red-card.png',
    'match':    'https://img.icons8.com/color/96/stadium.png',
    'info':     'https://img.icons8.com/color/96/megaphone.png'
  };
  var icon = iconMap[data.type] || iconMap['info'];

  var options = {
    body: body,
    icon: icon,
    badge: 'https://img.icons8.com/color/96/football2.png',
    vibrate: [200, 100, 200],
    tag: 'funaab-' + Date.now(),
    data: { page: data.page || '' },
    actions: data.page ? [{ action: 'open', title: 'View' }] : []
  };

  return self.registration.showNotification(title, options);
});

// Handle notification click — open/focus the app and navigate to page
self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  var page = (event.notification.data && event.notification.data.page) || '';
  var url = self.location.origin + (page ? '/?page=' + page : '/');

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if (client.url.indexOf(self.location.origin) === 0 && 'focus' in client) {
          client.postMessage({ type: 'FCM_NAVIGATE', page: page });
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});
