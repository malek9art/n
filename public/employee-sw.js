/* عامل خدمة بوابة الموظف: يعرض إشعارات الجوال فقط ولا يخزّن أي بيانات (لا cache). */
'use strict';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'بوابة الموظف', {
    body: d.body || 'لديك إشعار جديد.',
    icon: '/assets/logo.png',
    badge: '/favicon.png',
    dir: 'rtl',
    lang: 'ar',
    tag: d.tag || undefined,
    data: { url: d.url || '/employee#/notifications' },
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || '/employee';
  if (url.indexOf('/employee') !== 0) url = '/employee'; // لا نفتح إلا صفحات البوابة
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(self.location.origin + '/employee') === 0 && 'focus' in c) { c.navigate(url); return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
