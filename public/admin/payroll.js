/* مسيّر الرواتب في لوحة التحكم: إنشاء مسيّر شهري، مراجعة الخصومات وتعديلها، الاعتماد والقفل، والتصدير لنظام المحاسبة. */
(function () {
  'use strict';
  window.AdminPayroll = function (K) {
    var el = K.el, icon = K.icon, clear = K.clear, fmtDate = K.fmtDate, api = K.api, can = K.can, PAGES = K.PAGES;
    var nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
    var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    var ST = { draft: ['مسودة', 'badge-warning'], approved: ['معتمد', 'badge-success'] };
    function money(v) { return v == null ? '—' : nf.format(v); }
    function monthName(p) { return MONTHS[Number(p.slice(5, 7)) - 1] + ' ' + p.slice(0, 4); }
    function toast(e) { UI.toast(e.message || e, 'error'); }
    function input(v, attrs) { return el('input', Object.assign({ class: 'input', value: v == null ? '' : String(v) }, attrs || {})); }
    function field(label, inp, hint) { return el('div', { class: 'field' }, [el('label', { class: 'label', text: label }), inp, hint ? el('span', { class: 'hint', text: hint }) : null]); }
    function hm(min) { min = Math.round(min || 0); if (!min) return '0'; var h = Math.floor(min / 60), m = min % 60; return (h ? h + ' س ' : '') + (m ? m + ' د' : ''); }

    PAGES['hr-payroll'] = function (page, params) {
      if (params.run) return runPage(page, Number(params.run));
      listPage(page);
    };

    // ═════════════ قائمة المسيّرات ═════════════
    function listPage(page) {
      function load() {
        clear(page); page.appendChild(K.loading());
        api('/hr/payroll/runs').then(draw).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(r) {
        clear(page);
        var actions = can('manage_salaries') ? [el('button', { class: 'btn btn-primary btn-sm', onclick: function () { createDialog(r.current_period, r.items); } }, [icon('plus', 16), 'مسيّر جديد'])] : [];
        page.appendChild(K.pageHead('مسيّر الرواتب', 'يُحتسب من العقد الساري وخصومات الحضور وأقساط السلف، ثم يُراجَع ويُعتمد ويُصدَّر إلى نظام المحاسبة. النظام لا يصرف الرواتب.', actions));
        if (!r.items.length) {
          page.appendChild(el('div', { class: 'card' }, K.emptyState('لا توجد مسيّرات بعد', can('manage_salaries') ? 'أنشئ مسيّر الشهر لاحتساب الرواتب من العقود والحضور.' : 'لم يُنشأ أي مسيّر بعد.', 'wallet')));
          return;
        }
        var tb = el('tbody', null, r.items.map(function (x) {
          var st = ST[x.status] || [x.status, 'badge'];
          return el('tr', { class: 'row-link', tabindex: '0', onclick: function () { K.go('hr-payroll', { run: x.id }); }, onkeydown: function (ev) { if (ev.key === 'Enter') K.go('hr-payroll', { run: x.id }); } }, [
            el('td', null, [el('strong', { text: monthName(x.period) }), el('small', { class: 'subtle', style: 'display:block', dir: 'ltr', text: x.period })]),
            el('td', null, el('span', { class: 'badge ' + st[1], text: st[0] })),
            el('td', { class: 'num', text: String(x.employees) }),
            el('td', null, x.totals.map(function (t) { return el('div', { class: 'num', text: money(t.gross) + ' ' + t.currency }); })),
            el('td', null, x.totals.map(function (t) { return el('div', { class: 'num', text: money(t.attendance_deduction + t.advance_deduction + t.other_deduction) + ' ' + t.currency }); })),
            el('td', null, x.totals.map(function (t) { return el('strong', { class: 'num', style: 'display:block', text: money(t.net) + ' ' + t.currency }); })),
            el('td', null, x.approved_at ? [el('span', { text: x.approved_by_name || '—' }), el('small', { class: 'subtle', style: 'display:block', text: fmtDate(x.approved_at, true) })] : el('span', { class: 'subtle', text: '—' })),
            el('td', null, x.exported_at ? el('span', { class: 'badge badge-info', text: 'صُدِّر' }) : el('span', { class: 'subtle', text: '—' })),
          ]);
        }));
        page.appendChild(el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [
          el('thead', null, el('tr', null, ['الشهر', 'الحالة', 'الموظفون', 'المستحق', 'الخصومات', 'الصافي', 'الاعتماد', 'التصدير'].map(function (h) { return el('th', { text: h }); }))), tb]))));
      }
      function createDialog(current, items) {
        var used = items.map(function (x) { return x.period; });
        var y = Number(current.slice(0, 4)), m = Number(current.slice(5, 7));
        var opts = [];
        for (var i = 0; i < 12; i++) {
          var p = y + '-' + String(m).padStart(2, '0');
          if (used.indexOf(p) === -1) opts.push(p);
          m -= 1; if (!m) { m = 12; y -= 1; }
        }
        if (!opts.length) { UI.toast('توجد مسيّرات لكل الأشهر الأخيرة.'); return; }
        var sel = el('select', { class: 'select' }, opts.map(function (p) { return el('option', { value: p, text: monthName(p) + (p === current ? ' (الشهر الحالي)' : '') }); }));
        // الافتراضي: الشهر السابق إن لم يكن له مسيّر
        if (opts.length > 1 && opts[0] === current) sel.value = opts[1];
        var notes = el('textarea', { class: 'textarea', maxlength: 500, placeholder: 'ملاحظات (اختياري)', style: 'min-height:60px' });
        UI.modal({ title: 'مسيّر رواتب جديد', body: el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
          field('الشهر', sel, 'يُحتسب لكل موظف لديه عقد ساري براتب خلال الشهر، بالتناسب مع أيام العقد.'),
          el('div', { class: 'alert alert-info' }, [icon('info', 18), el('span', { text: 'خصومات التأخير والغياب تُحتسب من الحضور حتى تاريخ اليوم وحسب إعدادات الخصم. يمكنك تعديل أي خصم أو إضافة مكافأة قبل الاعتماد.' })]),
          notes,
        ]), actions: [{ label: 'إنشاء واحتساب', class: 'btn-primary', onClick: function () {
          return api('/hr/payroll/runs', { method: 'POST', body: { period: sel.value, notes: notes.value } }).then(function (r) {
            UI.toast('أُنشئ المسيّر لـ ' + r.employees + ' موظف.', 'success');
            setTimeout(function () { K.go('hr-payroll', { run: r.id }); }, 30);
          }).catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }
      load();
    }

    // ═════════════ مسيّر شهر ═════════════
    function runPage(page, id) {
      var data = null;
      function load() {
        clear(page); page.appendChild(K.loading());
        api('/hr/payroll/runs/' + id).then(function (d) { data = d; draw(); }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function act(path, body, okMsg) {
        return api('/hr/payroll/runs/' + id + path, { method: 'POST', body: body || {} }).then(function (d) { data = d; UI.toast(okMsg, 'success'); draw(); }).catch(toast);
      }
      function draw() {
        clear(page);
        var run = data.run, draft = run.status === 'draft', manage = can('manage_salaries');
        var st = ST[run.status] || [run.status, 'badge'];
        var actions = [el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { K.go('hr-payroll'); } }, [icon('arrowRight', 16), 'كل المسيّرات'])];
        if (manage && draft) {
          actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { act('/recalculate', null, 'أُعيد الاحتساب مع الإبقاء على تعديلاتك.'); } }, [icon('refresh', 16), 'إعادة الاحتساب']));
          actions.push(el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
            UI.confirm('اعتماد مسيّر ' + monthName(run.period), 'بعد الاعتماد يُقفل المسيّر ولا يمكن تعديله إلا بإعادة فتحه، وتُحتسب أقساط السلف المخصومة. تأكد من مراجعة كل الخصومات.', 'اعتماد').then(function (ok) { if (ok) act('/approve', null, 'اعتُمد المسيّر. يمكنك الآن تصديره لنظام المحاسبة.'); });
          } }, [icon('check', 16), 'اعتماد']));
        }
        if (!draft) {
          actions.push(el('a', { class: 'btn btn-primary btn-sm', href: '/api/admin/hr/payroll/runs/' + id + '/export.xlsx' }, [icon('download', 16), 'تصدير Excel']));
          actions.push(el('a', { class: 'btn btn-secondary btn-sm', href: '/api/admin/hr/payroll/runs/' + id + '/export.csv' }, [icon('download', 16), 'CSV']));
          if (manage) actions.push(el('button', { class: 'btn btn-ghost btn-sm', onclick: reopenDialog }, [icon('edit', 16), 'إعادة فتح']));
        }
        page.appendChild(K.pageHead('مسيّر رواتب ' + monthName(run.period), null, actions));
        var meta = el('div', { class: 'card panel', style: 'margin-bottom:14px' }, el('div', { class: 'chips' }, [
          el('span', { class: 'badge ' + st[1], text: st[0] }),
          el('span', { class: 'subtle', text: 'الفترة: ' + fmtDate(run.from_date) + ' — ' + fmtDate(run.to_date) }),
          run.calculated_at ? el('span', { class: 'subtle', text: 'آخر احتساب: ' + fmtDate(run.calculated_at, true) }) : null,
          run.approved_at ? el('span', { class: 'subtle', text: 'اعتمده ' + (run.approved_by_name || '—') + ' في ' + fmtDate(run.approved_at, true) }) : null,
          run.exported_at ? el('span', { class: 'subtle', text: 'آخر تصدير: ' + fmtDate(run.exported_at, true) }) : null,
          run.notes ? el('span', { text: run.notes }) : null,
        ]));
        page.appendChild(meta);
        if (data.negative) page.appendChild(el('div', { class: 'alert alert-danger', style: 'margin-bottom:14px' }, [icon('alert', 18), el('span', { text: data.negative + ' موظف صافي راتبه سالب. خفّض الخصومات أو قسط السلفة قبل الاعتماد.' })]));
        if (draft && manage) page.appendChild(el('div', { class: 'alert alert-info', style: 'margin-bottom:14px' }, [icon('info', 18), el('span', { text: 'انقر على أي موظف لتعديل خصم الحضور أو قسط السلفة أو إضافة مكافأة/خصم، مع ملاحظة توضّح السبب. التعديلات تبقى عند إعادة الاحتساب.' })]));

        // الإجماليات لكل عملة
        page.appendChild(el('div', { class: 'kpis' }, data.totals.length ? data.totals.reduce(function (acc, t) {
          return acc.concat([
            K.kpi('إجمالي المستحق', 'wallet', money(t.gross), t.currency_label, t.employees + ' موظف'),
            K.kpi('خصومات الحضور', 'clock', money(t.attendance_deduction), t.currency_label),
            K.kpi('أقساط السلف وخصومات أخرى', 'list', money(t.advance_deduction + t.other_deduction), t.currency_label, t.bonus ? 'إضافات: ' + money(t.bonus) : null),
            K.kpi('صافي الرواتب', 'check', money(t.net), t.currency_label),
          ]);
        }, []) : [K.kpi('الموظفون', 'users', '0')]));

        if (!data.lines.length) {
          page.appendChild(el('div', { class: 'card' }, K.emptyState('لا يوجد موظفون في هذا المسيّر', 'المسيّر يشمل الموظفين الذين لديهم عقد ساري براتب خلال الشهر. أضف الرواتب في عقود العمل ثم أعد الاحتساب.', 'wallet')));
        } else {
          var search = el('input', { class: 'input', placeholder: 'بحث بالاسم أو الرقم الوظيفي…' });
          page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), search])]));
          var card = el('div', { class: 'card' });
          page.appendChild(card);
          var fill = function () {
            clear(card);
            var term = search.value.trim().toLowerCase();
            var rows = data.lines.filter(function (l) { return !term || (l.full_name + ' ' + l.employee_number).toLowerCase().indexOf(term) !== -1; });
            var tb = el('tbody', null, rows.map(function (l) {
              var edited = l.attendance_override != null || l.advance_override != null || l.bonus || l.other_deduction;
              var open = function () { lineDialog(l, draft && manage); };
              return el('tr', { class: 'row-link', tabindex: '0', onclick: open, onkeydown: function (ev) { if (ev.key === 'Enter') open(); } }, [
                el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(l.full_name) }), el('div', null, [el('span', { text: l.full_name }), el('small', { text: l.employee_number + (l.department_name ? ' · ' + l.department_name : '') })])])),
                el('td', { class: 'num' }, [el('div', { text: money(l.gross) }), l.paid_days < l.period_days ? el('small', { class: 'subtle', text: l.paid_days + '/' + l.period_days + ' يوم' }) : null]),
                el('td', { class: 'num' }, [el('div', { text: money(l.attendance_deduction) }), l.attendance_override != null ? el('small', { class: 'badge badge-warning', text: 'معدّل' }) : (l.attendance.late_minutes || l.attendance.absent) ? el('small', { class: 'subtle', text: (l.attendance.absent ? l.attendance.absent + ' غياب ' : '') + (l.attendance.late_minutes ? hm(l.attendance.late_minutes) + ' تأخير' : '') }) : null]),
                el('td', { class: 'num', text: money(l.advance_deduction) }),
                el('td', { class: 'num', text: l.bonus ? '+' + money(l.bonus) : '—' }),
                el('td', { class: 'num', text: l.other_deduction ? money(l.other_deduction) : '—' }),
                el('td', { class: 'num' }, [el('strong', { class: l.net < 0 ? 'text-danger' : '', text: money(l.net) }), el('small', { class: 'subtle', style: 'display:block', text: l.currency })]),
                el('td', null, edited ? el('span', { class: 'badge badge-info', title: l.note || '', text: 'تعديل يدوي' }) : el('span', { class: 'subtle', text: '—' })),
              ]);
            }));
            card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الموظف', 'المستحق', 'خصم الحضور', 'قسط السلفة', 'إضافات', 'خصومات أخرى', 'الصافي', ''].map(function (h) { return el('th', { text: h }); }))), tb])));
          };
          search.addEventListener('input', UI.debounce(fill, 150));
          fill();
        }
        if (manage && draft) {
          page.appendChild(el('div', { style: 'margin-top:14px' }, el('button', { class: 'btn btn-danger-ghost btn-sm', onclick: function () {
            UI.confirm('حذف المسودة', 'سيُحذف مسيّر ' + monthName(run.period) + ' وكل تعديلاته. يمكنك إنشاؤه من جديد لاحقاً.', 'حذف', true).then(function (ok) {
              if (ok) api('/hr/payroll/runs/' + id, { method: 'DELETE' }).then(function () { UI.toast('حُذفت المسودة.', 'success'); K.go('hr-payroll'); }).catch(toast);
            });
          } }, [icon('trash', 16), 'حذف المسودة'])));
        }
      }
      function reopenDialog() {
        var reason = el('textarea', { class: 'textarea', maxlength: 500, placeholder: 'سبب إعادة الفتح (يُسجَّل في سجل العمليات)', style: 'min-height:70px' });
        UI.modal({ title: 'إعادة فتح المسيّر', body: el('div', { style: 'display:flex;flex-direction:column;gap:10px' }, [
          el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: data.run.exported_at ? 'هذا المسيّر صُدِّر لنظام المحاسبة. بعد التعديل والاعتماد صدّره مجدداً وحدّث نظام المحاسبة.' : 'يعود المسيّر مسودة قابلة للتعديل حتى تعتمده من جديد.' })]),
          reason]), actions: [{ label: 'إعادة فتح', class: 'btn-primary', onClick: function () {
          return api('/hr/payroll/runs/' + id + '/reopen', { method: 'POST', body: { reason: reason.value } }).then(function (d) { data = d; UI.toast('أُعيد فتح المسيّر.', 'success'); draw(); }).catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }
      function lineDialog(l, editable) {
        var a = l.attendance || {};
        var autoAtt = l.late_deduction + l.absence_deduction;
        var info = el('div', { class: 'pay-breakdown' }, [
          row('الراتب الأساسي الشهري', money(l.monthly_basic)),
          l.allowances.length ? row('البدلات', l.allowances.map(function (x) { return x.name + ': ' + money(x.amount); }).join(' · ')) : null,
          row('أيام الاستحقاق', l.paid_days + ' من ' + l.period_days),
          row('إجمالي المستحق', money(l.gross) + ' ' + l.currency, true),
          row('الحضور (حتى ' + (a.to ? fmtDate(a.to) : '—') + ')', a.scheduled ? (a.scheduled + ' يوم مجدول · ' + (a.present || 0) + ' حضور · ' + (a.absent || 0) + ' غياب · ' + hm(a.late_minutes) + ' تأخير' + (a.unpaid_leave ? ' · ' + a.unpaid_leave + ' إجازة بلا راتب' : '')) : 'لا يوجد جدول دوام لهذا الشهر'),
          row('خصم الحضور التلقائي', money(l.late_deduction) + ' تأخير + ' + money(l.absence_deduction) + ' غياب = ' + money(autoAtt)),
          row('السلف المعتمدة', l.advances.length ? l.advances.map(function (x) { return (x.reference || '#' + x.request_id) + ': المتبقي ' + money(x.remaining_before); }).join(' · ') + ' — القسط المقترح ' + money(l.advance_suggested) : 'لا توجد'),
        ]);
        function row(k, v, strong) { return el('div', { class: 'qa' }, [el('div', { class: 'q', text: k }), el(strong ? 'strong' : 'div', { class: 'a', text: v })]); }
        if (!editable) {
          UI.modal({ title: l.full_name, wide: true, body: el('div', null, [info, row('صافي الراتب', money(l.net) + ' ' + l.currency, true), l.note ? row('ملاحظة', l.note) : null]), actions: [{ label: 'إغلاق', class: 'btn-ghost' }] });
          return;
        }
        var att = input(l.attendance_override == null ? '' : l.attendance_override, { inputmode: 'decimal', dir: 'ltr', placeholder: 'تلقائي: ' + money(autoAtt) });
        var adv = input(l.advance_override == null ? '' : l.advance_override, { inputmode: 'decimal', dir: 'ltr', placeholder: 'تلقائي: ' + money(l.advance_suggested), disabled: !l.advances.length });
        var bonus = input(l.bonus || '', { inputmode: 'decimal', dir: 'ltr', placeholder: '0' });
        var other = input(l.other_deduction || '', { inputmode: 'decimal', dir: 'ltr', placeholder: '0' });
        var note = el('textarea', { class: 'textarea', maxlength: 500, placeholder: 'سبب التعديل (مطلوب عند تغيير أي مبلغ)', style: 'min-height:60px', text: l.note || '' });
        var net = el('strong', { class: 'num' });
        function num(i, fallback) { var v = String(i.value).replace(/[,\s]/g, ''); return v === '' ? fallback : Number(v); }
        function calc() {
          var n = l.gross + num(bonus, 0) - num(att, autoAtt) - num(adv, l.advance_suggested) - num(other, 0);
          net.textContent = isFinite(n) ? money(Math.round(n * 100) / 100) + ' ' + l.currency : '—';
          net.className = 'num' + (n < 0 ? ' text-danger' : '');
        }
        [att, adv, bonus, other].forEach(function (i) { i.addEventListener('input', calc); });
        calc();
        UI.modal({ title: l.full_name + ' — ' + monthName(data.run.period), wide: true, body: el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
          info,
          el('div', { class: 'form-grid' }, [
            field('خصم الحضور', att, 'اتركه فارغاً للقيمة التلقائية، أو 0 لإلغاء الخصم'),
            field('قسط السلفة', adv, l.advances.length ? 'اتركه فارغاً للقسط المقترح' : 'لا توجد سلفة معتمدة'),
            field('إضافات / مكافأة', bonus), field('خصومات أخرى', other),
          ]),
          note,
          el('div', { class: 'qa' }, [el('div', { class: 'q', text: 'صافي الراتب بعد التعديل' }), net]),
        ]), actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
          return api('/hr/payroll/lines/' + l.id, { method: 'PATCH', body: { attendance_override: att.value, advance_override: adv.value, bonus: bonus.value, other_deduction: other.value, note: note.value } })
            .then(function () { UI.toast('حُفظ التعديل.', 'success'); load(); })
            .catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }
      load();
    }
  };
})();
