/* إدارة المناديب (المرحلة الأولى — قراءة فقط من نظام المناديب):
   لوحة اليوم، المناديب وكشوف حساباتهم وربطهم بملفاتهم الوظيفية، سجل العمليات، البنوك والسقوف، المديونون، الإيداعات الفاشلة وطلبات التحويل. */
(function () {
  'use strict';
  window.AdminAgents = function (K) {
    var el = K.el, icon = K.icon, clear = K.clear, api = K.api, can = K.can, PAGES = K.PAGES;
    var nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    var CUR = 'ر.س';
    var metaCache = null;
    function meta() {
      if (metaCache) return Promise.resolve(metaCache);
      return api('/agents/meta').then(function (m) { metaCache = m; CUR = m.currency || CUR; return m; });
    }
    function money(v) { return v == null ? '—' : nf.format(v); }
    function amt(v, cls) { return el('span', { class: 'num ag-amt' + (cls ? ' ' + cls : ''), dir: 'ltr', text: money(v) }); }
    function signed(v) { return amt(v, v < 0 ? 'is-neg' : v > 0 ? 'is-pos' : ''); }
    function input(v, attrs) { return el('input', Object.assign({ class: 'input', value: v == null ? '' : String(v) }, attrs || {})); }
    function select(opts, v, attrs) {
      var s = el('select', Object.assign({ class: 'select' }, attrs || {}), opts.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      if (v != null) s.value = String(v);
      return s;
    }
    function entries(obj) { return Object.keys(obj).map(function (k) { return [k, obj[k]]; }); }
    function stBadge(cls, text) { return el('span', { class: 'badge badge-dot ' + (cls || ''), text: text }); }
    function dt(v) { return v ? String(v).slice(0, 10) : '—'; }
    function dtm(v) { return v ? String(v).replace('T', ' ').slice(0, 16) : '—'; }
    function table(heads, rows, opts) {
      opts = opts || {};
      var body = (rows && rows.nodeType === 1 && rows.tagName === 'TBODY') ? rows : el('tbody', null, rows);
      Array.prototype.forEach.call(body.children, function (tr) {
        var tds = tr.children;
        for (var i = 0; i < tds.length && i < heads.length; i++) {
          if (!tds[i].getAttribute('data-label')) tds[i].setAttribute('data-label', heads[i]);
          if (opts.main === i) tds[i].classList.add('cell-main');
        }
      });
      return el('div', { class: 'table-wrap' }, el('table', { class: 'table table-stack' }, [el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { text: h }); }))), body]));
    }
    function readOnlyNote() {
      return el('p', { class: 'ag-note' }, [icon('lock', 14), el('span', { text: 'عرض فقط — البيانات تُقرأ مباشرة من نظام المناديب، وأي إدخال أو تعديل يتم حالياً من تطبيق المناديب.' })]);
    }
    function loadInto(page, url, draw) {
      function load() {
        clear(page); page.appendChild(K.loading());
        (typeof url === 'function' ? url() : api(url)).then(function (r) { clear(page); draw(r, load); })
          .catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      load();
    }
    // ═════════════ المرحلة الثالثة: تنفيذ العمليات ═════════════
    var opsCache = null;
    function opsStatus(force) {
      if (opsCache && !force) return Promise.resolve(opsCache);
      return api('/agents/ops/status').then(function (s) {
        s.can = can('operate_agents') && s.mode !== 'off' && !!(s.operator && s.operator.valid);
        opsCache = s; return s;
      });
    }
    function opsNote(st) {
      if (st.can) return el('p', { class: 'ag-note ag-note-op' }, [icon('check', 14), el('span', { text: 'التنفيذ مفعّل بهوية «' + (st.operator.name || '—') + '» في نظام المناديب' + (st.mode === 'demo' ? ' (وضع تجريبي)' : '') + '. تصل الإشعارات للمندوب كما لو نُفّذت من التطبيق.' })]);
      if (!can('operate_agents')) return readOnlyNote();
      var why = st.mode === 'off' ? 'تنفيذ العمليات غير مفعّل بعد على قاعدة البيانات.'
        : !st.operator ? 'حسابك غير مربوط بحساب إدارة في نظام المناديب — اطلب من المالك ربطه من «مشغّلو العمليات».'
          : 'حساب الإدارة المربوط بك غير نشط في نظام المناديب.';
      return el('p', { class: 'ag-note' }, [icon('lock', 14), el('span', { text: 'عرض فقط — ' + why })]);
    }
    function field(label, inp, hint) { return el('div', { class: 'field full' }, [el('label', { class: 'label', text: label }), inp, hint ? el('span', { class: 'hint', text: hint }) : null]); }
    /** حوار تأكيد عملية: body عناصر إضافية، send() يعيد وعداً بالطلب */
    function opDialog(title, lines, fields, label, danger, send, done) {
      var errBox = el('p', { class: 'full text-danger ag-op-err', role: 'alert' });
      var body = el('div', { class: 'form-grid' }, lines.map(function (l) { return el('p', { class: 'full ag-op-line' }, l); }).concat(fields || []).concat([errBox]));
      UI.modal({
        title: title, body: body,
        actions: [{ label: 'إلغاء', value: null }, { label: label, class: danger ? 'btn-danger' : 'btn-primary', onClick: function () {
          errBox.textContent = '';
          return send().then(function (r) { UI.toast(title + ' — تم التنفيذ' + (r && r.result && r.result.voucher ? ' (سند ' + r.result.voucher + ')' : '') + '.', 'success'); done(); return true; })
            .catch(function (e) { errBox.textContent = e.message; return false; });
        } }],
      });
    }
    function post(url, body) { return api(url, { method: 'POST', body: body || {} }); }
    function txLine(t) { return [txBadge(t), ' ', amt(t.amount), ' ' + CUR + ' · ' + (t.agent_name || '—') + ' · ' + t.date + (t.details ? ' · ' + t.details : '')]; }
    function txActions(t, done) {
      var b = [];
      var u = '/agents/transactions/' + encodeURIComponent(t.id);
      if (t.approval_status === 'pending') {
        b.push(el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
          opDialog('اعتماد العملية', [txLine(t), 'سيُرحَّل المبلغ إلى رصيد المندوب ويُشعَر بالاعتماد.'], null, 'اعتماد', false, function () { return post(u + '/approve'); }, done);
        } }, [icon('check', 14), 'اعتماد']));
        b.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () {
          var reason = el('textarea', { class: 'textarea', rows: 3, maxlength: 300, required: true });
          opDialog('رفض العملية', [txLine(t)], [field('سبب الرفض (يصل للمندوب)', reason)], 'رفض', true, function () {
            if (!reason.value.trim()) return Promise.reject(new Error('سبب الرفض مطلوب'));
            return post(u + '/reject', { reason: reason.value.trim() });
          }, done);
        } }, [icon('x', 14), 'رفض']));
      } else if (!t.is_reversed && !t.reverses_id && t.approval_status !== 'rejected') {
        b.push(el('button', { class: 'btn btn-ghost btn-sm', title: 'عكس العملية بقيد معاكس', onclick: function () {
          opDialog('عكس العملية', [txLine(t), 'سيُنشأ قيد معاكس بتاريخ اليوم يلغي أثر العملية على الأرصدة. لا يمكن التراجع عن العكس.'], null, 'عكس العملية', true,
            function () { return post(u + '/reverse', { confirm: true }); }, done);
        } }, [icon('refresh', 14), 'عكس']));
      }
      return el('div', { class: 'ag-actions' }, b);
    }
    var TX_CLS = { collection: 'badge-success', deposit: 'badge-info', bank_withdrawal: 'badge-navy', expense: 'badge-warning', delivery: '', external_handover: 'badge-warning', journal_entry: '', failed_deposit_refund: 'badge-danger' };
    function txBadge(t) { return stBadge(TX_CLS[t.type] || '', t.type_label || t.type || 'قيد'); }
    function txStatus(t) {
      if (t.is_reversed) return stBadge('badge-danger', 'معكوسة');
      if (t.reverses_id) return stBadge('', 'قيد عكس');
      if (t.approval_status === 'pending') return stBadge('badge-warning', 'بانتظار الاعتماد');
      if (t.approval_status === 'rejected') return stBadge('badge-danger', 'مرفوضة');
      return stBadge('badge-success', 'معتمدة');
    }
    function txParty(t) {
      if (t.type === 'delivery') return (t.from_agent_name || '—') + ' ← ' + (t.to_agent_name || '—');
      if (t.type === 'expense') return t.expense_type || t.details || '';
      return [t.bank_name || t.company_name, t.customer_name].filter(Boolean).join(' · ');
    }

    var SEV = { danger: 'alert-danger', warning: 'alert-warning', info: 'alert-info' };
    function alertGo(a) {
      if (a.kind === 'ceiling') return function () { K.go('agents-banks'); };
      if (a.kind === 'failed_old') return function () { K.go('agents-issues'); };
      if (a.kind === 'transfer_pending') return function () { K.go('agents-issues', { tab: 'transfers' }); };
      if (a.kind === 'approvals') return function () { K.go('agents-tx', { status: 'pending' }); };
      if (a.agent_id) return function () { K.go('agents-list', { id: a.agent_id }); };
      return null;
    }
    function alertRow(a) {
      var go = alertGo(a);
      return el('div', { class: 'alert ' + (SEV[a.severity] || 'alert-info') + (go ? ' is-clickable' : ''), style: 'margin-top:8px', role: go ? 'button' : null, tabindex: go ? '0' : null,
        onclick: go, onkeydown: go ? function (ev) { if (ev.key === 'Enter') go(); } : null }, [icon(a.severity === 'info' ? 'info' : 'alert', 18), el('span', { text: a.text })]);
    }
    function empChip(u) {
      if (!u.employee) return stBadge('badge-warning', 'غير مربوط');
      return el('span', { class: 'ag-emp' }, [icon('user', 14), el('span', { text: u.employee.full_name }), el('span', { class: 'subtle num', text: '#' + u.employee.employee_number })]);
    }

    // ═════════════ لوحة المناديب ═════════════
    PAGES['agents-home'] = function (page, params) {
      var date = params.date || '';
      loadInto(page, function () { return Promise.all([api('/agents/overview' + (date ? '?date=' + date : '')), meta()]).then(function (r) { return r[0]; }); }, function (o, load) {
        var dIn = input(o.date, { type: 'date', 'aria-label': 'تاريخ اليوم المعروض' });
        dIn.onchange = function () { if (dIn.value) { date = dIn.value; load(); } };
        page.appendChild(K.pageHead('إدارة المناديب', 'نشاط المناديب اليومي وأرصدة العهد النقدية لديهم، مقروءة من نظام المناديب. المبالغ بـ' + CUR + '.', [dIn]));
        page.appendChild(readOnlyNote());
        var k = o.kpis, day = o.day || {};
        function d(t) { return day[t] || { count: 0, amount: 0 }; }
        var kp = [
          K.kpi('نقد بعهدة المناديب', 'wallet', money(k.cash_with_agents), CUR, k.agents_active + ' مندوب نشط من ' + k.agents_total + (k.negative_agents ? ' · ' + k.negative_agents + ' برصيد سالب' : ''), null, null, { tone: 'navy', onClick: function () { K.go('agents-list'); } }),
          K.kpi('تحصيل اليوم', 'download', money(d('collection').amount), CUR, d('collection').count + ' عملية', null, null, { tone: 'success', onClick: function () { K.go('agents-tx', { type: 'collection', from: o.date, to: o.date }); } }),
          K.kpi('إيداع اليوم', 'upload', money(d('deposit').amount), CUR, d('deposit').count + ' عملية', null, null, { tone: 'turq', onClick: function () { K.go('agents-tx', { type: 'deposit', from: o.date, to: o.date }); } }),
          K.kpi('مصروفات اليوم', 'file', money(d('expense').amount), CUR, d('expense').count + ' عملية', null, null, { onClick: function () { K.go('agents-tx', { type: 'expense', from: o.date, to: o.date }); } }),
        ];
        if (k.failed_open.count) kp.push(K.kpi('إيداعات فاشلة مفتوحة', 'alert', String(k.failed_open.count), null, money(k.failed_open.amount) + ' ' + CUR, null, null, { tone: 'danger', onClick: function () { K.go('agents-issues'); } }));
        if (k.transfers_pending.count) kp.push(K.kpi('طلبات تحويل معلّقة', 'refresh', String(k.transfers_pending.count), null, money(k.transfers_pending.amount) + ' ' + CUR, null, null, { tone: 'warning', onClick: function () { K.go('agents-issues', { tab: 'transfers' }); } }));
        if (k.approvals_pending.count) kp.push(K.kpi('بانتظار الاعتماد', 'clock', String(k.approvals_pending.count), null, money(k.approvals_pending.amount) + ' ' + CUR, null, null, { tone: 'warning', onClick: function () { K.go('agents-tx', { status: 'pending' }); } }));
        if (k.unlinked && can('manage_agents')) kp.push(K.kpi('مناديب غير مربوطين بملف وظيفي', 'link', String(k.unlinked), null, 'اربطهم من «المناديب والربط»', null, null, { tone: 'warning', onClick: function () { K.go('agents-list'); } }));
        page.appendChild(el('div', { class: 'kpis' }, kp));
        var alertBox = el('div');
        page.appendChild(alertBox);
        api('/agents/alerts?date=' + o.date).then(function (a) {
          var top = a.items.filter(function (x) { return x.severity !== 'info'; }).slice(0, 5);
          if (!top.length) return;
          alertBox.appendChild(K.panel('تنبيهات تحتاج متابعة (' + (a.counts.danger + a.counts.warning) + ')', null, el('div', null, top.map(alertRow)),
            { action: el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { K.go('agents-alerts', { date: o.date }); } }, [icon('bell', 15), 'كل التنبيهات']) }));
          alertBox.lastChild.classList.add('ag-grid');
        }).catch(function () {});

        var grid = el('div', { class: 'grid grid-2 ag-grid' });
        // التحصيل اليومي (سلسلة واحدة) — التلميح يعرض الإيداع والمصروف لنفس اليوم
        var cv = el('canvas', { 'aria-label': 'التحصيل اليومي لآخر 14 يوماً', role: 'img' });
        var tr = o.trend;
        var total14 = tr.series.collection.reduce(function (s, v) { return s + v; }, 0);
        grid.appendChild(K.panel('التحصيل اليومي — آخر 14 يوماً', 'المجموع ' + money(total14) + ' ' + CUR + '. مرّر على العمود لرؤية الإيداع والمصروف.', el('div', { class: 'chart-box' }, cv)));
        // أرصدة الحسابات الخاصة
        grid.appendChild(K.panel('أرصدة عامة في الدفتر', 'من دفتر الأستاذ لنظام المناديب', table(['الحساب', 'الرصيد'], [
          el('tr', null, [el('td', { text: 'تسوية المديونين' }), el('td', null, signed(k.debtor_settlement))]),
          el('tr', null, [el('td', { text: 'الصندوق العام' }), el('td', null, signed(k.general_fund))]),
          el('tr', null, [el('td', { text: 'إجمالي المصروفات (تراكمي)' }), el('td', null, signed(k.expenses_total))]),
        ])));
        page.appendChild(grid);
        if (window.Charts && window.Chart) {
          setTimeout(function () {
            Charts.bar(cv, {
              labels: tr.days.map(function (x) { return x.slice(5).replace('-', '/'); }), values: tr.series.collection, highlight: tr.days.length - 1,
              tipLabels: false, tickFormat: function (v) { return v >= 1000 ? nf.format(v / 1000) + 'k' : v; },
              tooltip: function (ctx) {
                var i = ctx.dataIndex;
                return ['تحصيل: ' + money(tr.series.collection[i]), 'إيداع: ' + money(tr.series.deposit[i]), 'مصروف: ' + money(tr.series.expense[i])];
              },
              onClick: function (i) { K.go('agents-tx', { from: tr.days[i], to: tr.days[i] }); },
            });
          }, 0);
        }

        var agents = o.users.filter(function (u) { return u.role === 'agent'; });
        var rows = agents.map(function (u) {
          var t = u.today || {};
          function c(x) { return t[x] ? amt(t[x].amount) : el('span', { class: 'subtle', text: '—' }); }
          return el('tr', { class: 'row-link' + (u.is_active ? '' : ' is-muted'), onclick: function () { K.go('agents-list', { id: u.id }); } }, [
            el('td', null, [el('strong', { text: u.display_name || u.username }), u.is_active ? null : el('span', { class: 'badge', text: 'موقوف' })]),
            el('td', null, empChip(u)), el('td', null, signed(u.balance)), el('td', null, c('collection')), el('td', null, c('deposit')), el('td', null, c('expense')),
          ]);
        });
        page.appendChild(K.panel('المناديب اليوم', 'الرصيد = النقد الذي بعهدة المندوب حسب دفتر الأستاذ. انقر على المندوب لعرض كشف حسابه.',
          agents.length ? table(['المندوب', 'الملف الوظيفي', 'الرصيد', 'تحصيل', 'إيداع', 'مصروف'], rows, { main: 0 }) : K.emptyState('لا يوجد مناديب', 'لم يُعثر على حسابات مناديب في نظام المناديب.', 'users')));
      });
    };

    // ═════════════ المناديب والربط + كشف الحساب ═════════════
    PAGES['agents-list'] = function (page, params) {
      if (params.id) return agentDetail(page, params);
      loadInto(page, '/agents/users', function (r, load) {
        page.appendChild(K.pageHead('المناديب والربط بالملفات الوظيفية', 'كل حسابات نظام المناديب مع أرصدتها. اربط كل مندوب بملفه في الموارد البشرية ليظهر نشاطه وعهدته في ملفه الوظيفي.'));
        var q = input('', { type: 'search', placeholder: 'بحث بالاسم أو اسم المستخدم أو الموظف' });
        var rs = select([['', 'كل الأدوار']].concat(entries({ agent: 'مندوب', admin_assistant: 'مساعد إداري', admin: 'مدير النظام' })), 'agent');
        var ls = select([['', 'الكل'], ['linked', 'مربوط'], ['unlinked', 'غير مربوط']], '');
        var tbody = el('tbody'), countEl = el('span', { class: 'subtle' });
        page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), q]), rs, ls, countEl]));
        page.appendChild(el('div', { class: 'card' }, table(['المستخدم', 'الدور', 'الحالة', 'آخر دخول', 'الرصيد', 'الملف الوظيفي', ''], tbody)));
        function rows() {
          clear(tbody);
          var f = q.value.trim().toLowerCase();
          var list = r.items.filter(function (u) {
            if (rs.value && u.role !== rs.value) return false;
            if (ls.value === 'linked' && !u.employee) return false;
            if (ls.value === 'unlinked' && u.employee) return false;
            return !f || [u.display_name, u.username, u.employee && u.employee.full_name, u.employee && u.employee.employee_number].join(' ').toLowerCase().indexOf(f) !== -1;
          });
          countEl.textContent = list.length + ' من ' + r.items.length;
          list.forEach(function (u) {
            var linkBtn = can('manage_agents') && u.role === 'agent' ? el('button', { class: 'btn btn-ghost btn-sm', onclick: function (ev) { ev.stopPropagation(); linkDialog(u, load); } }, [icon('link', 15), u.employee ? 'تغيير' : 'ربط']) : null;
            tbody.appendChild(el('tr', { class: 'row-link' + (u.is_active ? '' : ' is-muted'), onclick: function () { K.go('agents-list', { id: u.id }); } }, [
              el('td', null, [el('strong', { text: u.display_name || u.username }), el('div', { class: 'subtle', dir: 'ltr', text: u.username })]),
              el('td', { text: u.role_label }), el('td', null, u.is_active ? stBadge('badge-success', 'نشط') : stBadge('', 'موقوف')),
              el('td', { class: 'num', text: dtm(u.last_login) }), el('td', null, signed(u.balance)),
              el('td', null, u.role === 'agent' ? empChip(u) : el('span', { class: 'subtle', text: '—' })), el('td', null, linkBtn),
            ]));
          });
          if (!list.length) tbody.appendChild(el('tr', null, el('td', { colspan: '7' }, K.emptyState('لا نتائج', 'غيّر البحث أو الفلاتر.', 'search'))));
        }
        q.addEventListener('input', UI.debounce(rows, 200));
        rs.onchange = rows; ls.onchange = rows;
        rows();
      });
    };

    function linkDialog(u, done) {
      api('/agents/link-options').then(function (r) {
        var opts = [['', '— بدون ربط —']].concat(r.items.map(function (e) {
          var taken = e.agent_id && e.agent_id !== u.id;
          return [String(e.id), e.full_name + ' (#' + e.employee_number + ')' + (e.department_name ? ' — ' + e.department_name : '') + (e.is_active ? '' : ' — غير نشط') + (taken ? ' — مربوط بمندوب آخر' : '')];
        }));
        var s = select(opts, u.employee ? String(u.employee.id) : '', { 'aria-label': 'الموظف' });
        r.items.forEach(function (e, i) { if (e.agent_id && e.agent_id !== u.id) s.options[i + 1].disabled = true; });
        var body = el('div', { class: 'form-grid' }, [
          el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'الملف الوظيفي للمندوب «' + (u.display_name || u.username) + '»' }), s,
            el('span', { class: 'hint', text: 'كل موظف يُربط بحساب مندوب واحد فقط. الربط لا يغيّر شيئاً في نظام المناديب.' })]),
        ]);
        UI.modal({
          title: 'ربط المندوب بملفه الوظيفي', body: body,
          actions: [{ label: 'إلغاء', value: null }, { label: 'حفظ', class: 'btn-primary', onClick: function () {
            return api('/agents/users/' + encodeURIComponent(u.id) + '/link', { method: 'PUT', body: { employee_id: s.value ? Number(s.value) : null } })
              .then(function () { UI.toast(s.value ? 'تم الربط.' : 'تم فك الربط.', 'success'); done(); return true; })
              .catch(function (e) { UI.toast(e.message, 'error'); return false; });
          } }],
        });
      }).catch(function (e) { UI.toast(e.message, 'error'); });
    }

    function agentDetail(page, params) {
      var from = params.from || '', to = params.to || '';
      loadInto(page, function () {
        var qs = [from ? 'from=' + from : '', to ? 'to=' + to : ''].filter(Boolean).join('&');
        return api('/agents/users/' + encodeURIComponent(params.id) + (qs ? '?' + qs : ''));
      }, function (d, load) {
        var u = d.user, st = d.statement;
        var back = el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { K.go('agents-list'); } }, [icon('users', 16), 'كل المناديب']);
        var acts = [back, el('button', { class: 'btn btn-secondary btn-sm', onclick: function () {
          window.open('/agent-statement.html?id=' + encodeURIComponent(u.id) + '&from=' + st.from + '&to=' + st.to, '_blank', 'noopener');
        } }, [icon('printer', 16), 'كشف PDF / طباعة'])];
        if (can('manage_agents') && u.role === 'agent') acts.unshift(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { linkDialog(u, load); } }, [icon('link', 16), u.employee ? 'تغيير الربط' : 'ربط بملف وظيفي']));
        page.appendChild(K.pageHead(u.display_name || u.username, u.role_label + ' · ' + (u.is_active ? 'نشط' : 'موقوف') + ' · آخر دخول ' + dtm(u.last_login), acts));
        var empLine = el('div', { class: 'card ag-profile' }, [
          el('span', { class: 'icon-badge' }, icon('user', 20)),
          u.employee ? el('div', null, [el('strong', { text: u.employee.full_name }), el('div', { class: 'subtle', text: 'الرقم الوظيفي ' + u.employee.employee_number + (u.employee.is_active ? '' : ' · الموظف غير نشط') })])
            : el('div', null, [el('strong', { text: 'غير مربوط بملف وظيفي' }), el('div', { class: 'subtle', text: can('manage_agents') ? 'اربطه ليظهر رصيده ونشاطه في ملف الموظف.' : 'يحتاج ربطاً من مشرف المناديب.' })]),
          el('div', { class: 'ag-profile-bal' }, [el('span', { class: 'subtle', text: 'الرصيد الحالي (عهدة نقدية)' }), el('strong', null, [signed(u.balance), ' ', CUR])]),
        ]);
        page.appendChild(empLine);

        var fIn = input(st.from, { type: 'date', 'aria-label': 'من' }), tIn = input(st.to, { type: 'date', 'aria-label': 'إلى' });
        var apply = el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { from = fIn.value; to = tIn.value; load(); } }, [icon('filter', 15), 'عرض']);
        page.appendChild(el('div', { class: 'card filters' }, [el('span', { class: 'label', text: 'الفترة' }), fIn, el('span', { text: '—' }), tIn, apply,
          el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { K.go('agents-tx', { agent: u.id, from: st.from, to: st.to }); } }, [icon('list', 15), 'في سجل العمليات'])]));

        var t = d.totals || {};
        page.appendChild(el('div', { class: 'kpis' }, [
          K.kpi('رصيد أول الفترة', 'wallet', money(st.opening), CUR),
          K.kpi('مدين (وارد للمندوب)', 'download', money(st.debit), CUR, 'تحصيل، سحب بنكي، استلام من مندوب'),
          K.kpi('دائن (صادر من المندوب)', 'upload', money(st.credit), CUR, 'إيداع، مصروف، تسليم'),
          K.kpi('رصيد آخر الفترة', 'wallet', money(st.closing), CUR, null, null, null, { tone: st.closing < 0 ? 'danger' : 'navy' }),
        ]));
        var tt = entries(t).sort(function (a, b) { return b[1].amount - a[1].amount; });
        if (tt.length) {
          page.appendChild(K.panel('ملخص العمليات في الفترة', 'العمليات المعتمدة غير المعكوسة', table(['النوع', 'العدد', 'المبلغ'], tt.map(function (x) {
            return el('tr', { class: 'row-link', onclick: function () { K.go('agents-tx', { agent: u.id, type: x[0], from: st.from, to: st.to }); } }, [el('td', { text: x[1].label }), el('td', { class: 'num', text: String(x[1].count) }), el('td', null, amt(x[1].amount))]);
          }))));
        }
        var srows = st.items.map(function (i) {
          var desc = [i.description, i.counterparty, i.bank_name || i.company_name, i.customer_name].filter(Boolean).filter(function (v, idx, arr) { return arr.indexOf(v) === idx; }).join(' · ');
          return el('tr', { class: i.is_reversed ? 'is-muted' : '' }, [
            el('td', { class: 'num', text: i.date + (i.time ? ' ' + String(i.time).slice(0, 5) : '') }), el('td', null, txBadge(i)),
            el('td', { text: desc || '—' }), el('td', null, i.debit ? amt(i.debit) : null), el('td', null, i.credit ? amt(i.credit) : null), el('td', null, signed(i.balance)),
          ]);
        });
        srows.unshift(el('tr', { class: 'ag-opening' }, [el('td', { class: 'num', text: st.from }), el('td', { text: 'رصيد افتتاحي' }), el('td'), el('td'), el('td'), el('td', null, signed(st.opening))]));
        page.appendChild(K.panel('كشف الحساب', st.items.length + ' حركة' + (st.truncated ? ' (عُرضت أول 5000 — ضيّق الفترة)' : ''),
          table(['التاريخ', 'النوع', 'البيان', 'مدين', 'دائن', 'الرصيد'], srows, { main: 2 })));

        if (d.failed.length || d.transfers.length) {
          var g = el('div', { class: 'grid grid-2 ag-grid' });
          if (d.failed.length) g.appendChild(K.panel('إيداعات فاشلة', null, table(['التاريخ', 'المبلغ', 'البنك', 'الحالة'], d.failed.map(function (f) {
            return el('tr', null, [el('td', { class: 'num', text: f.date }), el('td', null, amt(f.amount)), el('td', { text: f.bank_name || f.account_number || '—' }), el('td', null, stBadge(f.status === 'refunded' ? 'badge-success' : f.status === 'rejected' ? '' : 'badge-warning', f.status_label))]);
          }))));
          if (d.transfers.length) g.appendChild(K.panel('طلبات التحويل', null, table(['التاريخ', 'الاتجاه', 'المبلغ', 'الحالة'], d.transfers.map(function (x) {
            return el('tr', null, [el('td', { class: 'num', text: dt(x.created_at) }), el('td', { text: (x.direction === 'out' ? 'إلى ' : 'من ') + (x.other_name || '—') }), el('td', null, amt(x.amount)), el('td', null, stBadge(x.status === 'approved' ? 'badge-success' : x.status === 'pending' ? 'badge-warning' : 'badge-danger', x.status_label))]);
          }))));
          page.appendChild(g);
        }
      });
    }

    // ═════════════ سجل العمليات ═════════════
    PAGES['agents-tx'] = function (page, params) {
      var f = { from: params.from || '', to: params.to || '', type: params.type || '', agent: params.agent || '', company: params.company || '', bank: params.bank || '', status: params.status || '', q: params.q || '' };
      var pg = 1, m = null, ops = null;
      function qs() { var o = Object.assign({}, f); return Object.keys(o).filter(function (k) { return o[k]; }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&'); }
      var tbody = el('tbody'), info = el('span', { class: 'subtle' }), pager = el('div', { class: 'pager' }), exp = null;
      function fetchPage() {
        clear(tbody); tbody.appendChild(el('tr', null, el('td', { colspan: '7' }, K.loading())));
        Promise.all([api('/agents/transactions?' + qs() + '&page=' + pg), opsStatus()]).then(function (x) { ops = x[1]; draw(x[0]); }).catch(function (e) { clear(tbody); tbody.appendChild(el('tr', null, el('td', { colspan: '7' }, K.errorBox(e, fetchPage)))); });
        if (exp) exp.href = '/api/admin/agents/transactions/export.xlsx?' + qs();
      }
      function draw(r) {
        clear(tbody);
        info.textContent = r.total + ' عملية · الإجمالي ' + money(r.total_amount) + ' ' + CUR;
        r.items.forEach(function (t) {
          tbody.appendChild(el('tr', { class: t.is_reversed || t.reverses_id ? 'is-muted' : '' }, [
            el('td', { class: 'num', text: t.date + (t.time ? ' ' + String(t.time).slice(0, 5) : '') }), el('td', null, txBadge(t)), el('td', null, amt(t.amount)),
            el('td', { text: t.agent_name || '—' }), el('td', { text: txParty(t) || '—' }), el('td', { text: t.details || '' }), el('td', null, txStatus(t)),
            ops && ops.can ? el('td', null, txActions(t, fetchPage)) : null,
          ]));
        });
        if (!r.items.length) tbody.appendChild(el('tr', null, el('td', { colspan: '7' }, K.emptyState('لا توجد عمليات', 'لا عمليات تطابق الفلاتر المحددة.', 'search'))));
        clear(pager);
        if (r.pages > 1) {
          pager.appendChild(el('button', { class: 'btn btn-secondary btn-sm', disabled: pg <= 1, onclick: function () { pg--; fetchPage(); } }, 'السابق'));
          pager.appendChild(el('span', { class: 'subtle num', text: 'صفحة ' + pg + ' من ' + r.pages }));
          pager.appendChild(el('button', { class: 'btn btn-secondary btn-sm', disabled: pg >= r.pages, onclick: function () { pg++; fetchPage(); } }, 'التالي'));
        }
      }
      clear(page); page.appendChild(K.loading());
      Promise.all([meta(), opsStatus(true)]).then(function (x) {
        m = x[0]; ops = x[1]; clear(page);
        var acts = [];
        if (can('export_agents')) { exp = el('a', { class: 'btn btn-secondary btn-sm', href: '#' }, [icon('download', 16), 'تصدير Excel']); acts.push(exp); }
        page.appendChild(K.pageHead('سجل عمليات المناديب', 'كل العمليات المسجّلة في نظام المناديب: تحصيل، إيداع، سحب، مصروف، تسليم بين المناديب وتسليم خارجي.', acts));
        function sel(key, opts, label) { var s = select([['', label]].concat(opts), f[key], { 'aria-label': label }); s.onchange = function () { f[key] = s.value; pg = 1; fetchPage(); }; return s; }
        var fIn = input(f.from, { type: 'date', 'aria-label': 'من تاريخ' }), tIn = input(f.to, { type: 'date', 'aria-label': 'إلى تاريخ' });
        fIn.onchange = function () { f.from = fIn.value; pg = 1; fetchPage(); };
        tIn.onchange = function () { f.to = tIn.value; pg = 1; fetchPage(); };
        var q = input(f.q, { type: 'search', placeholder: 'بحث في العميل أو التفاصيل' });
        q.addEventListener('input', UI.debounce(function () { f.q = q.value.trim(); pg = 1; fetchPage(); }, 300));
        page.appendChild(el('div', { class: 'card filters' }, [
          el('div', { class: 'search' }, [icon('search', 16), q]), fIn, tIn,
          sel('type', entries(m.types), 'كل الأنواع'),
          sel('agent', m.users.map(function (u) { return [u.id, u.name]; }), 'كل المستخدمين'),
          sel('company', m.companies.map(function (c) { return [c.id, c.name]; }), 'كل الشركات'),
          sel('bank', m.banks.map(function (b) { return [b.id, b.name + (b.account_number ? ' — ' + b.account_number : '')]; }), 'كل الحسابات البنكية'),
          sel('status', [['live', 'معتمدة'], ['pending', 'بانتظار الاعتماد'], ['rejected', 'مرفوضة'], ['reversed', 'معكوسة']], 'كل الحالات'),
          info,
        ]));
        var heads = ['التاريخ', 'النوع', 'المبلغ', 'المندوب', 'الجهة', 'التفاصيل', 'الحالة'];
        if (ops.can) heads.push('إجراء');
        page.appendChild(opsNote(ops));
        page.appendChild(el('div', { class: 'card' }, [table(heads, tbody, { main: 4 }), pager]));
        fetchPage();
      }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, function () { PAGES['agents-tx'](page, params); })); });
    };

    // ═════════════ التنبيهات وحدودها ═════════════
    PAGES['agents-alerts'] = function (page, params) {
      var date = params.date || '';
      loadInto(page, function () { return api('/agents/alerts' + (date ? '?date=' + date : '')); }, function (a, load) {
        var dIn = input(a.date, { type: 'date', 'aria-label': 'اليوم' });
        dIn.onchange = function () { if (dIn.value) { date = dIn.value; load(); } };
        page.appendChild(K.pageHead('تنبيهات المناديب', 'تُحسب يومياً من بيانات نظام المناديب وفق الحدود أدناه. انقر على التنبيه للانتقال إلى تفاصيله.', [dIn]));
        page.appendChild(el('div', { class: 'kpis' }, [
          K.kpi('عاجلة', 'alert', String(a.counts.danger), null, null, null, null, { tone: a.counts.danger ? 'danger' : null }),
          K.kpi('تحذيرات', 'alert', String(a.counts.warning), null, null, null, null, { tone: a.counts.warning ? 'warning' : null }),
          K.kpi('للعلم', 'info', String(a.counts.info)),
        ]));
        var grid = el('div', { class: 'grid grid-2 ag-grid ag-alerts-grid' });
        grid.appendChild(K.panel('التنبيهات (' + a.items.length + ')', a.date, a.items.length ? el('div', null, a.items.map(alertRow)) : K.emptyState('لا توجد تنبيهات', 'كل المؤشرات ضمن الحدود المحددة.', 'check')));
        var c = a.settings;
        var cash = input(c.cash_limit, { type: 'number', min: '0', step: '1000', inputmode: 'numeric' });
        var pct = input(c.ceiling_pct, { type: 'number', min: '0', max: '100', step: '1', inputmode: 'numeric' });
        var days = input(c.failed_days, { type: 'number', min: '0', max: '365', step: '1', inputmode: 'numeric' });
        var idle = el('input', { type: 'checkbox', id: 'ag-idle', checked: c.idle_alert });
        var editable = can('manage_agents');
        [cash, pct, days, idle].forEach(function (x) { if (!editable) x.disabled = true; });
        function field(label, inp, hint) { return el('div', { class: 'field full' }, [el('label', { class: 'label', text: label }), inp, hint ? el('span', { class: 'hint', text: hint }) : null]); }
        var save = editable ? el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
          UI.setBusy(save, true);
          api('/agents/alert-settings', { method: 'PUT', body: { cash_limit: cash.value, ceiling_pct: pct.value, failed_days: days.value, idle_alert: idle.checked } })
            .then(function () { UI.toast('تم حفظ الحدود.', 'success'); load(); })
            .catch(function (e) { UI.setBusy(save, false); UI.toast(e.message, 'error'); });
        } }, [icon('check', 16), 'حفظ الحدود']) : null;
        grid.appendChild(K.panel('حدود التنبيهات', editable ? 'تنطبق على كل مستخدمي القسم.' : 'التعديل لمشرف المناديب فقط.', el('div', { class: 'form-grid' }, [
          field('حد العهدة النقدية لدى المندوب (' + CUR + ')', cash, 'يُنبَّه عند تجاوز رصيد المندوب هذا المبلغ. 0 يوقف التنبيه.'),
          field('نسبة استهلاك السقف البنكي اليومي ٪', pct, 'يُنبَّه عند بلوغ الحساب البنكي هذه النسبة من سقفه.'),
          field('الإيداع الفاشل مفتوح لأكثر من (يوم)', days),
          el('label', { class: 'check full', for: 'ag-idle' }, [idle, el('span', { text: 'نبّهني عن المندوب النشط الذي لم يسجّل أي عملية في اليوم' })]),
          save ? el('div', { class: 'full' }, save) : null,
        ])));
        page.appendChild(grid);
      });
    };

    // ═════════════ تقرير الأداء ═════════════
    PAGES['agents-perf'] = function (page, params) {
      var from = params.from || '', to = params.to || '';
      loadInto(page, function () { var q = [from ? 'from=' + from : '', to ? 'to=' + to : ''].filter(Boolean).join('&'); return api('/agents/performance' + (q ? '?' + q : '')); }, function (r, load) {
        var acts = [];
        if (can('export_agents')) acts.push(el('a', { class: 'btn btn-secondary btn-sm', href: '/api/admin/agents/performance/export.xlsx?from=' + r.from + '&to=' + r.to }, [icon('download', 16), 'تصدير Excel']));
        page.appendChild(K.pageHead('تقرير أداء المناديب', 'التحصيل والإيداع والمصروفات لكل مندوب في الفترة، مقارنةً بالفترة السابقة المماثلة (' + r.previous.from + ' — ' + r.previous.to + ').', acts));
        var fIn = input(r.from, { type: 'date', 'aria-label': 'من' }), tIn = input(r.to, { type: 'date', 'aria-label': 'إلى' });
        function preset(label, days) {
          return el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { var t = new Date(r.to + 'T00:00:00Z'); to = r.to; t.setUTCDate(t.getUTCDate() - (days - 1)); from = t.toISOString().slice(0, 10); load(); } }, label);
        }
        page.appendChild(el('div', { class: 'card filters' }, [el('span', { class: 'label', text: 'الفترة' }), fIn, el('span', { text: '—' }), tIn,
          el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { from = fIn.value; to = tIn.value; load(); } }, [icon('filter', 15), 'عرض']),
          preset('7 أيام', 7), preset('30 يوماً', 30), preset('90 يوماً', 90)]));
        var t = r.totals;
        page.appendChild(el('div', { class: 'kpis' }, [
          K.kpi('إجمالي التحصيل', 'download', money(t.collection), CUR, 'خلال ' + r.days + ' يوماً', null, null, { tone: 'success', trend: { pct: t.collection_change, label: 'عن الفترة السابقة' } }),
          K.kpi('إجمالي الإيداع', 'upload', money(t.deposit), CUR, t.collection ? 'نسبة الإيداع إلى التحصيل ' + nf.format(Math.round(t.deposit / t.collection * 1000) / 10) + '٪' : null, null, null, { tone: 'turq' }),
          K.kpi('السحب البنكي', 'wallet', money(t.bank_withdrawal), CUR),
          K.kpi('المصروفات', 'file', money(t.expense), CUR, t.collection ? nf.format(Math.round(t.expense / t.collection * 1000) / 10) + '٪ من التحصيل' : null),
        ]));
        function chg(v) {
          if (v == null) return el('span', { class: 'subtle', text: '—' });
          return el('span', { class: 'num ag-chg ' + (v > 0 ? 'is-up' : v < 0 ? 'is-down' : ''), dir: 'ltr', text: (v > 0 ? '+' : '') + nf.format(v) + '%' });
        }
        var rows = r.rows.map(function (x) {
          return el('tr', { class: 'row-link' + (x.is_active ? '' : ' is-muted'), onclick: function () { K.go('agents-list', { id: x.id, from: r.from, to: r.to }); } }, [
            el('td', null, [el('strong', { text: x.name }), x.employee ? el('div', { class: 'subtle', text: x.employee.full_name }) : null]),
            el('td', { class: 'num', text: String(x.active_days) }),
            el('td', null, [amt(x.collection.amount), el('div', { class: 'subtle num', text: x.collection.count + ' عملية' })]),
            el('td', null, amt(x.avg_daily_collection)), el('td', null, chg(x.collection_change)),
            el('td', null, amt(x.deposit.amount)), el('td', { class: 'num', text: x.deposit_ratio == null ? '—' : nf.format(x.deposit_ratio) + '٪' }),
            el('td', null, amt(x.expense.amount)), el('td', null, signed(x.balance)),
          ]);
        });
        page.appendChild(K.panel('المناديب مرتّبين حسب التحصيل', 'انقر على المندوب لعرض كشف حسابه لنفس الفترة.',
          rows.length ? table(['المندوب', 'أيام النشاط', 'التحصيل', 'متوسط يومي', 'التغير', 'الإيداع', 'نسبة الإيداع', 'المصروفات', 'الرصيد الحالي'], rows, { main: 0 }) : K.emptyState('لا يوجد مناديب', null, 'users')));
      });
    };

    // ═════════════ البنوك والشركات ═════════════
    PAGES['agents-banks'] = function (page, params) {
      var date = params.date || '';
      loadInto(page, function () { return api('/agents/banks' + (date ? '?date=' + date : '')); }, function (r, load) {
        var dIn = input(r.date, { type: 'date', 'aria-label': 'اليوم' });
        dIn.onchange = function () { if (dIn.value) { date = dIn.value; load(); } };
        page.appendChild(K.pageHead('الحسابات البنكية والسقوف اليومية', 'السقف المستخدم = مجموع إيداعات اليوم غير المعكوسة على الحساب. أرقام البطاقات مخفية ولا يُعرض الرقم السري إطلاقاً.', [dIn]));
        page.appendChild(el('div', { class: 'grid grid-3 ag-grid' }, r.companies.map(function (c) {
          return el('div', { class: 'card kpi' }, [
            el('div', { class: 'kpi-top' }, [el('span', { class: 'icon-badge' }, icon('building', 19)), el('span', { class: 'kpi-label', text: c.name })]),
            el('div', { class: 'kpi-value' }, [signed(c.balance), el('small', { text: CUR })]),
            el('div', { class: 'kpi-sub', text: 'رصيد الشركة في الدفتر · ' + c.banks + ' حساب بنكي' }),
          ]);
        })));
        var rows = r.banks.map(function (b) {
          var pct = b.pct == null ? null : b.pct;
          var cls = pct == null ? '' : pct >= 100 ? 'is-danger' : pct >= 80 ? 'is-warning' : '';
          return el('tr', { class: 'row-link', onclick: function () { K.go('agents-tx', { bank: b.id, type: 'deposit', from: r.date, to: r.date }); } }, [
            el('td', null, [el('strong', { text: b.name }), el('div', { class: 'subtle', dir: 'ltr', text: [b.account_number, b.card_last4 ? '•••• ' + b.card_last4 : ''].filter(Boolean).join('  ') })]),
            el('td', { text: b.company_name || '—' }), el('td', null, amt(b.ceiling)), el('td', null, [amt(b.used), el('span', { class: 'subtle', text: ' (' + b.used_count + ')' })]),
            el('td', null, amt(b.remaining)),
            el('td', null, pct == null ? el('span', { class: 'subtle', text: 'بلا سقف' }) : el('div', { class: 'ag-meter ' + cls }, [el('div', { class: 'meter' }, el('span', { style: 'width:' + Math.min(100, pct) + '%' })), el('span', { class: 'num', text: pct + '٪' })])),
          ]);
        });
        page.appendChild(K.panel('استهلاك السقف — ' + r.date, 'انقر على الحساب لعرض إيداعات اليوم عليه.', r.banks.length ? table(['الحساب', 'الشركة', 'السقف', 'المستخدم', 'المتبقي', 'النسبة'], rows, { main: 0 }) : K.emptyState('لا توجد حسابات بنكية', null, 'wallet')));
      });
    };

    // ═════════════ المديونون ═════════════
    PAGES['agents-debtors'] = function (page) {
      loadInto(page, '/agents/debtors', function (r) {
        page.appendChild(K.pageHead('المديونون', 'مديونيات العملاء كما في نظام المناديب، والمناديب المكلّفون بالتحصيل منهم.'));
        page.appendChild(el('div', { class: 'kpis' }, [
          K.kpi('إجمالي المديونية', 'wallet', money(r.total_debt), CUR, r.with_debt + ' مدين برصيد قائم', null, null, { tone: 'navy' }),
          K.kpi('عدد المديونين', 'users', String(r.count)),
        ]));
        var q = input('', { type: 'search', placeholder: 'بحث بالاسم أو المنطقة أو الجوال' });
        var tbody = el('tbody'), countEl = el('span', { class: 'subtle' });
        page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), q]), countEl]));
        page.appendChild(el('div', { class: 'card' }, table(['المدين', 'المنطقة', 'الجوال', 'المديونية', 'المناديب المكلّفون', 'آخر تحصيل'], tbody, { main: 0 })));
        function rows() {
          clear(tbody);
          var f = q.value.trim().toLowerCase();
          var list = r.items.filter(function (d) { return !f || [d.name, d.region, d.phone].join(' ').toLowerCase().indexOf(f) !== -1; });
          countEl.textContent = list.length + ' من ' + r.items.length;
          list.forEach(function (d) {
            tbody.appendChild(el('tr', null, [
              el('td', null, el('strong', { text: d.name })), el('td', { text: d.region || '—' }), el('td', { class: 'num', dir: 'ltr', text: d.phone || '—' }),
              el('td', null, signed(d.debt_amount)), el('td', { text: d.agents.join('، ') || '—' }),
              el('td', { class: 'num', text: d.last_collection ? d.last_collection + ' (' + d.collections + ')' : '—' }),
            ]));
          });
          if (!list.length) tbody.appendChild(el('tr', null, el('td', { colspan: '6' }, K.emptyState('لا نتائج', null, 'search'))));
        }
        q.addEventListener('input', UI.debounce(rows, 200));
        rows();
      });
    };

    // ═════════════ الإيداعات الفاشلة وطلبات التحويل ═════════════
    // ═════════════ مشغّلو العمليات (للمالك) ═════════════
    PAGES['agents-operators'] = function (page) {
      loadInto(page, '/agents/operators', function (r, load) {
        page.appendChild(K.pageHead('مشغّلو العمليات', 'اربط كل مستخدم في اللوحة بحساب إدارة في نظام المناديب. تُنفَّذ عملياته (الاعتماد والرفض والعكس والاسترداد) بهوية ذلك الحساب، فتبقى سجلات التدقيق والإشعارات في نظام المناديب دقيقة.'));
        if (r.mode === 'off') page.appendChild(el('p', { class: 'ag-note' }, [icon('lock', 14), el('span', { text: 'تنفيذ العمليات غير مفعّل بعد على قاعدة البيانات؛ يمكنك تجهيز الربط مسبقاً.' })]));
        var opts = [['', '— بدون ربط (عرض فقط) —']].concat(r.candidates.map(function (c) { return [c.id, c.name + ' (' + c.role_label + ')' + (c.is_active ? '' : ' — موقوف')]; }));
        var taken = {};
        r.admins.forEach(function (a) { if (a.ag_user_id) taken[a.ag_user_id] = a.id; });
        var rows = r.admins.map(function (a) {
          var s = select(opts, a.ag_user_id || '', { 'aria-label': 'حساب الإدارة لـ ' + a.full_name });
          r.candidates.forEach(function (c, i) { if ((taken[c.id] && taken[c.id] !== a.id) || !c.is_active) s.options[i + 1].disabled = true; });
          var save = el('button', { class: 'btn btn-secondary btn-sm', onclick: function () {
            UI.setBusy(save, true);
            api('/agents/operators/' + a.id, { method: 'PUT', body: { ag_user_id: s.value || null } })
              .then(function () { UI.toast(s.value ? 'تم الربط.' : 'تم فك الربط.', 'success'); opsCache = null; load(); })
              .catch(function (e) { UI.setBusy(save, false); UI.toast(e.message, 'error'); });
          } }, 'حفظ');
          return el('tr', { class: a.is_active ? '' : 'is-muted' }, [
            el('td', null, [el('strong', { text: a.full_name }), el('div', { class: 'subtle', text: a.username })]),
            el('td', null, a.can_operate ? stBadge('badge-success', 'يملك صلاحية التنفيذ') : stBadge('', 'لا يملك الصلاحية')),
            el('td', null, s),
            el('td', null, a.ag_user ? stBadge(a.ag_user.is_active ? 'badge-success' : 'badge-danger', a.ag_user.is_active ? 'مربوط' : 'الحساب موقوف') : stBadge('', 'غير مربوط')),
            el('td', null, save),
          ]);
        });
        page.appendChild(el('div', { class: 'card' }, table(['المستخدم', 'الصلاحية', 'حساب الإدارة في نظام المناديب', 'الحالة', ''], rows, { main: 0 })));
        page.appendChild(el('p', { class: 'ag-note' }, [icon('info', 14), el('span', { text: 'صلاحية التنفيذ تُمنح بدور «مدير» مع نطاق المناديب. كل عملية تُسجَّل أيضاً في سجل نشاط اللوحة.' })]));
      });
    };

    PAGES['agents-issues'] = function (page, params) {
      var ops = null;
      loadInto(page, function () { return Promise.all([api('/agents/issues'), opsStatus(true)]).then(function (x) { ops = x[1]; return x[0]; }); }, function (r, load) {
        page.appendChild(K.pageHead('الإيداعات الفاشلة وطلبات التحويل', 'متابعة الحالات المفتوحة ومعالجتها: تحديث حالة الإيداع الفاشل وقيد الاسترداد، وقبول طلبات العهدة أو رفضها.'));
        page.appendChild(opsNote(ops));
        function reload() { params.tab = tab; load(); }
        var tab = params.tab === 'transfers' ? 'transfers' : 'failed';
        var openOnly = el('input', { type: 'checkbox', checked: true, id: 'ag-open' });
        var tabs = el('div', { class: 'status-tabs', role: 'tablist' });
        var holder = el('div');
        function draw() {
          clear(tabs); clear(holder);
          var fOpen = r.failed.filter(function (f) { return f.open; }).length, tOpen = r.transfers.filter(function (t) { return t.status === 'pending'; }).length;
          [['failed', 'الإيداعات الفاشلة', fOpen], ['transfers', 'طلبات التحويل', tOpen]].forEach(function (t) {
            tabs.appendChild(el('button', { class: 'tab' + (tab === t[0] ? ' active' : ''), role: 'tab', 'aria-selected': tab === t[0] ? 'true' : 'false', onclick: function () { tab = t[0]; draw(); } }, [t[1], el('span', { class: 'count', text: String(t[2]) })]));
          });
          if (tab === 'failed') {
            var list = r.failed.filter(function (f) { return !openOnly.checked || f.open; });
            var fh = ['التاريخ', 'المندوب', 'المبلغ', 'الحساب البنكي', 'الفرع/المنطقة', 'الحالة', 'المسترد', 'السبب'];
            if (ops.can) fh.push('إجراء');
            holder.appendChild(el('div', { class: 'card' }, list.length ? table(fh, list.map(function (f) {
              return el('tr', null, [el('td', { class: 'num', text: f.date + (f.time ? ' ' + String(f.time).slice(0, 5) : '') }), el('td', { text: f.agent_name || '—' }), el('td', null, amt(f.amount)),
                el('td', { text: f.bank_name || f.account_number || '—' }), el('td', { text: [f.branch_name, f.region].filter(Boolean).join(' · ') || '—' }),
                el('td', null, stBadge(f.status === 'refunded' ? 'badge-success' : f.status === 'rejected' ? '' : 'badge-warning', f.status_label)),
                el('td', null, f.refund_amount != null ? amt(f.refund_amount) : null), el('td', { text: f.rejection_reason || '' }),
                ops.can ? el('td', null, fdActions(f, reload)) : null]);
            }), { main: 1 }) : K.emptyState('لا توجد إيداعات فاشلة' + (openOnly.checked ? ' مفتوحة' : ''), null, 'check')));
          } else {
            var tl = r.transfers.filter(function (t) { return !openOnly.checked || t.status === 'pending'; });
            var th = ['التاريخ', 'الطالب (يستلم)', 'المطلوب منه (يدفع)', 'المبلغ', 'السبب', 'الحالة'];
            if (ops.can) th.push('إجراء');
            holder.appendChild(el('div', { class: 'card' }, tl.length ? table(th, tl.map(function (t) {
              return el('tr', null, [el('td', { class: 'num', text: dtm(t.created_at) }), el('td', { text: t.from_name || '—' }), el('td', { text: t.to_name || '—' }), el('td', null, amt(t.amount)),
                el('td', { text: t.reason || t.rejection_reason || '' }), el('td', null, stBadge(t.status === 'approved' ? 'badge-success' : t.status === 'pending' ? 'badge-warning' : 'badge-danger', t.status_label)),
                ops.can ? el('td', null, t.status === 'pending' ? trActions(t, reload) : null) : null]);
            }), { main: 1 }) : K.emptyState('لا توجد طلبات' + (openOnly.checked ? ' معلّقة' : ''), null, 'check')));
          }
        }
        function fdActions(f, done) {
          var next = (ops.fd_next || {})[f.status] || [];
          var remaining = Math.round(((f.amount || 0) - (f.refund_amount || 0)) * 100) / 100;
          return el('div', { class: 'ag-actions' }, next.map(function (st) {
            var lbl = ops.fd_labels[st] || st;
            var refund = st === 'partial_refund' || st === 'refunded', rej = st === 'rejected';
            return el('button', { class: 'btn btn-sm ' + (refund ? 'btn-primary' : rej ? 'btn-secondary' : 'btn-secondary'), onclick: function () {
              var amtIn = refund ? input(st === 'refunded' ? remaining : '', { type: 'number', min: '0.01', step: '0.01', max: String(remaining), inputmode: 'decimal', dir: 'ltr' }) : null;
              var resp = el('textarea', { class: 'textarea', rows: 2, maxlength: 500 });
              var reason = rej ? el('textarea', { class: 'textarea', rows: 2, maxlength: 300 }) : null;
              var fields = [];
              if (amtIn) fields.push(field('المبلغ المسترد (' + CUR + ')', amtIn, 'المتبقي ' + money(remaining) + ' ' + CUR + (st === 'partial_refund' ? ' — الجزئي أقل من المتبقي.' : '')));
              if (reason) fields.push(field('سبب الرفض (يصل للمندوب)', reason));
              fields.push(field('رد البنك (اختياري)', resp));
              var lines = [[amt(f.amount), ' ' + CUR + ' · ' + (f.agent_name || '—') + ' · ' + (f.bank_name || f.account_number || '') + ' · ' + f.date],
                'الحالة: ' + f.status_label + ' ← ' + lbl + (refund ? '. سيُقيَّد الاسترداد على الشركة ويُخلى من عهدة المندوب.' : '')];
              opDialog('إيداع فاشل: ' + lbl, lines, fields, 'تأكيد', rej, function () {
                var body = { status: st, bank_resp: resp.value.trim() || null };
                if (amtIn) { var v = Number(amtIn.value); if (!(v > 0)) return Promise.reject(new Error('يجب إدخال المبلغ المسترد')); body.refund = v; }
                if (reason) { if (!reason.value.trim()) return Promise.reject(new Error('سبب الرفض مطلوب')); body.reject_reason = reason.value.trim(); }
                return post('/agents/failed/' + encodeURIComponent(f.id) + '/status', body);
              }, done);
            } }, lbl);
          }));
        }
        function trActions(t, done) {
          var u = '/agents/transfers/' + encodeURIComponent(t.id);
          var line = [amt(t.amount), ' ' + CUR + ' من «' + (t.to_name || '—') + '» إلى «' + (t.from_name || '—') + '»' + (t.reason ? ' · ' + t.reason : '')];
          return el('div', { class: 'ag-actions' }, [
            el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
              opDialog('قبول طلب العهدة', [line, 'تُسجَّل عملية تسليم: يُخصم المبلغ من «' + (t.to_name || '—') + '» ويُضاف إلى «' + (t.from_name || '—') + '».'], null, 'قبول', false, function () { return post(u + '/approve'); }, done);
            } }, [icon('check', 14), 'قبول']),
            el('button', { class: 'btn btn-secondary btn-sm', onclick: function () {
              var reason = el('textarea', { class: 'textarea', rows: 2, maxlength: 300 });
              opDialog('رفض طلب العهدة', [line], [field('السبب (اختياري، يصل للطالب)', reason)], 'رفض', true, function () { return post(u + '/reject', { reason: reason.value.trim() || null }); }, done);
            } }, [icon('x', 14), 'رفض']),
          ]);
        }
        openOnly.onchange = draw;
        page.appendChild(el('div', { class: 'ag-tabbar' }, [tabs, el('label', { class: 'check', for: 'ag-open' }, [openOnly, el('span', { text: 'المفتوحة فقط' })])]));
        page.appendChild(holder);
        draw();
      });
    };
  };
})();
