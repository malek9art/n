/* تثبيت التطبيق (PWA): خدمة كشف + ثلاثة مكونات (زر، شريط، نافذة تعليمات). يعتمد على UI و Icons.
 *
 *   PwaInstall.init({ app: 'بوابة الموظف', key: 'emp' })
 *   PwaInstall.button({ className, compact })  → زر يظهر فقط عندما يكون التثبيت ممكناً وغير مثبّت
 *   PwaInstall.banner({ delay })                → شريط سفلي قابل للإغلاق (يعود بعد 3 أيام ما دام غير مثبّت)
 *   PwaInstall.showModal()                      → تعليمات حسب المنصة (آيفون/آيباد/ماك سفاري/أندرويد بلا نافذة تثبيت)
 *
 * الكشف:
 *  - مثبّت: display-mode (standalone / minimal-ui / fullscreen / window-controls-overlay) أو navigator.standalone (iOS)
 *    أو فتحه من تطبيق أندرويد، أو حدث appinstalled في هذه الجلسة.
 *  - Android وWindows وmacOS وLinux على Chrome/Edge/Samsung: حدث beforeinstallprompt → نافذة التثبيت الأصلية.
 *  - iPhone/iPad (كل المتصفحات تستخدم WebKit) وmacOS Safari: لا توجد نافذة برمجية → تعليمات مصوّرة بالأيقونات.
 *  - Chrome/Edge/Samsung بلا beforeinstallprompt بعد مهلة قصيرة (يحجبه المتصفح بعد رفض سابق أو لأسباب داخلية):
 *    تعليمات التثبيت من قائمة المتصفح، ما لم نعرف أنه مثبّت (getInstalledRelatedApps أو تثبيت سابق من هذا المتصفح).
 *  - Firefox على الحاسوب لا يدعم تثبيت المواقع → لا يظهر أي زر (لا نعرض ما لا يمكن تنفيذه).
 */
(function () {
  'use strict';
  var el = UI.el;
  function icon(name, size) { var s = document.createElement('span'); s.className = 'i'; s.innerHTML = window.Icons.svg(name, size || 18); return s.firstChild; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } return null; }

  var cfg = { app: 'التطبيق', key: 'app' };
  var deferred = null;          // حدث beforeinstallprompt المؤجَّل
  var installedNow = false;     // ثُبّت في هذه الجلسة
  var fallbackReady = false;    // مرّت المهلة دون beforeinstallprompt
  var relatedInstalled = false; // المتصفح يُبلغ أن التطبيق مثبّت (getInstalledRelatedApps)
  var FALLBACK_MS = 2500;
  var listeners = [];

  function ua() { return navigator.userAgent || ''; }
  /** المنصة: ios | ipados | android | windows | macos | linux | other */
  function platform() {
    var u = ua();
    if (/iPhone|iPod/.test(u)) return 'ios';
    if (/iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1)) return 'ipados'; // iPadOS يعرّف نفسه كـ Mac
    if (/Android/i.test(u)) return 'android';
    if (/Windows/i.test(u)) return 'windows';
    if (/Macintosh|Mac OS X/.test(u)) return 'macos';
    if (/Linux|CrOS/i.test(u)) return 'linux';
    return 'other';
  }
  /** المتصفح: safari | chrome | edge | samsung | firefox | other */
  function browser() {
    var u = ua();
    if (/SamsungBrowser/i.test(u)) return 'samsung';
    if (/Edg(e|A|iOS)?\//.test(u)) return 'edge';
    if (/Firefox|FxiOS/i.test(u)) return 'firefox';
    if (/Chrome|CriOS|Chromium/i.test(u)) return 'chrome';
    if (/Safari/i.test(u)) return 'safari';
    return 'other';
  }
  function isInstalled() {
    if (installedNow) return true;
    var mm = window.matchMedia;
    var modes = ['standalone', 'minimal-ui', 'fullscreen', 'window-controls-overlay'];
    for (var i = 0; i < modes.length; i++) if (mm && mm('(display-mode: ' + modes[i] + ')').matches) return true;
    if (navigator.standalone === true) return true;
    return document.referrer.indexOf('android-app://') === 0;
  }
  function chromium() { var b = browser(); return b === 'chrome' || b === 'edge' || b === 'samsung'; }
  /** مثبّت على الأرجح رغم فتحه في تبويب متصفح: المتصفح لا يرسل beforeinstallprompt لتطبيق مثبّت */
  function likelyInstalled() { return relatedInstalled || store('pwa_installed_' + cfg.key) === '1'; }
  /** طريقة التثبيت المتاحة الآن: 'prompt' | 'ios' | 'mac-safari' | 'android-menu' | 'desktop-menu' | null */
  function method() {
    if (isInstalled()) return null;
    if (deferred) return 'prompt';
    var p = platform(), b = browser();
    if (p === 'ios' || p === 'ipados') return 'ios';
    if (p === 'macos' && b === 'safari') return 'mac-safari';
    if (p === 'android' && b === 'firefox') return 'android-menu';
    if (fallbackReady && chromium() && !likelyInstalled()) {
      if (p === 'android') return 'android-menu';
      if (p === 'windows' || p === 'macos' || p === 'linux') return 'desktop-menu';
    }
    return null;
  }
  function changed() { listeners.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } }); }
  function onChange(fn) { listeners.push(fn); return function off() { listeners = listeners.filter(function (x) { return x !== fn; }); }; }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); // نعرض زرنا الهادئ بدل الشريط الافتراضي
    deferred = e;
    store('pwa_installed_' + cfg.key, null); // الحدث لا يصل لتطبيق مثبّت: أُزيل إن كان مثبّتاً سابقاً
    relatedInstalled = false; changed();
  });
  window.addEventListener('appinstalled', function () {
    installedNow = true; deferred = null; store('pwa_installed_' + cfg.key, '1'); changed();
    UI.toast('تم تثبيت ' + cfg.app + ' — ستجده بين تطبيقاتك.', 'success');
  });
  // بعد مهلة بلا نافذة تثبيت من المتصفح: نعرض تعليمات القائمة بدل أن يختفي كل شيء
  setTimeout(function () { fallbackReady = true; if (!deferred) changed(); }, FALLBACK_MS);
  if (navigator.getInstalledRelatedApps) {
    navigator.getInstalledRelatedApps().then(function (apps) {
      if (apps && apps.length) { relatedInstalled = true; changed(); }
    }).catch(function () { /* غير مدعوم */ });
  }
  if (window.matchMedia) {
    var mq = window.matchMedia('(display-mode: standalone)');
    if (mq.addEventListener) mq.addEventListener('change', changed);
  }

  /** يبدأ التثبيت: نافذة المتصفح الأصلية أو تعليمات المنصة. */
  function install() {
    var m = method();
    if (m === 'prompt') {
      var ev = deferred; deferred = null; changed(); // الحدث يُستخدم مرة واحدة فقط
      ev.prompt();
      return ev.userChoice.then(function (c) {
        if (c && c.outcome === 'dismissed') dismiss();
        return c && c.outcome === 'accepted';
      }).catch(function () { return false; });
    }
    if (m) showModal();
    return Promise.resolve(false);
  }

  function step(n, ic, html) {
    return el('li', { class: 'install-step' }, [el('span', { class: 'install-step-no num', text: String(n) }), el('span', { class: 'install-step-ic' }, icon(ic, 18)), el('span', { text: html })]);
  }
  function showModal() {
    var m = method() || (platform() === 'ios' || platform() === 'ipados' ? 'ios' : null);
    var p = platform(), steps;
    if (m === 'ios') {
      steps = [
        step(1, 'share', p === 'ipados' ? 'اضغط زر المشاركة أعلى الشاشة بجوار شريط العنوان.' : 'اضغط زر المشاركة أسفل الشاشة (المربع والسهم للأعلى).'),
        step(2, 'plus', 'مرّر القائمة واختر «إضافة إلى الشاشة الرئيسية».'),
        step(3, 'check', 'اضغط «إضافة» أعلى النافذة، ثم افتح ' + cfg.app + ' من أيقونتها على الشاشة الرئيسية.'),
      ];
    } else if (m === 'mac-safari') {
      steps = [
        step(1, 'share', 'من شريط القوائم اختر «ملف» (File) أو اضغط زر المشاركة.'),
        step(2, 'plus', 'اختر «إضافة إلى Dock» (Add to Dock).'),
        step(3, 'check', 'اضغط «إضافة»، وسيظهر ' + cfg.app + ' في Dock ومجلد التطبيقات.'),
      ];
    } else if (m === 'desktop-menu') {
      steps = browser() === 'edge' ? [
        step(1, 'menu', 'افتح قائمة المتصفح (…) أعلى يسار النافذة.'),
        step(2, 'install', 'اختر «التطبيقات» ثم «تثبيت هذا الموقع كتطبيق».'),
        step(3, 'check', 'اضغط «تثبيت»، وسيفتح ' + cfg.app + ' في نافذة مستقلة.'),
      ] : [
        step(1, 'install', 'اضغط أيقونة التثبيت في طرف شريط العنوان، أو افتح قائمة المتصفح (⋮).'),
        step(2, 'plus', 'من القائمة اختر «الإرسال والحفظ والمشاركة» ثم «تثبيت الصفحة كتطبيق».'),
        step(3, 'check', 'اضغط «تثبيت»، وسيفتح ' + cfg.app + ' في نافذة مستقلة.'),
      ];
    } else {
      steps = browser() === 'samsung' ? [
        step(1, 'menu', 'افتح قائمة المتصفح (≡) أسفل الشاشة.'),
        step(2, 'plus', 'اختر «إضافة صفحة إلى» ثم «الشاشة الرئيسية».'),
        step(3, 'check', 'اضغط «إضافة» ثم افتح ' + cfg.app + ' من أيقونته.'),
      ] : [
        step(1, 'menu', 'افتح قائمة المتصفح (⋮) أعلى الشاشة.'),
        step(2, 'install', 'اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».'),
        step(3, 'check', 'أكّد التثبيت ثم افتح ' + cfg.app + ' من أيقونته.'),
      ];
    }
    var why = el('p', { class: 'muted install-why', text: 'يفتح كتطبيق مستقل بملء الشاشة، أسرع في الوصول' + (cfg.key === 'emp' && m === 'ios' ? '، ويتيح استقبال الإشعارات على آيفون.' : '.') });
    var note = m === 'ios' && browser() !== 'safari' ? el('div', { class: 'alert alert-info' }, [icon('info', 16), el('span', { text: 'إن لم تجد الخيار في هذا المتصفح، افتح الرابط في Safari.' })]) : null;
    return UI.modal({ title: 'تثبيت ' + cfg.app, body: el('div', { class: 'install-modal' }, [
      el('div', { class: 'install-hero' }, [el('img', { src: '/assets/logo-144.png', alt: '', width: 56, height: 56 }), el('div', null, [el('strong', { text: cfg.app }), why])]),
      el('ol', { class: 'install-steps' }, steps), note,
    ]), actions: [{ label: 'فهمت', class: 'btn-primary' }, { label: 'لاحقاً', class: 'btn-ghost', onClick: function () { dismiss(); } }] });
  }

  var DISMISS_DAYS = 3;   // «ليس الآن» يؤجّل التذكير 3 أيام فقط
  function dismissed() { var t = Number(store('pwa_dismiss_' + cfg.key)); return t && Date.now() - t < DISMISS_DAYS * 86400000; }
  function dismiss() { store('pwa_dismiss_' + cfg.key, String(Date.now())); hideBanner(); }

  /** زر التثبيت: مخفي تلقائياً إن كان التطبيق مثبّتاً أو لا توجد طريقة تثبيت في هذا المتصفح. */
  function button(opts) {
    opts = opts || {};
    var b = el('button', { type: 'button', class: opts.className || 'btn btn-secondary btn-sm', title: 'تثبيت ' + cfg.app, 'aria-label': 'تثبيت ' + cfg.app, onclick: function () { install(); } },
      [icon('install', 16), opts.compact ? null : el('span', { text: opts.label || 'تثبيت التطبيق' })]);
    // يُزال المستمع تلقائياً عند إزالة الزر من الصفحة (الواجهات تعيد رسم الشريط العلوي كثيراً)
    var seen = false, off = null;
    function sync() {
      if (b.isConnected) seen = true; else if (seen) { if (off) off(); return; }
      b.hidden = !method();
    }
    sync(); off = onChange(sync);
    return b;
  }

  var bannerEl = null;
  var bannerDone = false; // الشريط يظهر مرة واحدة في كل فتح للصفحة
  function hideBanner() { if (bannerEl) { bannerEl.classList.remove('show'); var x = bannerEl; bannerEl = null; setTimeout(function () { x.remove(); }, 250); } }
  /** شريط سفلي: يظهر بعد مهلة قصيرة كلما كان التطبيق غير مثبّت، و«ليس الآن» يؤجّله 3 أيام. */
  function banner(opts) {
    opts = opts || {};
    function maybeShow() {
      if (bannerEl || bannerDone || !method() || dismissed()) return;
      bannerDone = true;
      var m = method();
      var text = m === 'prompt' || m === 'desktop-menu' ? 'ثبّته على جهازك للوصول السريع بنقرة واحدة.' : 'أضفه إلى الشاشة الرئيسية ليعمل كتطبيق.';
      bannerEl = el('aside', { class: 'install-banner', role: 'region', 'aria-label': 'تثبيت ' + cfg.app }, [
        el('img', { src: '/assets/logo-144.png', alt: '', width: 40, height: 40 }),
        el('div', { class: 'install-banner-text' }, [el('strong', { text: 'ثبّت ' + cfg.app }), el('span', { text: text })]),
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: function () { hideBanner(); install(); } }, [icon('install', 16), el('span', { text: 'تثبيت' })]),
        el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', title: 'ليس الآن', onclick: dismiss }, icon('x', 16)),
      ]);
      document.body.appendChild(bannerEl);
      requestAnimationFrame(function () { if (bannerEl) bannerEl.classList.add('show'); });
    }
    setTimeout(maybeShow, opts.delay == null ? 4000 : opts.delay);
    onChange(function () { if (!method()) hideBanner(); else if (!bannerEl && !bannerDone) setTimeout(maybeShow, 800); });
  }

  function init(o) { for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) cfg[k] = o[k]; return window.PwaInstall; }

  window.PwaInstall = { init: init, platform: platform, browser: browser, isInstalled: isInstalled, method: method, install: install, showModal: showModal, button: button, banner: banner, onChange: onChange, dismiss: dismiss };
})();
