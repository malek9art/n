/* كشف حساب مندوب (A4) للطباعة وتنزيل PDF. ?id=معرّف المندوب&from=&to= — للوحة التحكم فقط (صلاحية view_agents). */
(function () {
  'use strict';
  var el = UI.el, clear = UI.clear;
  var root = document.getElementById('report');
  var qs = new URLSearchParams(location.search);
  var nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var pages = [], fileName = 'statement.pdf';
  var FIRST = 22, REST = 32;

  function fmtDate(d) { if (!d) return '—'; var p = String(d).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d; }
  function money(v) { return v == null || v === 0 ? '' : nf.format(v); }
  function kv(label, value) { return el('div', { class: 'kv' }, [el('span', { text: label }), el('strong', { text: value == null || value === '' ? '—' : String(value) })]); }

  function render(d) {
    var u = d.user, st = d.statement, cur = d.currency || 'ر.س';
    var name = u.display_name || u.username;
    document.title = 'كشف حساب ' + name + ' ' + st.from + ' — ' + st.to;
    fileName = 'كشف-حساب-' + name.replace(/\s+/g, '-') + '-' + st.from + '-' + st.to + '.pdf';
    clear(root); pages = [];
    var rows = [{ opening: true }].concat(st.items);
    var chunks = [rows.slice(0, FIRST)];
    for (var i = FIRST; i < rows.length; i += REST) chunks.push(rows.slice(i, i + REST));
    var total = chunks.length;
    var printed = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', hour12: false }).replace(',', '');
    chunks.forEach(function (chunk, idx) {
      var body = el('div', { class: 'pg-body' });
      var pg = el('section', { class: 'pg' }, [
        el('div', { class: 'pg-accent' }),
        el('header', { class: 'pg-head' }, [
          el('img', { src: '/assets/logo-144.png', alt: '', width: 46, height: 46 }),
          el('div', { class: 'pg-brand' }, [el('strong', { text: 'أبو حذيفة للصرافة والتحويلات' }), el('span', { dir: 'ltr', text: 'ABU HUDHAIFA EXCHANGE & REMITTANCES' })]),
          el('div', { class: 'pg-title' }, [el('strong', { text: 'كشف حساب مندوب' }), el('span', { dir: 'ltr', text: fmtDate(st.from) + ' — ' + fmtDate(st.to) })]),
        ]),
        body,
        el('footer', { class: 'pg-foot' }, [el('span', { text: 'كشف حساب ' + name + ' — طُبع ' + printed + ' — المصدر: نظام المناديب' }), el('span', { class: 'pg-no', text: 'صفحة ' + (idx + 1) + ' من ' + total })]),
      ]);
      if (idx === 0) {
        body.appendChild(el('div', { class: 'ct-summary' }, [
          kv('المندوب', name), kv('الملف الوظيفي', u.employee ? u.employee.full_name + ' (' + u.employee.employee_number + ')' : 'غير مربوط'),
          kv('الفترة', fmtDate(st.from) + ' — ' + fmtDate(st.to)), kv('العملة', cur),
          kv('رصيد أول الفترة', nf.format(st.opening)), kv('مجموع المدين', nf.format(st.debit)), kv('مجموع الدائن', nf.format(st.credit)), kv('رصيد آخر الفترة', nf.format(st.closing)),
        ]));
        body.appendChild(el('p', { class: 'st-note', text: 'المدين: ما يدخل عهدة المندوب (تحصيل، سحب بنكي، استلام من مندوب). الدائن: ما يخرج منها (إيداع، مصروف، تسليم). الرصيد الموجب نقد بعهدة المندوب.' }));
      }
      var tbody = el('tbody', null, chunk.map(function (r) {
        if (r.opening) return el('tr', { class: 'st-open' }, [el('td', { class: 'n', text: fmtDate(st.from) }), el('td', { text: 'رصيد افتتاحي' }), el('td'), el('td'), el('td'), el('td', { class: 'amt', text: nf.format(st.opening) })]);
        var desc = [r.description, r.counterparty, r.bank_name || r.company_name, r.customer_name].filter(Boolean).filter(function (v, k, a) { return a.indexOf(v) === k; }).join(' · ');
        return el('tr', { class: r.is_reversed ? 'st-rev' : '' }, [
          el('td', { class: 'n', text: fmtDate(r.date) }), el('td', { text: (r.type_label || 'قيد') + (r.is_reversed ? ' (معكوسة)' : '') }), el('td', { text: desc }),
          el('td', { class: 'amt', text: money(r.debit) }), el('td', { class: 'amt', text: money(r.credit) }), el('td', { class: 'amt' + (r.balance < 0 ? ' neg' : ''), text: nf.format(r.balance) }),
        ]);
      }));
      if (idx === total - 1) {
        tbody.appendChild(el('tr', { class: 'st-total' }, [el('td'), el('td', { text: 'الإجمالي' }), el('td', { text: st.items.length + ' حركة' + (st.truncated ? ' (أول 5000 فقط)' : '') }),
          el('td', { class: 'amt', text: nf.format(st.debit) }), el('td', { class: 'amt', text: nf.format(st.credit) }), el('td', { class: 'amt', text: nf.format(st.closing) })]));
      }
      body.appendChild(el('table', { class: 'grid-table st-table' }, [el('thead', null, el('tr', null, ['التاريخ', 'النوع', 'البيان', 'مدين', 'دائن', 'الرصيد'].map(function (h) { return el('th', { text: h }); }))), tbody]));
      if (idx === total - 1) {
        body.appendChild(el('div', { class: 'ct-sign' }, [
          el('div', { class: 'ct-party' }, [el('h4', { text: 'المندوب' }), el('div', { class: 'ct-line' }, [el('span', { text: 'التوقيع:' }), el('i')])]),
          el('div', { class: 'ct-party' }, [el('h4', { text: 'المراجع' }), el('div', { class: 'ct-line' }, [el('span', { text: 'التوقيع:' }), el('i')])]),
        ]));
      }
      root.appendChild(pg); pages.push(pg);
    });
    var pdf = document.getElementById('pdfBtn'), pr = document.getElementById('printBtn');
    pdf.hidden = false; pr.hidden = false;
    pr.onclick = function () { window.print(); };
    pdf.onclick = function () { downloadPdf(pdf); };
    if (qs.get('download') === '1') PdfExport.waitAssets(root).then(function () { downloadPdf(pdf); });
  }
  function downloadPdf(btn) {
    PdfExport.save(pages, { fileName: fileName, title: document.title, btn: btn, status: document.getElementById('pdfStatus'), doneText: function () { return 'تم تنزيل الكشف.'; } });
  }
  function fail(e) { clear(root); root.appendChild(el('div', { class: 'alert alert-danger' }, el('span', { text: e.status === 401 ? 'يجب تسجيل الدخول أولاً.' : e.message }))); }
  var id = qs.get('id');
  if (!id || !/^[A-Za-z0-9-]{1,64}$/.test(id)) fail(new Error('لم يُحدد المندوب.'));
  else {
    var p = ['from', 'to'].filter(function (k) { return /^\d{4}-\d{2}-\d{2}$/.test(qs.get(k) || ''); }).map(function (k) { return k + '=' + qs.get(k); }).join('&');
    UI.api('/api/admin/agents/users/' + encodeURIComponent(id) + (p ? '?' + p : '')).then(render).catch(fail);
  }
})();
