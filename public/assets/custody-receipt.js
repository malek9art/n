/* إيصال تسليم/استلام عهدة (A4) للطباعة والتوقيع. ?id=رقم العهدة — للوحة التحكم فقط. */
(function () {
  'use strict';
  var el = UI.el, clear = UI.clear;
  var root = document.getElementById('report');
  var notice = document.getElementById('notice');
  var qs = new URLSearchParams(location.search);
  var fmtN = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  var page = null, fileName = 'custody.pdf';
  var ST = { active: 'st-review', returned: 'st-ok', lost: 'st-bad' };

  function fmtDate(d) { if (!d) return '—'; var p = String(d).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d; }
  function kv(label, value) { return el('div', { class: 'kv' }, [el('span', { text: label }), el('strong', { text: value == null || value === '' ? '—' : String(value) })]); }
  function line(label, value) { return el('div', { class: 'ct-line' }, [el('span', { text: label }), el('i', { text: value || '' })]); }

  function render(r) {
    var c = r.custody, company = (r.company && r.company.name) || 'أبو حذيفة للصرافة والتحويلات';
    document.title = 'إيصال عهدة ' + c.reference + ' — ' + c.employee_name;
    fileName = c.reference + '.pdf';
    clear(root);
    var body = el('div', { class: 'pg-body' });
    page = el('section', { class: 'pg' }, [
      el('div', { class: 'pg-accent' }),
      el('header', { class: 'pg-head' }, [
        el('img', { src: '/assets/logo.png', alt: '', width: 46, height: 46 }),
        el('div', { class: 'pg-brand' }, [el('strong', { text: company }), el('span', { dir: 'ltr', text: 'ABU HUDHAIFA EXCHANGE & REMITTANCES' })]),
        el('div', { class: 'pg-title' }, [el('strong', { text: 'إيصال عهدة' }), el('span', { dir: 'ltr', text: c.reference })]),
      ]),
      body,
      el('footer', { class: 'pg-foot' }, [el('span', { text: 'إيصال عهدة ' + c.reference + ' — نسخة للموظف ونسخة لملف العهد' }), el('span', { class: 'pg-no', text: 'صفحة 1 من 1' })]),
    ]);
    root.appendChild(page);

    body.appendChild(el('div', { class: 'ct-band' }, [
      el('div', null, [el('h1', { text: c.status === 'active' ? 'إيصال تسليم عهدة' : 'إيصال تسليم واستلام عهدة' }), el('div', { class: 'ref', dir: 'ltr', text: c.reference })]),
      el('div', { class: 'pills' }, [el('span', { class: 'pill' }, [el('span', { class: 'dot' }), c.kind_label]), el('span', { class: 'pill ' + (ST[c.status] || '') }, [el('span', { class: 'dot' }), c.status_label])]),
    ]));
    body.appendChild(el('div', { class: 'ct-summary' }, [
      kv('اسم الموظف', c.employee_name), kv('الرقم الوظيفي', c.employee_number), kv('الفرع/القسم', c.department_name), kv('تاريخ التسليم', fmtDate(c.issued_date)),
    ]));
    var item = [kv('العهدة', c.description), kv('النوع', c.kind_label)];
    if (c.kind === 'asset') item.push(kv('رقم الأصل', c.asset_code), kv('الرقم التسلسلي', c.asset_serial), kv('الحالة عند التسليم', c.condition_out_label));
    if (c.kind === 'cash') item.push(kv('المبلغ', fmtN.format(c.amount) + ' ' + (c.currency_label || '')));
    if (c.kind === 'item') item.push(kv('الكمية', c.quantity));
    item.push(kv('موعد الإرجاع', c.expected_return_date ? fmtDate(c.expected_return_date) : 'عند الطلب أو انتهاء الخدمة'));
    if (c.issue_note) item.push(kv('ملاحظات', c.issue_note));
    body.appendChild(el('section', { class: 'ct-clause' }, [el('h3', null, el('span', { text: 'بيان العهدة' })), el('div', { class: 'ct-summary' }, item)]));
    body.appendChild(el('section', { class: 'ct-clause' }, [
      el('h3', null, el('span', { text: 'إقرار الموظف' })),
      el('p', { text: 'أقرّ أنا الموقّع أدناه بأنني استلمت العهدة الموضحة أعلاه من ' + company + ' بالحالة المبيّنة، وأتعهد بالمحافظة عليها واستخدامها لأغراض العمل فقط، وإعادتها عند الطلب أو عند انتهاء خدمتي، وأن أُبلغ الإدارة فوراً عن أي فقد أو تلف، ويُعالج ما ينتج عن الإهمال وفق أنظمة الشركة.' }),
      c.acknowledged_at ? el('p', { class: 'ct-legal', text: 'أقرّ الموظف بالاستلام إلكترونياً من بوابة الموظف بتاريخ ' + fmtDate(c.acknowledged_at) + '.' }) : null,
    ]));
    body.appendChild(el('div', { class: 'ct-sign' }, [
      el('div', { class: 'ct-party' }, [el('h4', { text: 'المُستلِم (الموظف)' }), line('الاسم:', c.employee_name), line('الرقم الوظيفي:', c.employee_number), line('التوقيع:', ''), line('التاريخ:', '')]),
      el('div', { class: 'ct-party' }, [el('h4', { text: 'المُسلِّم (أمين العهدة)' }), line('الاسم:', c.issued_by_name), line('التوقيع:', ''), line('التاريخ:', fmtDate(c.issued_date)), el('div', { class: 'ct-stamp', text: 'الختم' })]),
    ]));
    if (c.status !== 'active') {
      var ret = [kv(c.status === 'lost' ? 'تاريخ تسجيل الفقد' : 'تاريخ الإرجاع', fmtDate(c.returned_date))];
      if (c.status === 'returned' && c.kind === 'asset') ret.push(kv('الحالة عند الإرجاع', c.condition_in_label));
      if (c.status === 'returned' && c.kind === 'cash') ret.push(kv('المبلغ المُعاد', fmtN.format(c.returned_amount) + ' ' + (c.currency_label || '')));
      ret.push(kv('استلمها', c.received_by_name));
      if (c.return_note) ret.push(kv('ملاحظات', c.return_note));
      body.appendChild(el('section', { class: 'ct-clause' }, [el('h3', null, el('span', { text: c.status === 'lost' ? 'إغلاق العهدة كمفقودة' : 'استلام العهدة (إخلاء الطرف منها)' })), el('div', { class: 'ct-summary' }, ret)]));
      body.appendChild(el('div', { class: 'ct-sign' }, [
        el('div', { class: 'ct-party' }, [el('h4', { text: 'الموظف' }), line('التوقيع:', '')]),
        el('div', { class: 'ct-party' }, [el('h4', { text: 'أمين العهدة' }), line('التوقيع:', '')]),
      ]));
    }

    var pdf = document.getElementById('pdfBtn'), pr = document.getElementById('printBtn');
    pdf.hidden = false; pr.hidden = false;
    pr.onclick = function () { window.print(); };
    pdf.onclick = function () { downloadPdf(pdf); };
  }

  function downloadPdf(btn) {
    var status = document.getElementById('pdfStatus');
    if (!window.jspdf || !window.html2canvas) { window.print(); return; }
    UI.setBusy(btn, true, 'جارٍ الإنشاء…');
    document.body.classList.add('rendering');
    function done(msg) { status.textContent = msg; UI.setBusy(btn, false); document.body.classList.remove('rendering'); }
    var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
    Promise.all(imgs.map(function (im) { return im.complete ? null : new Promise(function (res) { im.onload = im.onerror = res; }); })).then(function () {
      return window.html2canvas(page, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
    }).then(function (canvas) {
      var doc = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      doc.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
      doc.save(fileName);
      done('تم تنزيل الإيصال.');
    }).catch(function (e) { console.error(e); done('تعذّر إنشاء الملف مباشرة؛ استخدم «طباعة» ثم «حفظ بتنسيق PDF».'); });
  }

  function fail(e) {
    clear(root);
    root.appendChild(el('div', { class: 'alert alert-danger' }, el('span', { text: e.status === 401 ? 'يجب تسجيل الدخول أولاً.' : e.message })));
  }
  clear(notice);
  var id = Number(qs.get('id'));
  if (!id) fail(new Error('لم تُحدد العهدة.'));
  else UI.api('/api/admin/custody/' + id).then(render).catch(fail);
})();
