/* الدوام والحضور في لوحة التحكم: جداول الدوام الأسبوعية، الحضور اليومي، التقرير الشهري، الورديات والإعدادات وشاشة الفرع. */
(function () {
  'use strict';
  window.AdminAttendance = function (K) {
    var el = K.el, icon = K.icon, clear = K.clear, fmt = K.fmt, fmtDate = K.fmtDate, api = K.api, can = K.can, PAGES = K.PAGES;
    var ST = {
      present: ['حاضر', 'badge-success'], late: ['متأخر', 'badge-warning'], absent: ['غائب', 'badge-danger'], in_progress: ['في الدوام', 'badge-info'],
      not_in: ['لم يحضر بعد', 'badge-warning'], missing_out: ['لم يسجّل انصرافاً', 'badge-warning'], leave: ['إجازة', 'badge-info'], holiday: ['إجازة رسمية', 'badge-info'],
      off: ['راحة', 'badge'], upcoming: ['لم يبدأ', 'badge'], extra: ['خارج الجدول', 'badge-info'], unscheduled: ['بلا جدول', 'badge'],
    };
    var COLOR_LABEL = { turq: 'فيروزي', navy: 'كحلي', amber: 'كهرماني', green: 'أخضر', purple: 'بنفسجي', rose: 'وردي', gray: 'رمادي' };
    var META = null;
    function meta(force) {
      if (META && !force) return Promise.resolve(META);
      return api('/hr/attendance/meta').then(function (m) { META = m; return m; });
    }
    function toast(e) { UI.toast(e.message || e, 'error'); }
    function field(label, input, hint) { return el('div', { class: 'field' }, [el('label', { class: 'label', text: label }), input, hint ? el('span', { class: 'hint', text: hint }) : null]); }
    function input(v, attrs) { return el('input', Object.assign({ class: 'input', value: v == null ? '' : String(v) }, attrs || {})); }
    function select(options, v, attrs) {
      var s = el('select', Object.assign({ class: 'select' }, attrs || {}), options.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      s.value = v == null ? '' : String(v);
      return s;
    }
    function addDays(d, n) { var t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
    function dm(d) { return d.slice(8, 10) + '/' + d.slice(5, 7); }
    function timeOf(iso, tz) {
      if (!iso) return '—';
      try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)); } catch (e) { return iso.slice(11, 16); }
    }
    function hm(min) { min = Math.round(min || 0); if (!min) return '—'; var h = Math.floor(min / 60), m = min % 60; return (h ? h + ' س ' : '') + (m ? m + ' د' : ''); }
    function shiftChip(s) { return el('span', { class: 'att-chip att-c-' + (s.color || 'gray') }, [el('b', { text: s.name }), el('span', { class: 'num', dir: 'ltr', text: s.start_time + '–' + s.end_time })]); }
    var nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

    // ═════════════ جدول الدوام الأسبوعي ═════════════
    PAGES['hr-schedule'] = function (page, params) {
      var week = params.week || null;
      var pending = {};
      function load() {
        clear(page); page.appendChild(K.loading());
        Promise.all([api('/hr/schedule' + (week ? '?week=' + week : '')), meta()]).then(function (x) { pending = {}; draw(x[0], x[1]); }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(s, m) {
        clear(page);
        week = s.week_start;
        var manage = m.can_manage;
        var active = s.shifts.filter(function (x) { return x.is_active; });
        var byId = {}; s.shifts.forEach(function (x) { byId[x.id] = x; });
        var cur = {}; s.entries.forEach(function (e) { cur[e.employee_id + '|' + e.work_date] = e; });
        var saveBtn = el('button', { class: 'btn btn-primary btn-sm', disabled: true, onclick: save }, [icon('check', 16), el('span', { text: 'حفظ التغييرات' })]);
        function refreshSave() {
          var n = Object.keys(pending).length;
          saveBtn.disabled = !n;
          saveBtn.lastChild.textContent = n ? 'حفظ التغييرات (' + n + ')' : 'حفظ التغييرات';
        }
        function save() {
          var entries = Object.keys(pending).map(function (k) { var p = k.split('|'); return { employee_id: Number(p[0]), date: p[1], value: pending[k] }; });
          saveBtn.disabled = true;
          return api('/hr/schedule', { method: 'PUT', body: { entries: entries } }).then(function () { UI.toast('حُفظ الجدول.' + (s.published ? ' انشره مجدداً ليصل التعديل للموظفين.' : ''), 'success'); load(); }).catch(function (e) { toast(e); refreshSave(); });
        }
        var actions = [];
        if (manage) {
          actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: fillWeek }, [icon('calendar', 16), 'تعبئة الأسبوع']));
          actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: copyPrev }, [icon('copy', 16), 'نسخ الأسبوع السابق']));
          actions.push(saveBtn);
          actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: publish }, [icon('bell', 16), s.published ? 'إعادة النشر' : 'نشر للموظفين']));
        }
        refreshSave();
        page.appendChild(K.pageHead('جداول الدوام', 'جدول أسبوعي لكل موظف (السبت إلى الجمعة). لا يرى الموظف جدوله إلا بعد النشر، ويصله إشعار عند النشر.', actions));

        // شريط الأسبوع
        var status = s.published
          ? el('span', { class: 'badge badge-dot ' + (s.changed_after_publish ? 'badge-warning' : 'badge-success'), text: s.changed_after_publish ? 'عُدّل بعد النشر (' + s.changed_after_publish + ')' : 'منشور' })
          : el('span', { class: 'badge badge-dot', text: 'غير منشور' });
        page.appendChild(el('div', { class: 'card att-weekbar' }, [
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'الأسبوع السابق', onclick: function () { go(addDays(week, -7)); } }, icon('chevronRight', 18)),
          el('div', { class: 'att-weekbar-title' }, [el('strong', { text: 'أسبوع ' + fmtDate(s.week_start) + ' — ' + fmtDate(s.week_end) }), status]),
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'الأسبوع التالي', onclick: function () { go(addDays(week, 7)); } }, icon('chevronLeft', 18)),
          el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { go(m.today); } }, 'هذا الأسبوع'),
          el('div', { class: 'att-legend' }, active.map(shiftChip)),
        ]));
        function go(w) {
          if (Object.keys(pending).length && !window.confirm('لديك تغييرات غير محفوظة. هل تريد تجاهلها؟')) return;
          week = w; load();
        }

        if (!s.employees.length) { page.appendChild(el('div', { class: 'card' }, K.emptyState('لا يوجد موظفون نشطون', 'أضف الموظفين من «ملفات الموظفين» أولاً.', 'users'))); return; }

        var head = el('tr', null, [el('th', { text: 'الموظف' })].concat(s.days.map(function (d) {
          return el('th', { class: 'att-dh' + (d.date === m.today ? ' today' : '') + (d.holiday ? ' hol' : '') }, [el('span', { text: d.name }), el('small', { class: 'num', text: dm(d.date) }), d.holiday ? el('small', { class: 'att-hol', text: d.holiday }) : null]);
        })));
        var opts = [['', '—'], ['off', 'راحة']].concat(active.map(function (x) { return [String(x.id), x.name]; }));
        var tb = el('tbody', null, s.employees.map(function (e) {
          return el('tr', null, [el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(e.full_name) }), el('div', null, [el('span', { text: e.full_name }), el('small', { text: e.employee_number + (e.department_name ? ' · ' + e.department_name : '') })])]))].concat(s.days.map(function (d) {
            var key = e.id + '|' + d.date;
            var en = cur[key];
            var leave = (s.leaves[e.id] || {})[d.date];
            var td = el('td', { class: 'att-cell' + (d.holiday ? ' hol' : '') });
            var val = en ? (en.kind === 'off' ? 'off' : String(en.shift_id || '')) : '';
            function paint(v) {
              var sh = byId[v];
              td.className = 'att-cell' + (d.holiday ? ' hol' : '') + (v === 'off' ? ' off' : sh ? ' att-c-' + sh.color : '') + (key in pending ? ' dirty' : '');
            }
            if (manage) {
              var o = opts.slice();
              if (en && en.kind === 'shift' && en.shift_id && !active.some(function (x) { return x.id === en.shift_id; })) o.push([String(en.shift_id), (byId[en.shift_id] ? byId[en.shift_id].name : 'وردية') + ' (موقوفة)']);
              var shown = key in pending ? (pending[key] == null ? '' : String(pending[key])) : val;
              var sel = select(o, shown, { 'aria-label': e.full_name + ' — ' + d.name });
              sel.addEventListener('change', function () {
                var v = sel.value;
                if (v === val) delete pending[key]; else pending[key] = v === '' ? null : v === 'off' ? 'off' : Number(v);
                paint(v); refreshSave();
              });
              td.appendChild(sel);
            } else {
              td.appendChild(el('span', { class: 'att-ro', text: val === 'off' ? 'راحة' : en && en.kind === 'shift' ? (byId[en.shift_id] ? byId[en.shift_id].name : 'وردية') + ' ' + en.start_time + '–' + en.end_time : '—' }));
            }
            if (en && en.kind === 'shift' && byId[en.shift_id] && (en.start_time !== byId[en.shift_id].start_time || en.end_time !== byId[en.shift_id].end_time)) td.appendChild(el('small', { class: 'num att-snap', dir: 'ltr', text: en.start_time + '–' + en.end_time }));
            if (leave) td.appendChild(el('span', { class: 'att-leave', text: leave.leave_type === 'sick' ? 'إجازة مرضية' : 'إجازة' }));
            paint(manage && key in pending ? (pending[key] == null ? '' : String(pending[key])) : val);
            return td;
          })));
        }));
        page.appendChild(el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'table att-grid' }, [el('thead', null, head), tb]))));
        page.appendChild(el('p', { class: 'subtle att-note', text: 'الإجازات المعتمدة والإجازات الرسمية تُستثنى تلقائياً من الغياب. عند تعديل وقت وردية يُحفظ في كل يوم الوقت الذي كان مجدولاً حينها.' }));

        function fillWeek() {
          var dayShift = select(active.map(function (x) { return [String(x.id), x.name + ' ' + x.start_time + '–' + x.end_time]; }), active[0] ? active[0].id : '');
          var friSel = select([['off', 'راحة']].concat(active.map(function (x) { return [String(x.id), x.name + ' ' + x.start_time + '–' + x.end_time]; })), m.settings.friday_shift_id || 'off');
          var overwrite = el('input', { type: 'checkbox' });
          var body = el('div', { class: 'form-grid' }, [
            field('الوردية لأيام السبت إلى الخميس', dayShift),
            field('يوم الجمعة', friSel, 'الافتراضي: نصف دوام'),
            el('label', { class: 'checkbox full' }, [overwrite, el('span', { text: 'استبدال الخانات المعبّأة أيضاً' })]),
          ]);
          UI.modal({ title: 'تعبئة الأسبوع لكل الموظفين', body: body, actions: [
            { label: 'تعبئة', class: 'btn-primary', onClick: function () {
              s.employees.forEach(function (e) {
                s.days.forEach(function (d) {
                  var key = e.id + '|' + d.date;
                  if (d.holiday || (s.leaves[e.id] || {})[d.date]) return;
                  if (!overwrite.checked && (cur[key] || key in pending)) return;
                  var v = d.dow === 5 ? friSel.value : dayShift.value;
                  pending[key] = v === 'off' ? 'off' : Number(v);
                });
              });
              var n = Object.keys(pending).length;
              draw(s, m);
              UI.toast('عُبّئت ' + n + ' خانة. راجعها ثم اضغط «حفظ التغييرات».', 'success');
            } },
            { label: 'إلغاء', class: 'btn-ghost' },
          ] });
        }
        function copyPrev() {
          UI.confirm('نسخ الأسبوع السابق', 'سيُستبدل جدول هذا الأسبوع بالكامل بجدول أسبوع ' + fmtDate(addDays(week, -7)) + '.', 'نسخ').then(function (ok) {
            if (!ok) return;
            api('/hr/schedule/copy', { method: 'POST', body: { from_week: addDays(week, -7), to_week: week } }).then(function (r) { UI.toast('نُسخت ' + r.copied + ' خانة.', 'success'); load(); }).catch(toast);
          });
        }
        function publish() {
          if (Object.keys(pending).length) { UI.toast('احفظ التغييرات أولاً.', 'error'); return; }
          UI.confirm(s.published ? 'إعادة نشر الجدول' : 'نشر الجدول', 'سيصل إشعار لكل موظف له دوام في هذا الأسبوع، ويظهر الجدول في بوابته.', 'نشر').then(function (ok) {
            if (!ok) return;
            api('/hr/schedule/publish', { method: 'POST', body: { week: week } }).then(function (r) { UI.toast('نُشر الجدول وأُشعر ' + r.notified + ' موظف.', 'success'); load(); }).catch(toast);
          });
        }
      }
      load();
    };

    // ═════════════ الحضور: اليوم + التقرير الشهري ═════════════
    PAGES['hr-attendance'] = function (page, params) {
      var tab = params.tab || 'day';
      var date = params.date || null;
      var month = params.month || null;
      function load() {
        clear(page); page.appendChild(K.loading());
        meta().then(function (m) {
          if (!date) date = m.today;
          if (!month) month = m.today.slice(0, 7);
          return (tab === 'day' ? api('/hr/attendance/day?date=' + date) : api('/hr/attendance/report?month=' + month)).then(function (d) { draw(d, m); });
        }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(d, m) {
        clear(page);
        var actions = [];
        if (tab === 'report') actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { exportCsv(d); } }, [icon('download', 16), 'تصدير CSV']));
        page.appendChild(K.pageHead('الحضور والانصراف', 'يسجّل الموظف حضوره وانصرافه بمسح رمز QR الظاهر على شاشة الفرع من بوابته. مهلة السماح ' + m.settings.grace_minutes + ' دقائق.', actions));
        if (!m.kiosk_enabled) page.appendChild(el('div', { class: 'alert alert-warning att-alert' }, [icon('qr', 18), el('span', { text: 'شاشة الحضور في الفرع غير مفعّلة بعد، فلا يستطيع الموظفون التسجيل. فعّلها من «الورديات والإعدادات».' }),
          can('manage_hr') ? el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { K.go('hr-shifts'); } }, 'تفعيل') : null]));
        var tabs = el('div', { class: 'status-tabs' });
        [['day', 'الحضور اليومي'], ['report', 'التقرير الشهري']].forEach(function (t) {
          tabs.appendChild(el('button', { class: 'tab' + (tab === t[0] ? ' active' : ''), onclick: function () { tab = t[0]; load(); } }, t[1]));
        });
        page.appendChild(tabs);
        if (tab === 'day') drawDay(d, m); else drawReport(d, m);
      }

      function drawDay(d, m) {
        var tz = m.settings.timezone;
        var picker = input(d.date, { type: 'date', max: m.today, 'aria-label': 'التاريخ' });
        picker.addEventListener('change', function () { if (picker.value) { date = picker.value; load(); } });
        page.appendChild(el('div', { class: 'card filters' }, [
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'اليوم السابق', onclick: function () { date = addDays(date, -1); load(); } }, icon('chevronRight', 18)),
          picker,
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'اليوم التالي', disabled: d.date >= m.today, onclick: function () { date = addDays(date, 1); load(); } }, icon('chevronLeft', 18)),
          d.date !== m.today ? el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { date = m.today; load(); } }, 'اليوم') : null,
          d.holiday ? el('span', { class: 'badge badge-info', text: 'إجازة رسمية: ' + d.holiday }) : null,
        ]));
        var c = d.counts;
        var onDuty = (c.present || 0) + (c.late || 0) + (c.in_progress || 0) + (c.missing_out || 0);
        var expected = d.rows.filter(function (r) { return r.scheduled_minutes; }).length;
        page.appendChild(el('div', { class: 'kpis' }, [
          K.kpi('حضروا', 'check', fmt(onDuty), '/ ' + fmt(expected), null, expected ? onDuty / expected * 100 : null),
          K.kpi('متأخرون', 'clock', fmt((c.late || 0) + d.rows.filter(function (r) { return r.status === 'in_progress' && r.late_minutes; }).length)),
          K.kpi('غائبون', 'alert', fmt(c.absent || 0), null, c.not_in ? c.not_in + ' لم يحضروا بعد' : null),
          K.kpi('إجازة أو راحة', 'calendar', fmt((c.leave || 0) + (c.off || 0) + (c.holiday || 0))),
        ]));
        var card = el('div', { class: 'card' });
        page.appendChild(card);
        if (!d.rows.length) { card.appendChild(K.emptyState('لا يوجد دوام مجدول لهذا اليوم', d.unscheduled ? d.unscheduled + ' موظف بلا جدول. أعدّ الجدول من «جداول الدوام».' : null, 'calendar')); return; }
        var order = { late: 0, absent: 1, not_in: 2, missing_out: 3, in_progress: 4, present: 5, extra: 6, upcoming: 7, leave: 8, holiday: 9, off: 10 };
        var rows = d.rows.slice().sort(function (a, b) { return (order[a.status] - order[b.status]) || a.employee.full_name.localeCompare(b.employee.full_name, 'ar'); });
        var tb = el('tbody', null, rows.map(function (r) {
          var sh = r.shift && r.shift.kind === 'shift' ? r.shift.start_time + '–' + r.shift.end_time : r.status === 'off' ? 'راحة' : '—';
          return el('tr', null, [
            el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(r.employee.full_name) }), el('div', null, [el('span', { text: r.employee.full_name }), el('small', { text: r.employee.employee_number + (r.employee.department_name ? ' · ' + r.employee.department_name : '') })])])),
            el('td', { class: 'num', dir: 'ltr', text: sh }),
            el('td', { class: 'num' }, [timeOf(r.check_in, tz), r.in_method === 'manual' ? el('small', { class: 'subtle', text: ' يدوي' }) : null]),
            el('td', { class: 'num' }, [timeOf(r.check_out, tz), r.out_method === 'manual' ? el('small', { class: 'subtle', text: ' يدوي' }) : null]),
            el('td', { class: 'num', text: r.late_minutes ? r.late_minutes + ' د' : '—' }),
            el('td', { class: 'num', text: hm(r.worked_minutes) }),
            el('td', null, [K.badge(ST, r.status), r.edited ? el('span', { class: 'subtle att-edited', title: r.note || '', text: ' (معدّل)' }) : null]),
            el('td', null, can('manage_hr') && r.status !== 'upcoming' ? el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { correct(r, d.date, tz); } }, [icon('edit', 14), 'تصحيح']) : null),
          ]);
        }));
        card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الموظف', 'الوردية', 'الحضور', 'الانصراف', 'التأخير', 'ساعات العمل', 'الحالة', ''].map(function (h) { return el('th', { text: h }); }))), tb])));
        if (d.unscheduled) card.appendChild(el('p', { class: 'subtle att-note', text: d.unscheduled + ' موظف بلا جدول في هذا اليوم.' }));
      }

      function correct(r, d, tz) {
        var inI = input(r.check_in ? timeOf(r.check_in, tz) : '', { type: 'time' });
        var outI = input(r.check_out ? timeOf(r.check_out, tz) : '', { type: 'time' });
        var note = el('textarea', { class: 'textarea', rows: 2, maxlength: 300, placeholder: 'مثال: نسي التسجيل وأكد المدير حضوره' });
        var body = el('div', { class: 'form-grid' }, [
          el('p', { class: 'muted', text: r.employee.full_name + ' — ' + fmtDate(d) }),
          field('وقت الحضور', inI, 'اتركه فارغاً لحذف السجل'),
          field('وقت الانصراف', outI, 'إذا كان قبل الحضور يُحسب في اليوم التالي'),
          field('سبب التصحيح (إلزامي، يُحفظ في سجل العمليات)', note),
        ]);
        UI.modal({ title: 'تصحيح الحضور', body: body, actions: [
          { label: 'حفظ', class: 'btn-primary', onClick: function () {
            return api('/hr/attendance', { method: 'PATCH', body: { employee_id: r.employee.id, date: d, check_in: inI.value || null, check_out: outI.value || null, note: note.value.trim() } })
              .then(function () { UI.toast('حُفظ التصحيح.', 'success'); load(); }).catch(function (e) { toast(e); return false; });
          } },
          { label: 'إلغاء', class: 'btn-ghost' },
        ] });
      }

      function drawReport(d, m) {
        var picker = input(d.month, { type: 'month', max: m.today.slice(0, 7), 'aria-label': 'الشهر' });
        picker.addEventListener('change', function () { if (picker.value) { month = picker.value; load(); } });
        page.appendChild(el('div', { class: 'card filters' }, [picker, el('span', { class: 'subtle', text: 'محسوب حتى ' + fmtDate(d.to) })]));
        if (d.salary_visible) {
          page.appendChild(el('div', { class: 'alert alert-info att-alert' }, [icon('info', 18), el('span', { text: 'الخصم تقديري: أجر اليوم = إجمالي الراتب ÷ 30، ودقيقة التأخير = أجر اليوم ÷ دقائق وردية ذلك اليوم. يُعتمد الخصم الفعلي عند إعداد مسير الرواتب.'
            + (!d.deduct_late ? ' (خصم التأخير موقوف)' : '') + (!d.deduct_absence ? ' (خصم الغياب موقوف)' : '') })]));
        }
        var card = el('div', { class: 'card' });
        page.appendChild(card);
        if (!d.rows.length) { card.appendChild(K.emptyState('لا توجد بيانات لهذا الشهر', 'لم يُجدول دوام لأي موظف بعد.', 'calendar')); return; }
        var heads = ['الموظف', 'أيام الدوام', 'حضور', 'تأخير', 'دقائق التأخير', 'خروج مبكر', 'غياب', 'إجازات', 'بلا انصراف', 'ساعات العمل'];
        if (d.salary_visible) heads.push('الخصم التقديري');
        var tb = el('tbody', null, d.rows.map(function (r) {
          var s = r.summary;
          var open = function () { employeeMonth(r.employee, d.month, m); };
          var cells = [
            el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(r.employee.full_name) }), el('div', null, [el('span', { text: r.employee.full_name }), el('small', { text: r.employee.employee_number })])])),
            el('td', { class: 'num', text: fmt(s.scheduled) }),
            el('td', { class: 'num', text: fmt(s.present) }),
            el('td', { class: 'num', text: s.late_days ? fmt(s.late_days) : '—' }),
            el('td', { class: 'num' + (s.late_minutes ? ' att-warn' : ''), text: s.late_minutes ? fmt(s.late_minutes) : '—' }),
            el('td', { class: 'num', text: s.early_minutes ? fmt(s.early_minutes) + ' د' : '—' }),
            el('td', { class: 'num' + (s.absent ? ' att-bad' : ''), text: s.absent ? fmt(s.absent) : '—' }),
            el('td', { class: 'num', text: s.leave ? fmt(s.leave) + (s.unpaid_leave ? ' (' + s.unpaid_leave + ' بلا راتب)' : '') : '—' }),
            el('td', { class: 'num', text: s.missing_out ? fmt(s.missing_out) : '—' }),
            el('td', { class: 'num', text: hm(s.worked_minutes) }),
          ];
          if (d.salary_visible) cells.push(el('td', { class: 'num' }, s.deduction ? [el('strong', { text: nf.format(s.deduction.total) }), s.deduction.total ? el('small', { class: 'subtle', text: ' (تأخير ' + nf.format(s.deduction.late) + ' · غياب ' + nf.format(s.deduction.absence) + ')' }) : null] : el('span', { class: 'subtle', text: r.has_salary ? '—' : 'لا عقد ساري' })));
          return el('tr', { class: 'row-link', tabindex: '0', onclick: open, onkeydown: function (ev) { if (ev.key === 'Enter') open(); } }, cells);
        }));
        card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { text: h }); }))), tb])));
      }

      function exportCsv(d) {
        var rows = [['الرقم الوظيفي', 'الموظف', 'أيام الدوام', 'حضور', 'أيام التأخير', 'دقائق التأخير', 'دقائق الخروج المبكر', 'غياب', 'إجازات', 'بلا انصراف', 'ساعات العمل'].concat(d.salary_visible ? ['خصم التأخير', 'خصم الغياب', 'إجمالي الخصم التقديري'] : [])];
        d.rows.forEach(function (r) {
          var s = r.summary;
          rows.push([r.employee.employee_number, r.employee.full_name, s.scheduled, s.present, s.late_days, s.late_minutes, s.early_minutes, s.absent, s.leave, s.missing_out, (s.worked_minutes / 60).toFixed(1)]
            .concat(d.salary_visible ? (s.deduction ? [s.deduction.late, s.deduction.absence, s.deduction.total] : ['', '', '']) : []));
        });
        K.download('attendance-' + d.month + '.csv', rows.map(function (r) { return r.map(K.csvCell).join(','); }).join('\r\n'));
      }

      function employeeMonth(emp, mon, m) {
        var tz = m.settings.timezone;
        var backdrop = el('div', { class: 'drawer-backdrop' });
        var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'حضور الموظف' }, K.loading());
        function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
        function onKey(e) { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close(); }
        backdrop.addEventListener('click', close);
        document.addEventListener('keydown', onKey);
        document.body.appendChild(backdrop); document.body.appendChild(drawer);
        api('/hr/attendance/report?month=' + mon + '&employee=' + emp.id).then(function (d) {
          clear(drawer);
          drawer.appendChild(el('div', { class: 'drawer-head' }, [el('div', null, [el('h3', { text: emp.full_name }), el('p', { class: 'subtle', text: 'حضور شهر ' + mon })]),
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18))]));
          var body = el('div', { class: 'drawer-body' });
          drawer.appendChild(body);
          var r = d.rows[0];
          if (!r) { body.appendChild(K.emptyState('لا بيانات', null, 'calendar')); return; }
          var s = r.summary;
          body.appendChild(el('div', { class: 'att-sum' }, [
            [s.present + ' / ' + s.scheduled, 'حضور'], [s.late_minutes + ' د', 'تأخير'], [String(s.absent), 'غياب'], [hm(s.worked_minutes), 'ساعات العمل'],
          ].concat(d.salary_visible && s.deduction ? [[nf.format(s.deduction.total), 'خصم تقديري']] : []).map(function (x) { return el('div', null, [el('strong', { class: 'num', text: x[0] }), el('span', { text: x[1] })]); })));
          var days = r.days.filter(function (x) { return x.status !== 'unscheduled'; }).reverse();
          body.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table table-compact' }, [
            el('thead', null, el('tr', null, ['اليوم', 'الوردية', 'حضور', 'انصراف', 'تأخير', 'الحالة'].map(function (h) { return el('th', { text: h }); }))),
            el('tbody', null, days.map(function (x) {
              return el('tr', null, [
                el('td', { class: 'num', text: fmtDate(x.date) }),
                el('td', { class: 'num', dir: 'ltr', text: x.shift && x.shift.kind === 'shift' ? x.shift.start_time + '–' + x.shift.end_time : '—' }),
                el('td', { class: 'num', text: timeOf(x.check_in, tz) }),
                el('td', { class: 'num', text: timeOf(x.check_out, tz) }),
                el('td', { class: 'num', text: x.late_minutes ? x.late_minutes + ' د' + (x.excused_minutes ? ' (+' + x.excused_minutes + ' مستأذن)' : '') : x.excused_minutes ? 'مستأذن ' + x.excused_minutes + ' د' : '—' }),
                el('td', null, [K.badge(ST, x.status), x.holiday ? el('small', { class: 'subtle', text: ' ' + x.holiday }) : null]),
              ]);
            })),
          ])));
        }).catch(function (e) { clear(drawer); drawer.appendChild(K.errorBox(e)); });
      }
      load();
    };

    // ═════════════ الورديات والإجازات الرسمية وشاشة الفرع ═════════════
    PAGES['hr-shifts'] = function (page) {
      function load() {
        clear(page); page.appendChild(K.loading());
        Promise.all([meta(true), api('/hr/holidays')]).then(function (x) { draw(x[0], x[1].items); }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(m, holidays) {
        clear(page);
        var manage = m.can_manage;
        page.appendChild(K.pageHead('الورديات والإعدادات', 'أوقات الورديات، الإجازات الرسمية، قواعد التأخير والخصم، وشاشة الحضور في الفرع.'));
        var grid = el('div', { class: 'grid grid-2' });
        page.appendChild(grid);

        // الورديات
        var list = el('div', { class: 'att-shifts' }, m.shifts.map(function (s) {
          return el('div', { class: 'att-shift' + (s.is_active ? '' : ' inactive') }, [
            el('span', { class: 'att-dot att-c-' + s.color }),
            el('div', { class: 'grow' }, [el('strong', { text: s.name }), el('small', { class: 'subtle' }, [el('span', { class: 'num', dir: 'ltr', text: s.start_time + ' – ' + s.end_time }), ' · ' + hm(s.minutes) + (s.overnight ? ' · تمتد لليوم التالي' : '') + (s.id === m.settings.friday_shift_id ? ' · وردية الجمعة' : '') + (s.is_active ? '' : ' · موقوفة')])]),
            manage ? el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { shiftDialog(s); } }, [icon('edit', 14), 'تعديل']) : null,
          ]);
        }));
        grid.appendChild(K.panel('الورديات', 'الوقت المحلي (' + m.settings.timezone + ')', list, { action: manage ? el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { shiftDialog(null); } }, [icon('plus', 16), 'وردية']) : null }));

        // القواعد
        var active = m.shifts.filter(function (s) { return s.is_active; });
        var grace = input(m.settings.grace_minutes, { type: 'number', min: 0, max: 120, disabled: !manage });
        var fri = select([['', 'راحة كاملة']].concat(active.map(function (s) { return [String(s.id), s.name + ' ' + s.start_time + '–' + s.end_time]; })), m.settings.friday_shift_id || '', { disabled: !manage });
        var dl = el('input', { type: 'checkbox', checked: m.settings.deduct_late, disabled: !manage });
        var da = el('input', { type: 'checkbox', checked: m.settings.deduct_absence, disabled: !manage });
        var qr = input(m.settings.qr_seconds, { type: 'number', min: 15, max: 300, disabled: !manage });
        var rules = el('div', { class: 'form-grid' }, [
          field('مهلة السماح بالتأخير (دقائق)', grace, 'بعدها يُحتسب التأخير كاملاً من بداية الوردية'),
          field('الوردية الافتراضية ليوم الجمعة', fri, 'تُستخدم عند «تعبئة الأسبوع»'),
          el('label', { class: 'checkbox full' }, [dl, el('span', { text: 'خصم التأخير والخروج المبكر من الراتب' })]),
          el('label', { class: 'checkbox full' }, [da, el('span', { text: 'خصم الغياب والإجازة بلا راتب' })]),
          field('مدة صلاحية رمز QR (ثانية)', qr, 'يتغير الرمز على الشاشة بعدها'),
        ]);
        if (manage) rules.appendChild(el('div', null, el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
          api('/hr/attendance/settings', { method: 'PATCH', body: { grace_minutes: Number(grace.value), friday_shift_id: fri.value ? Number(fri.value) : null, deduct_late: dl.checked, deduct_absence: da.checked, qr_seconds: Number(qr.value) } })
            .then(function () { UI.toast('حُفظت الإعدادات.', 'success'); load(); }).catch(toast);
        } }, 'حفظ')));
        grid.appendChild(K.panel('قواعد الحضور والخصم', null, rules));

        // الإجازات الرسمية
        var hl = el('div', { class: 'att-hols' });
        if (!holidays.length) hl.appendChild(K.emptyState('لا توجد إجازات رسمية', 'أضف عيد الفطر وعيد الأضحى كل عام بعد إعلان تواريخهما.', 'calendar'));
        holidays.forEach(function (h) {
          var days = Math.round((Date.parse(h.end_date) - Date.parse(h.start_date)) / 86400000) + 1;
          hl.appendChild(el('div', { class: 'att-shift' }, [
            el('span', { class: 'icon-badge' }, icon('calendar', 16)),
            el('div', { class: 'grow' }, [el('strong', { text: h.name }), el('small', { class: 'subtle num', text: (days > 1 ? fmtDate(h.start_date) + ' — ' + fmtDate(h.end_date) + ' · ' + days + ' أيام' : fmtDate(h.start_date)) })]),
            manage ? el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'حذف ' + h.name, onclick: function () {
              UI.confirm('حذف الإجازة', 'حذف «' + h.name + '»؟ ستُحتسب أيامها دواماً عادياً.', 'حذف', true).then(function (ok) { if (ok) api('/hr/holidays/' + h.id, { method: 'DELETE' }).then(load).catch(toast); });
            } }, icon('trash', 15)) : null,
          ]));
        });
        grid.appendChild(K.panel('الإجازات الرسمية', 'لا يُحتسب فيها غياب', hl, { action: manage ? el('button', { class: 'btn btn-secondary btn-sm', onclick: holidayDialog }, [icon('plus', 16), 'إجازة']) : null }));

        // شاشة الفرع
        var kiosk = el('div', { class: 'att-kiosk' });
        kiosk.appendChild(el('p', { class: 'muted', text: 'افتح رابط الشاشة على جهاز لوحي أو شاشة ثابتة عند مدخل الفرع. يظهر رمز QR يتغير كل ' + m.settings.qr_seconds + ' ثانية مع رمز من 6 أرقام بديلاً. يمسحه الموظف من بوابته فيُسجَّل حضوره أو انصرافه.' }));
        kiosk.appendChild(el('div', { class: 'att-kiosk-status' }, [el('span', { class: 'badge badge-dot ' + (m.kiosk_enabled ? 'badge-success' : 'badge'), text: m.kiosk_enabled ? 'مفعّلة' : 'غير مفعّلة' })]));
        if (manage) {
          kiosk.appendChild(el('div', { class: 'page-actions' }, [
            el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
              (m.kiosk_enabled ? UI.confirm('رابط جديد للشاشة', 'سيتوقف الرابط الحالي فوراً على أي شاشة مفتوحة.', 'إنشاء رابط جديد', true) : Promise.resolve(true)).then(function (ok) {
                if (!ok) return;
                api('/hr/attendance/kiosk', { method: 'POST', body: {} }).then(function (r) { showKiosk(location.origin + r.path); load(); }).catch(toast);
              });
            } }, [icon('qr', 16), m.kiosk_enabled ? 'إنشاء رابط جديد' : 'تفعيل الشاشة']),
            m.kiosk_enabled ? el('button', { class: 'btn btn-ghost btn-sm', onclick: function () {
              UI.confirm('إيقاف الشاشة', 'لن يستطيع الموظفون تسجيل الحضور حتى تُفعَّل من جديد.', 'إيقاف', true).then(function (ok) { if (ok) api('/hr/attendance/kiosk', { method: 'DELETE' }).then(load).catch(toast); });
            } }, 'إيقاف') : null,
          ]));
          kiosk.appendChild(el('p', { class: 'subtle', text: 'يظهر الرابط مرة واحدة عند إنشائه فقط؛ احفظه على جهاز الشاشة.' }));
        }
        grid.appendChild(K.panel('شاشة الحضور في الفرع', null, kiosk));
      }

      function showKiosk(url) {
        var box = el('div', { class: 'form-grid' }, [
          el('div', { class: 'alert alert-warning' }, [icon('lock', 18), el('span', { text: 'هذا الرابط سري: من يملكه يستطيع عرض رمز الحضور. افتحه على جهاز الفرع فقط ولا ترسله للموظفين.' })]),
          el('input', { class: 'input num', dir: 'ltr', readonly: true, value: url }),
        ]);
        UI.modal({ title: 'رابط شاشة الحضور', body: box, actions: [
          { label: 'فتح الشاشة', class: 'btn-primary', onClick: function () { window.open(url, '_blank', 'noopener'); } },
          { label: 'نسخ', class: 'btn-secondary', onClick: function () { (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { UI.toast('تم النسخ.', 'success'); }).catch(function () { window.prompt('انسخ:', url); }); return false; } },
          { label: 'إغلاق', class: 'btn-ghost' },
        ] });
      }

      function shiftDialog(s) {
        var name = input(s ? s.name : '', { maxlength: 60 });
        var st = input(s ? s.start_time : '08:00', { type: 'time' });
        var en = input(s ? s.end_time : '16:00', { type: 'time' });
        var color = select(Object.keys(COLOR_LABEL).map(function (k) { return [k, COLOR_LABEL[k]]; }), s ? s.color : 'turq');
        var future = el('input', { type: 'checkbox', checked: true });
        var body = el('div', { class: 'form-grid' }, [field('اسم الوردية', name), field('البداية', st), field('النهاية', en, 'إذا كانت قبل البداية فالوردية تمتد لليوم التالي'), field('اللون في الجدول', color)]);
        if (s) body.appendChild(el('label', { class: 'checkbox full' }, [future, el('span', { text: 'تطبيق الوقت الجديد على الأيام القادمة المجدولة بهذه الوردية' })]));
        var actions = [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
          var b = { name: name.value.trim(), start_time: st.value, end_time: en.value, color: color.value };
          var p = s ? api('/hr/shifts/' + s.id, { method: 'PATCH', body: Object.assign(b, { apply_future: future.checked, is_active: true }) }) : api('/hr/shifts', { method: 'POST', body: b });
          return p.then(function () { UI.toast('حُفظت الوردية.', 'success'); META = null; load(); }).catch(function (e) { toast(e); return false; });
        } }];
        if (s && s.is_active) actions.push({ label: 'إيقاف', class: 'btn-danger', onClick: function () {
          return api('/hr/shifts/' + s.id, { method: 'DELETE' }).then(function (r) { UI.toast(r.deactivated ? 'أوقفت الوردية (مستخدمة في جداول سابقة).' : 'حُذفت الوردية.', 'success'); META = null; load(); }).catch(function (e) { toast(e); return false; });
        } });
        actions.push({ label: 'إلغاء', class: 'btn-ghost' });
        UI.modal({ title: s ? 'تعديل الوردية' : 'وردية جديدة', body: body, actions: actions });
      }

      function holidayDialog() {
        var name = select([['عيد الفطر', 'عيد الفطر'], ['عيد الأضحى', 'عيد الأضحى'], ['__other', 'أخرى…']], 'عيد الفطر');
        var other = input('', { maxlength: 80, placeholder: 'اسم الإجازة', hidden: true });
        name.addEventListener('change', function () { other.hidden = name.value !== '__other'; if (!other.hidden) other.focus(); });
        var s = input('', { type: 'date' }); var e = input('', { type: 'date' });
        var notify = el('input', { type: 'checkbox', checked: true });
        var body = el('div', { class: 'form-grid' }, [field('الإجازة', el('div', { class: 'att-stack' }, [name, other])), field('من', s), field('إلى', e, 'اتركه فارغاً ليوم واحد'),
          el('label', { class: 'checkbox full' }, [notify, el('span', { text: 'إشعار جميع الموظفين' })])]);
        UI.modal({ title: 'إجازة رسمية', body: body, actions: [
          { label: 'إضافة', class: 'btn-primary', onClick: function () {
            return api('/hr/holidays', { method: 'POST', body: { name: name.value === '__other' ? other.value.trim() : name.value, start_date: s.value, end_date: e.value || s.value, notify: notify.checked } })
              .then(function (r) { UI.toast('أُضيفت الإجازة' + (r.notified ? ' وأُشعر ' + r.notified + ' موظف.' : '.'), 'success'); load(); }).catch(function (err) { toast(err); return false; });
          } },
          { label: 'إلغاء', class: 'btn-ghost' },
        ] });
      }
      load();
    };
  };
})();
