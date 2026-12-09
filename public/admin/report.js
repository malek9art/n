/* تقرير PDF قابل للطباعة: نتائج استبيان كامل أو إجابة موظف واحد. */
(function () {
  'use strict';
  var el = UI.el, fmt = UI.fmtNum, fmtDate = UI.fmtDate, clear = UI.clear;
  var root = document.getElementById('report');
  var qs = new URLSearchParams(location.search);
  var PR = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };

  document.getElementById('printBtn').addEventListener('click', function () { window.print(); });
  // الرسوم بعرض ثابت عند الطباعة
  window.addEventListener('beforeprint', function () { Object.values(Chart.instances || {}).forEach(function (c) { c.resize(); }); });

  function cover(title, sub, meta) {
    return el('header', { class: 'r-cover' }, [
      el('img', { src: '/assets/logo.png', alt: '', width: 72, height: 72 }),
      el('div', null, [el('h1', { text: title }), el('p', { text: sub })]),
      el('div', { class: 'meta' }, meta.map(function (m) { return el('div', { text: m }); })),
    ]);
  }
  function table(head, rows) {
    return el('table', { class: 'table' }, [el('thead', null, el('tr', null, head.map(function (h) { return el('th', { text: h }); }))),
      el('tbody', null, rows.map(function (r) { return el('tr', null, r.map(function (c) { return el('td', { text: c == null ? '—' : String(c) }); })); }))]);
  }
  function chart(o, tall) {
    var c = el('canvas');
    var box = el('div', { class: 'r-chart' + (tall ? ' tall' : '') }, c);
    setTimeout(function () { Charts.bar(c, Object.assign({ animation: false }, o)); }, 0);
    return box;
  }
  function kpi(label, value, unit) { return el('div', { class: 'r-kpi' }, [el('span', { text: label }), el('strong', { text: value }), unit ? el('small', { text: unit }) : null]); }
  function n2(v) { return v == null ? '—' : fmt(v, 2); }
  function fail(e) {
    clear(root);
    root.appendChild(el('div', { class: 'alert alert-danger' }, el('span', { text: e.status === 401 ? 'يجب تسجيل الدخول إلى لوحة التحكم أولاً.' : e.message })));
  }

  function surveyReport(data) {
    var a = data.analytics, ins = data.insights, t = a.totals, c = a.cards;
    document.title = 'تقرير — ' + a.survey.title;
    clear(root);
    root.appendChild(cover('تقرير نتائج استبيان رضا الموظفين', 'أبو حذيفة للصرافة والتحويلات — ' + a.survey.title + ' (النسخة ' + a.survey.version + ')',
      ['تاريخ الإصدار: ' + fmtDate(a.generated_at, true), 'أعدّه: ' + data.generated_by, a.survey.identity_mode === 'anonymous' ? 'سياسة الهوية: مجهول' : 'سياسة الهوية: سري']));

    root.appendChild(el('h2', { text: '1. المؤشرات الرئيسية' }));
    root.appendChild(el('div', { class: 'r-kpis' }, [
      kpi('إجمالي الموظفين', fmt(t.employees)), kpi('أكملوا الاستبيان', fmt(t.participants)), kpi('نسبة المشاركة', fmt(t.participation_rate, 1), '٪'),
      kpi('متوسط الرضا الوظيفي', n2(c.satisfaction && c.satisfaction.avg), '/ 5'), kpi('تقييم بيئة العمل', n2(c.environment && c.environment.avg), '/ 5'),
      kpi('الرضا عن التغذية', n2(c.food.avg), '/ 5'), kpi('المقترحات', fmt(c.suggestions)), kpi('المشكلات والتحديات', fmt(c.problems)),
    ]));
    if (!t.responses) { root.appendChild(el('p', { class: 'r-note', text: 'لا توجد إجابات بعد، لذلك لا يتضمن التقرير تحليلات.' })); return finish(); }

    root.appendChild(el('h2', { text: '2. الملخص التنفيذي' }));
    if (ins.data_sufficiency && ins.data_sufficiency.level !== 'adequate') root.appendChild(el('div', { class: 'alert alert-warning', style: 'margin-bottom:8px' }, el('span', { text: ins.data_sufficiency.message })));
    root.appendChild(el('ul', { class: 'r-list' }, ins.executive_summary.map(function (s) { return el('li', { text: s }); })));

    root.appendChild(el('h2', { text: '3. نتائج المحاور' }));
    var secs = a.sections.filter(function (s) { return s.avg != null; });
    var d = a.satisfaction_distribution;
    root.appendChild(el('div', { class: 'r-grid' }, [
      el('div', null, [el('h3', { text: 'مقارنة المحاور (من 5)' }), chart({ horizontal: true, labels: secs.map(function (s) { return s.title; }), values: secs.map(function (s) { return s.avg; }), max: 5, precision: 1, stepSize: 1, tipFormat: function (v) { return fmt(v, 2); } })]),
      d ? el('div', null, [el('h3', { text: 'توزيع الرضا العام' }), chart({ labels: d.labels.map(function (l, i) { return (i + 1) + ' · ' + l; }), values: d.distribution, colorFn: function (cl) { return cl.diverging; } })]) : null,
    ]));
    root.appendChild(table(['المحور', 'عدد الإجابات', 'المتوسط من 5'], secs.map(function (s) { return [s.title, s.n, fmt(s.avg, 2)]; })));

    var deps = a.departments.filter(function (x) { return !x.hidden; });
    if (deps.length) {
      root.appendChild(el('h3', { text: 'حسب الأقسام والفروع (تُخفى المجموعات الأقل من ' + a.min_group_size + ' إجابات)' }));
      root.appendChild(table(['القسم/الفرع', 'الإجابات', 'الرضا الوظيفي', 'بيئة العمل'], deps.map(function (x) { return [x.name, x.n, n2(x.satisfaction_avg), n2(x.environment_avg)]; })));
    }

    root.appendChild(el('h2', { class: 'r-page-break', text: '4. التغذية' }));
    var f = a.food;
    if (f.choices.n) {
      var dec = f.decision;
      root.appendChild(el('p', { text: (dec.leader ? 'الخيار الأكثر تفضيلاً: «' + dec.leader.label + '» (' + dec.leader.pct + '٪)' + (dec.margin_pts != null ? ' بفارق ' + dec.margin_pts + ' نقطة عن التالي' : '') + '. ' : '') + 'يرغب ' + dec.want_change_pct + '٪ في تغيير النظام الحالي مقابل ' + dec.keep_current_pct + '٪ يؤيدون استمراره.' }));
      var max = Math.max.apply(null, f.choices.items.map(function (i) { return i.count; }));
      root.appendChild(el('div', { class: 'r-grid' }, [
        el('div', null, [el('h3', { text: 'الخيارات المفضلة' }), chart({ horizontal: true, labels: f.choices.items.map(function (i) { return i.label; }), values: f.choices.items.map(function (i) { return i.count; }), highlight: f.choices.items.findIndex(function (i) { return i.count === max; }) })]),
        el('div', null, [el('h3', { text: 'الرضا عن الوجبات الحالية' }), chart({ horizontal: true, labels: f.ratings.map(function (q) { return q.text; }), values: f.ratings.map(function (q) { return q.avg; }), max: 5, precision: 1, stepSize: 1, tipFormat: function (v) { return fmt(v, 1); } })]),
      ]));
      root.appendChild(table(['الخيار', 'العدد', 'النسبة'], f.choices.items.map(function (i) { return [i.label, i.count, i.pct + '٪']; })));
    } else root.appendChild(el('p', { class: 'subtle', text: 'لا توجد بيانات.' }));

    root.appendChild(el('h2', { text: '5. التحديات والمشكلات المتكررة' }));
    var th = a.challenges.themes;
    if (th.length) root.appendChild(table(['المشكلة', 'المحور المرتبط', 'المشاركون', 'النسبة', 'الأولوية', 'مثال من التعليقات'], th.map(function (x) { return [x.label, x.linked_section_title, x.respondents, fmt(x.pct, 1) + '٪', PR[x.priority], x.examples[0] ? x.examples[0].text : '']; })));
    else root.appendChild(el('p', { class: 'subtle', text: 'لم تُرصد موضوعات متكررة.' }));
    var cats = a.challenges.categories;
    if (cats && cats.n) { root.appendChild(el('h3', { text: 'تصنيف المشكلات كما حدده الموظفون' })); root.appendChild(table(['التصنيف', 'العدد', 'النسبة'], cats.items.map(function (i) { return [i.label, i.count, i.pct + '٪']; }))); }

    root.appendChild(el('h2', { text: '6. العلاقات الإيجابية' }));
    root.appendChild(el('p', { class: 'r-note', style: 'margin-top:0', text: 'مؤشرات إيجابية على التعاون والتقدير بين الزملاء، وليست حكماً على الأداء، ولا تُستخدم للعقوبة.' }));
    a.nominations.forEach(function (n) {
      root.appendChild(el('h3', { text: n.label + ' (' + n.total_nominations + ' ترشيح)' }));
      if (n.ranking.length) root.appendChild(table(['الترتيب', 'الاسم', 'القسم', 'الترشيحات', 'النسبة من المشاركين'], n.ranking.slice(0, 10).map(function (r) { return [r.rank, r.name, r.department, r.count, fmt(r.pct_of_participants, 1) + '٪']; })));
      else root.appendChild(el('p', { class: 'subtle', text: 'لا توجد ترشيحات.' }));
    });

    root.appendChild(el('h2', { class: 'r-page-break', text: '7. التوصيات العملية' }));
    if (!ins.recommendations.length) root.appendChild(el('p', { class: 'subtle', text: 'لا توجد توصيات: ' + (ins.data_sufficiency.level === 'insufficient' ? 'البيانات غير كافية.' : 'لم تُرصد مؤشرات تستدعي تدخلاً.') }));
    ins.recommendations.forEach(function (r) {
      root.appendChild(el('div', { class: 'r-rec ' + r.priority }, [
        el('h4', null, [r.id + '. ' + r.title, el('span', { class: 'badge', text: 'أولوية ' + r.priority_label }), el('span', { class: 'badge', text: r.horizon_label })]),
        el('p', { text: 'المؤشر: ' + r.indicator }),
        el('p', { text: 'الأدلة: ' + (r.evidence || []).join(' · ') }),
        el('p', { text: 'الإجراء: ' + r.action }),
        el('p', { text: 'النتيجة المتوقعة: ' + r.expected_outcome + ' — قياس النجاح: ' + r.kpi }),
      ]));
    });
    root.appendChild(el('h3', { text: 'خطة التنفيذ' }));
    root.appendChild(table(['المدى', 'الإجراءات'], [['قصير (خلال شهر)', 'short'], ['متوسط (1–3 أشهر)', 'medium'], ['طويل (3–12 شهراً)', 'long']].map(function (h) {
      var items = (ins.plan && ins.plan[h[1]]) || [];
      return [h[0], items.length ? items.map(function (i) { return i.title; }).join('، ') : 'لا يوجد'];
    })));
    root.appendChild(el('p', { class: 'r-note', text: ins.method_note }));
    finish();
  }

  function responseReport(d) {
    document.title = 'إجابة — ' + d.display_name;
    clear(root);
    root.appendChild(cover('إجابة استبيان فردية', d.display_name + (d.employee_number ? ' · ' + d.employee_number : '') + ' · ' + (d.department || '—'),
      ['تاريخ المشاركة: ' + fmtDate(d.submitted_at, true), 'تاريخ الطباعة: ' + fmtDate(new Date().toISOString(), true)]));
    d.sections.forEach(function (s) {
      if (!s.answers.length) return;
      root.appendChild(el('h2', { text: s.title + (s.avg != null ? ' — المتوسط ' + fmt(s.avg, 1) : '') }));
      s.answers.forEach(function (a) { root.appendChild(el('div', { class: 'r-qa' }, [el('div', { class: 'q', text: a.text }), el('div', { class: 'a', text: a.answer.display })])); });
    });
    finish();
  }

  // ═════════════ تقارير العملاء: صفحات A4 ثابتة تصلح للطباعة ولتنزيل PDF ═════════════
  var CST = {
    new: ['جديد', 'st-new'], under_review: ['قيد المراجعة', 'st-review'], approved: ['مقبول — حساب مفتوح', 'st-ok'],
    rejected: ['مرفوض', 'st-bad'], archived: ['مؤرشف', 'st-muted'],
  };
  var ACCT = { individual: 'فردي', business: 'تجاري' };
  var IDT = { national_id: 'بطاقة شخصية', passport: 'جواز سفر', residence: 'إقامة' };
  var pages = [];
  var docTitle = '';
  var fileName = 'report.pdf';

  function pill(status) { var s = CST[status] || [status, 'st-muted']; return el('span', { class: 'pill ' + s[1] }, [el('span', { class: 'dot' }), s[0]]); }
  function pageShell(title, sub) {
    var body = el('div', { class: 'pg-body' });
    var no = el('span', { class: 'pg-no' });
    var pg = el('section', { class: 'pg' }, [
      el('div', { class: 'pg-accent' }),
      el('header', { class: 'pg-head' }, [
        el('img', { src: '/assets/logo.png', alt: '', width: 46, height: 46 }),
        el('div', { class: 'pg-brand' }, [el('strong', { text: 'أبو حذيفة للصرافة والتحويلات' }), el('span', { dir: 'ltr', text: 'ABU HUDHAIFA EXCHANGE & REMITTANCES' })]),
        el('div', { class: 'pg-title' }, [el('strong', { text: title }), sub ? el('span', { text: sub }) : null]),
      ]),
      body,
      el('footer', { class: 'pg-foot' }, [el('span', { text: 'وثيقة داخلية سرية — يُمنع تداولها خارج الإدارة المخوّلة' }), no]),
    ]);
    root.appendChild(pg);
    pages.push({ pg: pg, no: no });
    return body;
  }
  function overflows(body) { return body.scrollHeight > body.clientHeight + 1; }
  /** يضيف الكتل بالترتيب وينقل الكتلة التي لا تتسع إلى صفحة جديدة. */
  function flow(blocks, newPage, body) {
    body = body || newPage();
    blocks.forEach(function (b) {
      body.appendChild(b);
      if (overflows(body) && body.children.length > 1) { body.removeChild(b); body = newPage(); body.appendChild(b); }
    });
    return body;
  }
  function numberPages() { pages.forEach(function (p, i) { p.no.textContent = 'صفحة ' + (i + 1) + ' من ' + pages.length; }); }
  function docUrl(cid, did) { return '/api/admin/customers/' + cid + '/documents/' + did; }
  function info(label, value, ltr) { return el('div', { class: 'kv' }, [el('span', { text: label }), el('strong', { dir: ltr ? 'ltr' : null, text: value == null || value === '' ? '—' : String(value) })]); }

  /** ملف عميل كامل: صفحة البيانات ثم المستندات وسجل الإجراءات. */
  function dossier(d) {
    var selfie = d.documents.filter(function (x) { return x.kind === 'doc_selfie'; })[0] || d.documents.filter(function (x) { return x.kind === 'doc_photo'; })[0];
    var sub = d.reference + ' · ' + fmtDate(d.created_at);
    var newPage = function () { return pageShell('ملف عميل — طلب فتح حساب', sub); };
    var hero = el('div', { class: 'hero' }, [
      selfie ? el('img', { class: 'hero-photo', src: docUrl(d.id, selfie.id), alt: '' }) : el('div', { class: 'hero-photo empty', text: (d.full_name || '?').trim().charAt(0) }),
      el('div', { class: 'hero-main' }, [
        el('div', { class: 'hero-top' }, [el('h1', { text: d.full_name }), pill(d.status)]),
        d.business_name ? el('div', { class: 'hero-biz', text: d.business_name }) : null,
        el('div', { class: 'hero-grid' }, [
          info('الرقم المرجعي', d.reference, true), info('رقم الحساب', d.account_number, true), info('نوع الحساب', ACCT[d.account_type]),
          info('الجوال', d.phone, true), info('واتساب', d.whatsapp || d.phone, true), info('الفرع', d.branch),
          info(IDT[d.id_type] || 'الهوية', d.id_number, true), info('تاريخ الطلب', fmtDate(d.created_at, true)), info('المصدر', d.source === 'staff' ? 'أُدخل في الفرع' : 'نموذج إلكتروني'),
        ]),
      ]),
    ]);
    var blocks = [hero];
    var flags = [];
    if (d.is_pep) flags.push('شخص معرّض سياسياً (PEP) حسب إفادته — يتطلب عناية واجبة معزّزة');
    if (!d.acts_for_self) flags.push('يتعامل لصالح مستفيد آخر — يلزم التحقق من المستفيد الفعلي');
    if (flags.length) blocks.push(el('div', { class: 'flags' }, flags.map(function (t) { return el('div', { text: t }); })));
    if (d.review_note || d.reviewed_by_name) {
      blocks.push(el('div', { class: 'review' }, [el('strong', { text: 'نتيجة المراجعة' }),
        el('span', { text: [d.review_note, d.reviewed_by_name ? 'بواسطة ' + d.reviewed_by_name + (d.reviewed_at ? '، ' + fmtDate(d.reviewed_at, true) : '') : null].filter(Boolean).join(' — ') })]));
    }
    d.sections.forEach(function (s) {
      if (!s.fields.length) return;
      blocks.push(el('div', { class: 'sec' }, [el('h3', { text: s.title }), el('div', { class: 'sec-grid' }, s.fields.map(function (f) {
        return el('div', { class: 'kv' + (f.long ? ' long' : '') }, [el('span', { text: f.label }), el('strong', { text: f.value })]);
      }))]));
    });
    blocks.push(el('div', { class: 'sec' }, [el('h3', { text: 'الإقرار' }), el('div', { class: 'sec-grid' }, [info('الموافقة على الإقرار', d.consent ? 'وافق العميل' : '—')])]));
    flow(blocks, newPage);

    var imgs = d.documents.filter(function (x) { return /^image\//.test(x.mime); });
    var others = d.documents.filter(function (x) { return !/^image\//.test(x.mime); });
    var docBlocks = [];
    if (d.documents.length) {
      docBlocks.push(el('h2', { class: 'blk-title', text: 'المستندات المرفقة (' + d.documents.length + ')' }));
      for (var i = 0; i < imgs.length; i += 2) {
        docBlocks.push(el('div', { class: 'docs' }, imgs.slice(i, i + 2).map(function (x) {
          return el('figure', { class: 'doc' + (x.kind === 'doc_selfie' ? ' selfie' : '') }, [el('img', { src: docUrl(d.id, x.id), alt: '' }), el('figcaption', { text: (x.label || x.kind) + ' · ' + fmtDate(x.created_at) })]);
        })));
      }
      if (others.length) docBlocks.push(el('div', { class: 'note-line', text: 'ملفات PDF مرفقة (تُفتح من لوحة التحكم): ' + others.map(function (x) { return x.label || x.kind; }).join('، ') }));
    }
    if (d.events && d.events.length) {
      var EV = { submitted: 'استلام الطلب', status_changed: 'تغيير الحالة', note: 'ملاحظة', account_number_set: 'تسجيل رقم الحساب', document_added: 'إرفاق مستند', whatsapp_sent: 'رسالة واتساب للعميل' };
      docBlocks.push(el('h2', { class: 'blk-title', text: 'سجل الإجراءات' }));
      d.events.slice().reverse().forEach(function (e) {
        var what = EV[e.action] || e.action;
        if (e.action === 'status_changed') what += ': ' + (e.from_label || '—') + ' ← ' + e.to_label;
        docBlocks.push(el('div', { class: 'ev' }, [el('span', { class: 'ev-dot' }), el('div', null, [el('strong', { text: what }), e.note ? el('div', { class: 'ev-note', text: e.note }) : null]),
          el('small', { text: fmtDate(e.created_at, true) + (e.admin_name ? ' · ' + e.admin_name : '') })]));
      });
    }
    if (docBlocks.length) flow(docBlocks, newPage);
  }

  function customerReport(d) {
    docTitle = 'ملف عميل — ' + d.full_name;
    fileName = (d.reference || 'customer') + '.pdf';
    document.title = docTitle;
    clear(root); root.className = 'pages';
    dossier(d);
    finishPages();
  }

  function filterText(fl) {
    var parts = [];
    parts.push('الحالة: ' + (fl.status_label || 'الكل'));
    if (fl.account_type) parts.push('النوع: ' + ACCT[fl.account_type]);
    if (fl.branch_name) parts.push('الفرع: ' + fl.branch_name);
    if (fl.from || fl.to) parts.push('الفترة: ' + (fl.from ? fmtDate(fl.from) : '…') + ' — ' + (fl.to ? fmtDate(fl.to) : '…'));
    if (fl.q) parts.push('بحث: «' + fl.q + '»');
    return parts.join('  ·  ');
  }

  function customersReport(r) {
    docTitle = 'سجل العملاء';
    fileName = 'customers-' + new Date().toISOString().slice(0, 10) + '.pdf';
    document.title = docTitle + ' — ' + fmtDate(r.generated_at);
    clear(root); root.className = 'pages';
    var items = r.items;
    var by = { new: 0, under_review: 0, approved: 0, rejected: 0, archived: 0 };
    items.forEach(function (x) { by[x.status] = (by[x.status] || 0) + 1; });
    var sub = fmtDate(r.generated_at, true);
    var newPage = function () { return pageShell('سجل العملاء وطلبات فتح الحساب', sub); };

    // صفحة الملخص
    var body = newPage();
    body.appendChild(el('div', { class: 'cover' }, [
      el('div', { class: 'cover-eyebrow', text: 'تقرير إداري' }),
      el('h1', { text: r.full ? 'ملفات العملاء الكاملة' : 'سجل العملاء' }),
      el('p', { class: 'cover-filter', text: filterText(r.filters) }),
      el('div', { class: 'cover-meta' }, [info('عدد السجلات في التقرير', fmt(items.length)), info('أُعدّ بواسطة', r.generated_by), info('تاريخ الإصدار', fmtDate(r.generated_at, true))]),
    ]));
    var tiles = [['الإجمالي', items.length, 'st-navy'], ['جديدة', by.new, 'st-new'], ['قيد المراجعة', by.under_review, 'st-review'], ['مقبولة', by.approved, 'st-ok'], ['مرفوضة', by.rejected, 'st-bad'], ['مؤرشفة', by.archived, 'st-muted']];
    body.appendChild(el('div', { class: 'tiles' }, tiles.map(function (t) { return el('div', { class: 'tile ' + t[2] }, [el('span', { text: t[0] }), el('strong', { text: fmt(t[1]) })]); })));
    if (items.length) {
      var bar = el('div', { class: 'dist' });
      var legend = el('div', { class: 'dist-legend' });
      ['new', 'under_review', 'approved', 'rejected', 'archived'].forEach(function (k) {
        if (!by[k]) return;
        var pct = by[k] / items.length * 100;
        var seg = el('span', { class: 'seg ' + CST[k][1] }); seg.style.width = pct + '%';
        bar.appendChild(seg);
        legend.appendChild(el('span', null, [el('i', { class: CST[k][1] }), CST[k][0] + ' ' + fmt(by[k]) + ' (' + fmt(pct, 0) + '٪)']));
      });
      body.appendChild(el('div', { class: 'dist-wrap' }, [el('h3', { text: 'توزيع السجلات حسب الحالة' }), bar, legend]));
    }

    // الجدول
    var head = ['#', 'المرجع', 'العميل', 'الجوال / واتساب', 'الهوية', 'الفرع', 'تاريخ الطلب', 'الحالة'];
    function tablePage(b) {
      var tb = el('tbody');
      b.appendChild(el('table', { class: 'grid-table' }, [el('thead', null, el('tr', null, head.map(function (h) { return el('th', { text: h }); }))), tb]));
      return tb;
    }
    if (!items.length) body.appendChild(el('p', { class: 'note-line', text: 'لا توجد سجلات مطابقة للفلاتر المحددة.' }));
    else {
      body.appendChild(el('h2', { class: 'blk-title', text: 'قائمة السجلات' }));
      var curBody = body, tb = tablePage(curBody);
      items.forEach(function (x, i) {
        var tr = el('tr', null, [
          el('td', { class: 'n', text: String(i + 1) }),
          el('td', null, el('span', { class: 'ref', dir: 'ltr', text: x.reference })),
          el('td', null, [el('strong', { text: x.full_name }), x.business_name ? el('small', { text: x.business_name }) : el('small', { text: 'حساب ' + (ACCT[x.account_type] || '') })]),
          el('td', null, [el('span', { dir: 'ltr', text: x.phone }), x.whatsapp && x.whatsapp !== x.phone ? el('small', { dir: 'ltr', text: 'WA ' + x.whatsapp }) : null]),
          el('td', null, [el('span', { dir: 'ltr', text: x.id_number || '—' }), el('small', { text: IDT[x.id_type] || '' })]),
          el('td', { text: x.branch || '—' }),
          el('td', { class: 'n', text: fmtDate(x.created_at) }),
          el('td', null, [pill(x.status), x.account_number ? el('small', { dir: 'ltr', text: '# ' + x.account_number }) : null]),
        ]);
        tb.appendChild(tr);
        if (overflows(curBody) && tb.children.length > 1) { tb.removeChild(tr); curBody = newPage(); tb = tablePage(curBody); tb.appendChild(tr); }
      });
    }
    if (r.full) items.forEach(dossier);
    finishPages();
  }

  function finishPages() {
    numberPages();
    var btn = document.getElementById('pdfBtn');
    btn.hidden = false;
    btn.onclick = function () { downloadPdf(btn); };
    if (qs.get('download') === '1') waitImages().then(function () { downloadPdf(btn); });
    else if (qs.get('print') === '1') waitImages().then(function () { window.print(); });
  }
  function waitImages() {
    var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
    return Promise.all(imgs.map(function (im) { return im.complete ? null : new Promise(function (res) { im.onload = im.onerror = res; }); }))
      .then(function () { return document.fonts && document.fonts.ready; });
  }
  /** تنزيل ملف PDF حقيقي: كل صفحة A4 تُرسم كصورة عالية الدقة (تحافظ على الخط العربي والتصميم كما يظهر). */
  function downloadPdf(btn) {
    if (!window.jspdf || !window.html2canvas) { window.print(); return; }
    var status = document.getElementById('pdfStatus');
    UI.setBusy(btn, true, 'جارٍ الإنشاء…');
    document.body.classList.add('rendering');
    var pdf = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    pdf.setProperties({ title: docTitle, creator: 'أبو حذيفة للصرافة والتحويلات' });
    var scale = pages.length > 12 ? 1.6 : 2;
    var i = 0;
    function next() {
      if (i >= pages.length) {
        pdf.save(fileName);
        status.textContent = 'تم تنزيل الملف (' + pages.length + ' صفحة).';
        UI.setBusy(btn, false); document.body.classList.remove('rendering');
        return;
      }
      status.textContent = 'جارٍ تجهيز الصفحة ' + (i + 1) + ' من ' + pages.length + '…';
      window.html2canvas(pages[i].pg, { scale: scale, backgroundColor: '#ffffff', useCORS: true, logging: false }).then(function (canvas) {
        if (i > 0) pdf.addPage('a4', 'portrait');
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
        i++; setTimeout(next, 0);
      }).catch(function (e) {
        console.error(e);
        status.textContent = 'تعذّر إنشاء الملف مباشرة؛ استخدم «طباعة» ثم «حفظ بتنسيق PDF».';
        UI.setBusy(btn, false); document.body.classList.remove('rendering');
      });
    }
    waitImages().then(next);
  }

  function finish() {
    root.appendChild(el('p', { class: 'r-confidential', text: 'وثيقة داخلية سرية — يُمنع تداولها خارج الإدارة المخوّلة. اطلاعك على هذا التقرير مسجَّل في سجل العمليات.' }));
    if (qs.get('print') === '1') setTimeout(function () { window.print(); }, 600);
  }

  if (qs.get('customers')) {
    var keys = ['status', 'q', 'account_type', 'branch', 'from', 'to', 'full'];
    var query = keys.filter(function (k) { return qs.get(k); }).map(function (k) { return k + '=' + encodeURIComponent(qs.get(k)); }).join('&');
    UI.api('/api/admin/customers/report?' + query).then(customersReport).catch(fail);
  } else if (qs.get('customer')) UI.api('/api/admin/customers/' + encodeURIComponent(qs.get('customer'))).then(customerReport).catch(fail);
  else if (qs.get('response')) UI.api('/api/admin/responses/' + encodeURIComponent(qs.get('response'))).then(responseReport).catch(fail);
  else if (qs.get('survey')) UI.api('/api/admin/surveys/' + encodeURIComponent(qs.get('survey')) + '/report').then(surveyReport).catch(fail);
  else fail(new Error('لم يُحدد الاستبيان.'));
})();
