/* عقد العمل: يُعرض كصفحات A4 قابلة للطباعة والتنزيل PDF.
   ?id=رقم العقد  &src=portal (بوابة الموظف) أو admin (لوحة التحكم، افتراضي)  &download=1 للتنزيل المباشر */
(function () {
  'use strict';
  var el = UI.el, clear = UI.clear;
  var root = document.getElementById('report');
  var notice = document.getElementById('notice');
  var qs = new URLSearchParams(location.search);
  var portal = qs.get('src') === 'portal';
  var pages = [];
  var fileName = 'contract.pdf';
  var docTitle = 'عقد عمل';
  var fmtN = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

  function fmtDate(d) { if (!d) return '—'; var p = String(d).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d; }
  function kv(label, value) { return el('div', { class: 'kv' }, [el('span', { text: label }), el('strong', { text: value == null || value === '' ? '—' : String(value) })]); }
  var ST = { draft: 'st-review', active: 'st-ok', ended: 'st-muted', terminated: 'st-bad' };

  function pageShell(ref, draft) {
    var body = el('div', { class: 'pg-body' });
    var no = el('span', { class: 'pg-no' });
    var pg = el('section', { class: 'pg' }, [
      el('div', { class: 'pg-accent' }),
      draft ? el('div', { class: 'ct-watermark' }, el('span', { text: 'مسودة' })) : null,
      el('header', { class: 'pg-head' }, [
        el('img', { src: '/assets/logo.png', alt: '', width: 46, height: 46 }),
        el('div', { class: 'pg-brand' }, [el('strong', { text: 'أبو حذيفة للصرافة والتحويلات' }), el('span', { dir: 'ltr', text: 'ABU HUDHAIFA EXCHANGE & REMITTANCES' })]),
        el('div', { class: 'pg-title' }, [el('strong', { text: 'عقد عمل' }), el('span', { dir: 'ltr', text: ref })]),
      ]),
      body,
      el('footer', { class: 'pg-foot' }, [el('span', { text: 'عقد عمل ' + ref + ' — توقيع الطرفين: ............ / ............' }), no]),
    ]);
    root.appendChild(pg);
    pages.push({ pg: pg, no: no });
    return body;
  }
  function overflows(b) { return b.scrollHeight > b.clientHeight + 1; }
  function flow(blocks, newPage) {
    var body = newPage();
    blocks.forEach(function (b) {
      body.appendChild(b);
      if (overflows(body) && body.children.length > 1) { body.removeChild(b); body = newPage(); body.appendChild(b); }
    });
  }

  function render(r) {
    var c = r.contract, d = r.document;
    docTitle = d.title + ' — ' + d.parties.employee;
    document.title = docTitle;
    fileName = (c.reference || 'contract') + '.pdf';
    clear(root); pages = [];
    var draft = c.status === 'draft';
    var blocks = [];
    blocks.push(el('div', { class: 'ct-band' }, [
      el('div', null, [el('h1', { text: d.title }), el('div', { class: 'ref', dir: 'ltr', text: c.reference })]),
      el('div', { class: 'pills' }, [el('span', { class: 'pill' }, [el('span', { class: 'dot' }), c.kind_label]), el('span', { class: 'pill ' + (ST[c.status] || '') }, [el('span', { class: 'dot' }), c.status_label])]),
    ]));
    var salary = c.salary_hidden ? '(مخفي)' : c.total_salary != null ? fmtN.format(c.total_salary) + ' ' + c.currency_label : '—';
    blocks.push(el('div', { class: 'ct-summary' }, [
      kv('الموظف', d.parties.employee), kv('الرقم الوظيفي', d.parties.employee_number), kv('المسمى الوظيفي', c.job_title), kv('نوع العقد', c.kind_label),
      kv('تاريخ البداية', fmtDate(c.start_date)), kv('تاريخ النهاية', c.end_date ? fmtDate(c.end_date) : 'غير محدد المدة'),
      kv('فترة التجربة', c.probation_months ? c.probation_months + ' شهر — تنتهي ' + fmtDate(c.probation_end) : 'لا يوجد'), kv('إجمالي الراتب الشهري', salary),
    ]));
    if (d.preamble) blocks.push(el('p', { class: 'ct-pre', text: d.preamble }));
    d.clauses.forEach(function (cl) {
      blocks.push(el('section', { class: 'ct-clause' }, [
        el('h3', null, [el('span', { class: 'no', text: 'البند ' + cl.ordinal + ':' }), el('span', { text: cl.title })]),
        el('p', { text: cl.body }),
      ]));
    });
    function line(label, value) { return el('div', { class: 'ct-line' }, [el('span', { text: label }), el('i', { text: value || '' })]); }
    blocks.push(el('div', { class: 'ct-sign' }, [
      el('div', { class: 'ct-party' }, [el('h4', { text: 'الطرف الأول (صاحب العمل)' }), line('الاسم:', d.parties.company), line('يمثلها:', d.parties.signatory_name), line('الصفة:', d.parties.signatory_title), line('التوقيع:', ''), el('div', { class: 'ct-stamp', text: 'الختم' })]),
      el('div', { class: 'ct-party' }, [el('h4', { text: 'الطرف الثاني (الموظف)' }), line('الاسم:', d.parties.employee), line('الرقم الوظيفي:', d.parties.employee_number), line('التوقيع:', ''), line('التاريخ:', '')]),
    ]));
    flow(blocks, function () { return pageShell(c.reference, draft); });
    pages.forEach(function (p, i) { p.no.textContent = 'صفحة ' + (i + 1) + ' من ' + pages.length; });

    clear(notice);
    if (!portal && d.missing && d.missing.length) {
      notice.appendChild(el('div', { class: 'alert alert-warning' }, el('span', { text: 'بيانات ناقصة تظهر كفراغات في العقد: ' + d.missing.join('، ') + '. أكملها من ملف الموظف أو إعدادات الموارد البشرية.' })));
    }
    if (draft) notice.appendChild(el('div', { class: 'alert alert-info' }, el('span', { text: 'هذه مسودة للمراجعة ولا تُعدّ عقداً نافذاً حتى اعتمادها وتوقيعها.' })));
    var pdf = document.getElementById('pdfBtn'), pr = document.getElementById('printBtn');
    if (r.can_print === false) {
      notice.appendChild(el('div', { class: 'alert alert-warning' }, el('span', { text: 'الراتب مخفي لأن حسابك لا يملك صلاحية الرواتب، لذلك الطباعة والتنزيل غير متاحين.' })));
      return;
    }
    pdf.hidden = false; pr.hidden = false;
    pdf.onclick = function () { downloadPdf(pdf); };
    pr.onclick = function () { window.print(); };
    if (qs.get('download') === '1') waitAssets().then(function () { downloadPdf(pdf); });
  }

  function waitAssets() {
    var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
    return Promise.all(imgs.map(function (im) { return im.complete ? null : new Promise(function (res) { im.onload = im.onerror = res; }); }))
      .then(function () { return document.fonts && document.fonts.ready; });
  }
  function downloadPdf(btn) {
    var status = document.getElementById('pdfStatus');
    if (!window.jspdf || !window.html2canvas) { window.print(); return; }
    UI.setBusy(btn, true, 'جارٍ الإنشاء…');
    document.body.classList.add('rendering');
    var doc = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    doc.setProperties({ title: docTitle, creator: 'أبو حذيفة للصرافة والتحويلات' });
    var i = 0;
    function done(msg) { status.textContent = msg; UI.setBusy(btn, false); document.body.classList.remove('rendering'); }
    function next() {
      if (i >= pages.length) { doc.save(fileName); return done('تم تنزيل العقد (' + pages.length + ' صفحة).'); }
      status.textContent = 'جارٍ تجهيز الصفحة ' + (i + 1) + ' من ' + pages.length + '…';
      window.html2canvas(pages[i].pg, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false }).then(function (canvas) {
        if (i > 0) doc.addPage('a4', 'portrait');
        doc.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
        i++; setTimeout(next, 0);
      }).catch(function (e) { console.error(e); done('تعذّر إنشاء الملف مباشرة؛ استخدم «طباعة» ثم «حفظ بتنسيق PDF».'); });
    }
    waitAssets().then(next);
  }

  function fail(e) {
    clear(root);
    root.appendChild(el('div', { class: 'alert alert-danger' }, el('span', { text: e.status === 401 ? 'يجب تسجيل الدخول أولاً.' : e.message })));
  }

  var id = Number(qs.get('id'));
  if (portal) document.getElementById('backBtn').hidden = false;
  if (!id) fail(new Error('لم يُحدد العقد.'));
  else UI.api((portal ? '/api/portal/contracts/' : '/api/admin/hr/contracts/') + id).then(render).catch(fail);
})();
