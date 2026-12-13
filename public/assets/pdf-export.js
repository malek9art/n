/* تصدير صفحات A4 (عناصر .pg) إلى ملف PDF حقيقي — مشترك بين التقارير والعقود وإيصالات العهد.
   كل صفحة تُرسم كصورة عالية الدقة عبر html2canvas ثم تُضاف إلى jsPDF، فيبقى الخط العربي والتصميم كما يظهر تماماً.
   - ينتظر تحميل الصور والخطوط قبل الرسم (وإلا خرجت صفحات بخط بديل أو صور فارغة).
   - يضيف body.rendering أثناء الرسم: يلغي التصغير (zoom) المستخدم لعرض الصفحات على الجوال، فتُلتقط بحجم A4 الحقيقي.
   - يخفض الدقة تلقائياً للملفات الطويلة ويحرر ذاكرة كل لوحة رسم بعد إضافتها (تفادي انهيار المتصفح على الجوال).
   - إن تعذّر التحميل المباشر يعرض بديل «طباعة ← حفظ بتنسيق PDF» (نص قابل للتحديد). */
(function () {
  'use strict';
  var FAIL_MSG = 'تعذّر إنشاء الملف مباشرة؛ استخدم «طباعة» ثم «حفظ بتنسيق PDF».';

  function waitAssets(root) {
    var imgs = Array.prototype.slice.call((root || document).querySelectorAll('img'));
    var loaded = Promise.all(imgs.map(function (im) {
      if (im.complete) return null;
      return new Promise(function (res) { im.addEventListener('load', res, { once: true }); im.addEventListener('error', res, { once: true }); });
    }));
    return loaded.then(function () { return document.fonts && document.fonts.ready; }).then(function () { return null; });
  }

  /** دقة الرسم حسب عدد الصفحات: ملف من 80 صفحة بدقة 2 قد يتجاوز ذاكرة المتصفح على الجوال. */
  function scaleFor(n) { return n > 40 ? 1.5 : n > 12 ? 1.7 : 2; }

  /**
   * @param {HTMLElement[]} pages عناصر .pg بالترتيب
   * @param {{fileName:string, title?:string, btn?:HTMLElement, status?:HTMLElement, doneText?:function(number):string}} opts
   * @returns {Promise<boolean>} true عند نجاح التنزيل
   */
  function save(pages, opts) {
    opts = opts || {};
    var status = opts.status, btn = opts.btn;
    function say(t) { if (status) status.textContent = t; }
    if (!window.jspdf || !window.html2canvas) { window.print(); return Promise.resolve(false); }
    if (!pages || !pages.length) { say('لا توجد صفحات للتنزيل.'); return Promise.resolve(false); }
    if (btn && btn.dataset.busy) return Promise.resolve(false); // منع النقر المزدوج
    if (btn && window.UI) UI.setBusy(btn, true, 'جارٍ الإنشاء…');
    document.body.classList.add('rendering');
    var scale = scaleFor(pages.length), quality = pages.length > 40 ? 0.82 : 0.9;
    var doc = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    doc.setProperties({ title: opts.title || opts.fileName, creator: 'أبو حذيفة للصرافة والتحويلات' });
    function finish() { document.body.classList.remove('rendering'); if (btn && window.UI) UI.setBusy(btn, false); }

    var i = 0;
    function next() {
      if (i >= pages.length) {
        doc.save(opts.fileName || 'document.pdf');
        say(opts.doneText ? opts.doneText(pages.length) : 'تم تنزيل الملف (' + pages.length + ' صفحة).');
        return true;
      }
      say('جارٍ تجهيز الصفحة ' + (i + 1) + ' من ' + pages.length + '…');
      var pg = pages[i];
      return window.html2canvas(pg, {
        scale: scale, backgroundColor: '#ffffff', useCORS: true, logging: false,
        // أبعاد الصفحة الفعلية (A4) بغض النظر عن عرض نافذة الجوال
        windowWidth: Math.max(document.documentElement.clientWidth, pg.offsetWidth + 40),
      }).then(function (canvas) {
        if (!canvas.width || !canvas.height) throw new Error('empty canvas');
        if (i > 0) doc.addPage('a4', 'portrait');
        doc.addImage(canvas.toDataURL('image/jpeg', quality), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
        canvas.width = canvas.height = 0; // تحرير الذاكرة فوراً
        i++;
        return new Promise(function (r) { setTimeout(r, 0); }).then(next);
      });
    }
    return waitAssets(pages[0].parentNode).then(next).then(function (ok) { finish(); return ok; }, function (e) {
      if (window.console) console.error(e);
      finish(); say(FAIL_MSG); return false;
    });
  }

  window.PdfExport = { save: save, waitAssets: waitAssets, FAIL_MSG: FAIL_MSG };
})();
