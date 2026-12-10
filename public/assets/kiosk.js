/* شاشة الحضور في الفرع: رمز QR متغير ورمز رقمي بديل. المفتاح السري يُقرأ من الرابط ثم يُحفظ على الجهاز ويُزال من شريط العنوان. */
(function () {
  'use strict';
  var STORE = 'hudhaifa.kioskKey';
  var m = /[#&]k=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  if (m) { try { localStorage.setItem(STORE, m[1]); } catch (e) { /* وضع التصفح الخاص */ } history.replaceState(null, '', location.pathname); }
  var key = m ? m[1] : (function () { try { return localStorage.getItem(STORE); } catch (e) { return null; } })();
  var $ = function (id) { return document.getElementById(id); };
  var timer = null, tick = null, until = 0, total = 30, offset = 0;

  function showError(text) {
    $('body').hidden = true;
    $('error').hidden = false;
    $('error').textContent = text;
  }
  function clock() {
    var t = new Date(Date.now() + offset);
    $('clock').textContent = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(t);
    $('date').textContent = new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }).format(t);
    var left = Math.max(0, until - Date.now());
    $('meter').style.width = (left / (total * 1000) * 100) + '%';
  }
  var TZ = 'Asia/Aden';
  function load() {
    clearTimeout(timer);
    fetch('/api/kiosk/qr', { headers: { 'x-kiosk-key': key, Accept: 'application/json' }, cache: 'no-store' }).then(function (r) {
      return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; });
    }).then(function (x) {
      if (!x.ok) {
        if (x.status === 403) { try { localStorage.removeItem(STORE); } catch (e) { /* */ } showError(x.d.error); return; }
        throw new Error(x.d && x.d.error);
      }
      var d = x.d;
      if (d.timezone) TZ = d.timezone;
      $('error').hidden = true; $('body').hidden = false;
      $('qr').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(d.svg);
      $('qr').hidden = false; $('spin').hidden = true;
      $('code').textContent = d.code.slice(0, 3) + ' ' + d.code.slice(3);
      total = d.seconds; until = Date.now() + d.expires_in * 1000;
      timer = setTimeout(load, Math.max(1000, d.expires_in * 1000 + 300));
      clock();
    }).catch(function () {
      // انقطاع مؤقت: نحاول بعد 5 ثوانٍ مع إبقاء آخر رمز ظاهراً حتى تنتهي صلاحيته
      if (Date.now() > until) { $('qr').hidden = true; $('spin').hidden = false; $('code').textContent = '------'; }
      timer = setTimeout(load, 5000);
    });
  }
  if (!key) { showError('افتح هذه الشاشة من الرابط الذي أنشأته الموارد البشرية في لوحة التحكم (الورديات والحضور ← شاشة الحضور في الفرع).'); return; }
  tick = setInterval(clock, 1000);
  load();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });

  // إبقاء الشاشة مضاءة
  var lock = null;
  function wake() { if (navigator.wakeLock && !lock) navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); }).catch(function () { /* */ }); }
  wake();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wake(); });
  $('fs').addEventListener('click', function () {
    var el = document.documentElement;
    if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen().catch(function () { /* */ });
  });
  document.addEventListener('fullscreenchange', function () { $('fs').hidden = !!document.fullscreenElement; });
})();
