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

  function customerReport(d) {
    var ST = { new: 'جديد', under_review: 'قيد المراجعة', approved: 'مقبول', rejected: 'مرفوض', archived: 'مؤرشف' };
    document.title = 'طلب فتح حساب — ' + d.full_name;
    clear(root);
    root.appendChild(cover('طلب فتح حساب', d.full_name + ' · ' + d.reference,
      ['الحالة: ' + (ST[d.status] || d.status) + (d.account_number ? ' · رقم الحساب ' + d.account_number : ''), 'تاريخ الطلب: ' + fmtDate(d.created_at, true), 'تاريخ الطباعة: ' + fmtDate(new Date().toISOString(), true)]));
    if (d.is_pep) root.appendChild(el('div', { class: 'alert alert-warning' }, el('span', { text: 'العميل شخص معرّض سياسياً (PEP) حسب إفادته.' })));
    d.sections.forEach(function (s) {
      root.appendChild(el('h2', { text: s.title }));
      s.fields.forEach(function (f) { root.appendChild(el('div', { class: 'r-qa' }, [el('div', { class: 'q', text: f.label }), el('div', { class: 'a', text: f.value })])); });
    });
    var imgs = d.documents.filter(function (x) { return /^image\//.test(x.mime); });
    if (d.documents.length) {
      root.appendChild(el('h2', { text: 'المستندات' }));
      root.appendChild(table(['المستند', 'النوع', 'الحجم'], d.documents.map(function (x) { return [x.label || x.kind, x.mime === 'application/pdf' ? 'PDF' : 'صورة', Math.max(1, Math.round(x.size / 1024)) + ' KB']; })));
      imgs.forEach(function (x) {
        root.appendChild(el('figure', { class: 'r-doc' }, [el('img', { src: '/api/admin/customers/' + d.id + '/documents/' + x.id, alt: x.label || '' }), el('figcaption', { text: x.label || x.kind })]));
      });
    }
    if (d.events.length) {
      root.appendChild(el('h2', { text: 'سجل الإجراءات' }));
      root.appendChild(table(['التاريخ', 'الإجراء', 'بواسطة', 'ملاحظة'], d.events.map(function (e) {
        return [fmtDate(e.created_at, true), e.action === 'status_changed' ? ('تغيير الحالة إلى ' + e.to_label) : e.action === 'submitted' ? 'استلام الطلب' : e.action, e.admin_name || '—', e.note || '—'];
      })));
    }
    finish();
  }

  function finish() {
    root.appendChild(el('p', { class: 'r-confidential', text: 'وثيقة داخلية سرية — يُمنع تداولها خارج الإدارة المخوّلة. اطلاعك على هذا التقرير مسجَّل في سجل العمليات.' }));
    if (qs.get('print') === '1') setTimeout(function () { window.print(); }, 600);
  }

  if (qs.get('customer')) UI.api('/api/admin/customers/' + encodeURIComponent(qs.get('customer'))).then(customerReport).catch(fail);
  else if (qs.get('response')) UI.api('/api/admin/responses/' + encodeURIComponent(qs.get('response'))).then(responseReport).catch(fail);
  else if (qs.get('survey')) UI.api('/api/admin/surveys/' + encodeURIComponent(qs.get('survey')) + '/report').then(surveyReport).catch(fail);
  else fail(new Error('لم يُحدد الاستبيان.'));
})();
