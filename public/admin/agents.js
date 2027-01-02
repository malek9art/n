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
      if (st.mode !== 'off' && !st.operator) return activationCard();
      var why = st.mode === 'off' ? 'تنفيذ العمليات غير مفعّل بعد على قاعدة البيانات.'
        : 'حساب الإدارة المربوط بك غير نشط في نظام المناديب.';
      return el('p', { class: 'ag-note' }, [icon('lock', 14), el('span', { text: 'عرض فقط — ' + why })]);
    }
    /** بطاقة واضحة بدل الملاحظة الصغيرة: كل وظائف الإضافة والتعديل والحذف تحتاج ربط حسابك بحساب إدارة في نظام المناديب.
        المالك يفعّلها لنفسه بنقرة؛ غيره يرى من يطلب منه. */
    function activationCard() {
      var box = el('div', { class: 'card ag-activate', role: 'region', 'aria-label': 'تفعيل التنفيذ' });
      box.appendChild(el('div', { class: 'ag-activate-head' }, [el('span', { class: 'ag-activate-ic' }, icon('lock', 20)),
        el('div', null, [el('strong', { text: 'الإضافة والتعديل والحذف موقوفة لحسابك' }),
          el('p', { text: 'كل عملية تُكتب في نظام المناديب بهوية حساب إدارة فيه (ليبقى سجل التدقيق والإشعارات كما في التطبيق القديم). حسابك غير مربوط بأي حساب إدارة بعد.' })])]));
      if (!can('manage_admins')) {
        box.appendChild(el('p', { class: 'hint', text: 'اطلب من مالك النظام ربط حسابك من «مشغّلو العمليات».' }));
        return box;
      }
      var row = el('div', { class: 'ag-activate-row' }, K.loading());
      box.appendChild(row);
      api('/agents/operators').then(function (r) {
        clear(row);
        var me = K.me() || {};
        var taken = {}; r.admins.forEach(function (a) { if (a.ag_user_id && a.id !== me.id) taken[a.ag_user_id] = true; });
        var free = r.candidates.filter(function (c) { return c.is_active && !taken[c.id]; });
        if (!free.length) { row.appendChild(el('p', { class: 'hint', text: 'لا يوجد حساب إدارة نشط متاح للربط في نظام المناديب.' })); return; }
        var sel = select(free.map(function (c) { return [c.id, c.name + ' (' + c.role_label + ')']; }), free[0].id, { 'aria-label': 'حساب الإدارة في نظام المناديب', id: 'ag-activate-sel' });
        var go = el('button', { class: 'btn btn-primary', id: 'ag-activate-go', onclick: function () {
          UI.setBusy(go, true);
          api('/agents/operators/' + me.id, { method: 'PUT', body: { ag_user_id: sel.value } })
            .then(function () { UI.toast('تم التفعيل — يمكنك الآن الإضافة والتعديل والحذف.', 'success'); opsCache = null; K.route(); })
            .catch(function (e) { UI.setBusy(go, false); UI.toast(e.message, 'error'); });
        } }, [icon('check', 16), 'فعّل لحسابي']);
        row.appendChild(el('div', { class: 'field' }, [el('label', { class: 'label', for: 'ag-activate-sel', text: 'نفّذ بهوية' }), sel]));
        row.appendChild(go);
        row.appendChild(el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { K.go('agents-operators'); } }, 'ربط مستخدمين آخرين'));
      }).catch(function (e) { clear(row); row.appendChild(el('p', { class: 'text-danger', text: e.message })); });
      return box;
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
        if (EDITABLE.indexOf(t.type) >= 0) {
          b.push(el('button', { class: 'btn btn-ghost btn-sm', 'data-tx-edit': t.id, title: 'تعديل المبلغ أو التاريخ', onclick: function () { editTx(t, done); } }, [icon('edit', 14), 'تعديل']));
        }
        b.push(el('button', { class: 'btn btn-ghost btn-sm', title: 'عكس العملية بقيد معاكس', onclick: function () {
          opDialog('عكس العملية', [txLine(t), 'سيُنشأ قيد معاكس بتاريخ اليوم يلغي أثر العملية على الأرصدة. لا يمكن التراجع عن العكس.'], null, 'عكس العملية', true,
            function () { return post(u + '/reverse', { confirm: true }); }, done);
        } }, [icon('refresh', 14), 'عكس']));
      }
      return el('div', { class: 'ag-actions' }, b);
    }
    // ═════════════ المرحلة التكميلية: تعديل العمليات وتسجيلها نيابة عن المندوب ═════════════
    var EDITABLE = ['collection', 'deposit', 'bank_withdrawal', 'expense', 'delivery', 'external_handover'];
    function uuid() {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
      var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
      var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
    }
    function numOf(v) { var n = Number(String(v || '').replace(/,/g, '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); })); return n > 0 ? Math.round(n * 100) / 100 : null; }
    function editTx(t, done) {
      var key = uuid();
      var a = input(t.amount, { type: 'text', inputmode: 'decimal', dir: 'ltr', 'aria-label': 'المبلغ الجديد' });
      var d = input(dt(t.date), { type: 'date', max: (metaCache && metaCache.today) || '', 'aria-label': 'التاريخ' });
      var party = t.type === 'external_handover';
      var det = party ? input(t.details || '', { maxlength: 120, 'aria-label': 'الجهة المستلمة' }) : el('textarea', { class: 'textarea', rows: 2, maxlength: 300, 'aria-label': 'التفاصيل' });
      if (!party) det.value = t.details || '';
      opDialog('تعديل العملية', [txLine(t), 'تُلغى العملية الأصلية بقيد عكسي بتاريخ اليوم وتُسجَّل عملية جديدة بنفس الأطراف بالقيم الجديدة، ويُشعَر المندوب. لا يُسمح بيوم مُقفل.'],
        [field('المبلغ الجديد', a), field('تاريخ العملية', d, 'لا يمكن اختيار يوم مُقفل أو تاريخ مستقبلي.'), field(party ? 'اسم الشخص/الجهة المستلمة' : 'التفاصيل', det)], 'حفظ التعديل', false, function () {
          var n = numOf(a.value);
          if (!n) return Promise.reject(new Error('أدخل مبلغاً صحيحاً أكبر من صفر'));
          return post('/agents/transactions/' + encodeURIComponent(t.id) + '/edit', { amount: n, date: d.value || null, details: det.value.trim() || null, key: key });
        }, done);
    }
    function adminEntry(m, done) {
      var key = uuid();
      var agents = m.users.filter(function (u) { return u.role === 'agent' && u.is_active; });
      if (!agents.length) return UI.toast('لا يوجد مناديب نشطون.', 'error');
      var debtors = [];
      var w = {};
      function row(name, label, inp, hint) { w[name] = field(label, inp, hint); return w[name]; }
      var ag = select([['', '— اختر المندوب —']].concat(agents.map(function (u) { return [u.id, u.name]; })), '', { 'aria-label': 'المندوب' });
      var ty = select(EDITABLE.map(function (k) { return [k, m.types[k] || k]; }), 'collection', { 'aria-label': 'نوع العملية' });
      var dIn = input(m.today, { type: 'date', max: m.today, 'aria-label': 'التاريخ' });
      var amount = input('', { type: 'text', inputmode: 'decimal', dir: 'ltr', 'aria-label': 'المبلغ' });
      var kind = select([['company', 'لصالح شركة'], ['debtor', 'من عميل مدين']], 'company', { 'aria-label': 'نوع التحصيل' });
      var comp = select([['', '— اختر —']].concat(m.companies.map(function (c) { return [c.id, c.name]; })), '', { 'aria-label': 'الشركة' });
      var cust = input('', { maxlength: 120, 'aria-label': 'اسم العميل' });
      var deb = select([['', 'جارٍ التحميل…']], '', { 'aria-label': 'العميل المدين' });
      var bank = select([['', '— اختر —']].concat(m.banks.filter(function (b) { return b.company_id; }).map(function (b) { return [b.id, b.name + (b.account_number ? ' — ' + b.account_number : '')]; })), '', { 'aria-label': 'الحساب البنكي' });
      var to = select([['', '— اختر —']], '', { 'aria-label': 'المستلم' });
      var exp = select(entries(m.expense_types || {}).concat([['OTHER', 'أخرى (اكتب النوع)']]), 'GENERAL', { 'aria-label': 'نوع المصروف' });
      var expOther = input('', { maxlength: 40, 'aria-label': 'نوع المصروف' });
      var dest = select([['debtor_settlement', 'حساب تسوية العملاء'], ['general_fund', 'الصندوق الرئيسي']], 'debtor_settlement', { 'aria-label': 'الجهة' });
      var party = input('', { maxlength: 120, 'aria-label': 'الجهة المستلمة' });
      var det = el('textarea', { class: 'textarea', rows: 2, maxlength: 300, 'aria-label': 'التفاصيل' });
      var fields = [row('agent', 'المندوب', ag), row('type', 'نوع العملية', ty), row('date', 'التاريخ', dIn, 'يمكن اختيار يوم سابق ما لم يكن مُقفلاً.'), row('amount', 'المبلغ', amount),
        row('kind', 'نوع التحصيل', kind), row('company', 'الشركة', comp), row('cust', 'اسم العميل', cust), row('debtor', 'العميل المدين', deb), row('bank', 'الحساب البنكي', bank),
        row('to', 'المستلم', to), row('exp', 'نوع المصروف', exp), row('expOther', 'اكتب نوع المصروف', expOther), row('dest', 'الجهة', dest), row('party', 'اسم الشخص/الجهة المستلمة', party),
        row('det', 'التفاصيل', det)];
      function refresh() {
        var t = ty.value; var col = t === 'collection';
        var show = { kind: col, company: col && kind.value === 'company', cust: col && kind.value === 'company', debtor: col && kind.value === 'debtor',
          bank: t === 'deposit' || t === 'bank_withdrawal', to: t === 'delivery', exp: t === 'expense', expOther: t === 'expense' && exp.value === 'OTHER',
          dest: t === 'external_handover', party: t === 'external_handover', det: t !== 'external_handover' };
        Object.keys(show).forEach(function (k) { w[k].hidden = !show[k]; });
        UI.clear(to);
        [['', '— اختر —']].concat(m.users.filter(function (u) { return u.is_active && u.id !== ag.value; }).map(function (u) { return [u.id, u.name]; }))
          .forEach(function (o) { to.appendChild(el('option', { value: o[0], text: o[1] })); });
      }
      [ty, kind, exp, ag].forEach(function (x) { x.addEventListener('change', refresh); });
      refresh();
      api('/agents/debtors').then(function (r) {
        debtors = r.items || [];
        UI.clear(deb);
        [['', '— اختر —']].concat(debtors.map(function (x) { return [x.id, x.name + ' — المتبقي ' + money(x.debt_amount) + (x.region ? ' · ' + x.region : '')]; }))
          .forEach(function (o) { deb.appendChild(el('option', { value: o[0], text: o[1] })); });
      }).catch(function () {});
      opDialog('تسجيل عملية لمندوب', ['تُسجَّل العملية باسم المندوب المختار وبهويتك كمنفّذ، دون التقيّد بقوائم الشركات والبنوك المسموحة له، ويصله إشعار بها.'], fields, 'تسجيل', false, function () {
        var t = ty.value; var n = numOf(amount.value);
        if (!ag.value) return Promise.reject(new Error('اختر المندوب'));
        if (!n) return Promise.reject(new Error('أدخل مبلغاً صحيحاً أكبر من صفر'));
        var b = { agent_id: ag.value, type: t, amount: n, date: dIn.value || m.today, key: key, details: det.value.trim() || null };
        if (t === 'collection') { if (kind.value === 'company') { b.company_id = comp.value; b.customer_name = cust.value.trim() || null; } else b.debtor_id = deb.value; }
        if (t === 'deposit' || t === 'bank_withdrawal') b.bank_account_id = bank.value;
        if (t === 'delivery') b.to_user_id = to.value;
        if (t === 'expense') b.expense_type = exp.value === 'OTHER' ? expOther.value.trim() : exp.value;
        if (t === 'external_handover') { b.destination = dest.value; b.party = party.value.trim(); b.details = null; }
        return post('/agents/transactions', b);
      }, done);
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
      var ops = null;
      loadInto(page, function () { return Promise.all([api('/agents/overview' + (date ? '?date=' + date : '')), meta(), opsStatus(true)]).then(function (r) { ops = r[2]; return r[0]; }); }, function (o, load) {
        var dIn = input(o.date, { type: 'date', 'aria-label': 'تاريخ اليوم المعروض' });
        dIn.onchange = function () { if (dIn.value) { date = dIn.value; load(); } };
        var nBtn = ops.can ? el('button', { class: 'btn btn-primary btn-sm', id: 'ag-notify', onclick: function () { notifyDialog(); } }, [icon('bell', 16), 'إرسال إشعار']) : null;
        page.appendChild(K.pageHead('إدارة المناديب', 'نشاط المناديب اليومي وأرصدة العهد النقدية لديهم، مقروءة من نظام المناديب. المبالغ بـ' + CUR + '.', [nBtn, dIn]));
        page.appendChild(opsNote(ops));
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
        page.appendChild(el('div', { class: 'card' }, table(['المستخدم', 'الدور', 'الحالة', 'آخر دخول', 'الرصيد', 'الملف الوظيفي', 'الرصيد الافتتاحي', ''], tbody)));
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
              el('td', null, u.role === 'agent' ? empChip(u) : el('span', { class: 'subtle', text: '—' })),
              el('td', null, u.role !== 'agent' || !u.employee ? el('span', { class: 'subtle', text: '—' })
                : u.opening_ack ? el('span', { title: 'سجّل رصيد عهدته الافتتاحي كما في صندوقه على الواتساب' }, [el('strong', { class: 'num', text: money(u.opening_ack.amount) + ' ر.س' }), el('div', { class: 'subtle num', text: dtm(u.opening_ack.at) })])
                  : stBadge('badge-warning', 'لم يسجّل')),
              el('td', null, linkBtn),
            ]));
          });
          if (!list.length) tbody.appendChild(el('tr', null, el('td', { colspan: '8' }, K.emptyState('لا نتائج', 'غيّر البحث أو الفلاتر.', 'search'))));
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
        if (ops.can) acts.push(el('button', { class: 'btn btn-primary btn-sm', 'data-admin-entry': '1', onclick: function () { adminEntry(m, fetchPage); } }, [icon('plus', 16), 'تسجيل عملية لمندوب']));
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

    // ═════════════ كشوف الشركات والحسابات البنكية + توزيع العهدة على الشركات ═════════════
    PAGES['agents-statements'] = function (page, params) {
      var kind = ['company', 'bank', 'custody'].indexOf(params.kind) !== -1 ? params.kind : 'company';
      var today = null;
      clear(page); page.appendChild(K.loading());
      meta().then(function (m) {
        today = m.today;
        var to = params.to || today, from = params.from || today.slice(0, 8) + '01';
        var ids = { company: kind === 'company' && params.id ? params.id : (m.companies[0] || {}).id || '', bank: kind === 'bank' && params.id ? params.id : (m.banks[0] || {}).id || '' };
        clear(page);
        page.appendChild(K.pageHead('كشوف الشركات والحسابات البنكية', 'كشف حساب أي شركة أو حساب بنكي لفترة محددة مع الرصيد الافتتاحي والجاري، وتوزيع ما بعهدة المناديب على كل شركة.'));
        var tabs = el('div', { class: 'status-tabs', role: 'tablist' });
        var bar = el('div', { class: 'card filters' });
        var out = el('div');
        page.appendChild(tabs); page.appendChild(bar); page.appendChild(out);
        var TABS = [['company', 'كشف شركة'], ['bank', 'كشف حساب بنكي'], ['custody', 'العهدة حسب الشركة']];
        function draw() {
          clear(tabs); clear(bar); clear(out);
          TABS.forEach(function (x) {
            tabs.appendChild(el('button', { class: 'tab' + (kind === x[0] ? ' active' : ''), role: 'tab', 'aria-selected': kind === x[0] ? 'true' : 'false', 'data-tab': x[0], onclick: function () { kind = x[0]; draw(); } }, x[1]));
          });
          if (kind === 'custody') return custody();
          var list = kind === 'company' ? m.companies.map(function (c) { return [c.id, c.name]; }) : m.banks.map(function (b) { return [b.id, b.name + (b.account_number ? ' — ' + b.account_number : '')]; });
          if (!list.length) { out.appendChild(K.emptyState(kind === 'company' ? 'لا توجد شركات' : 'لا توجد حسابات بنكية', null, 'database')); return; }
          var s = select(list, ids[kind], { 'aria-label': kind === 'company' ? 'الشركة' : 'الحساب البنكي' });
          var fIn = input(from, { type: 'date', 'aria-label': 'من تاريخ' }), tIn = input(to, { type: 'date', 'aria-label': 'إلى تاريخ' });
          var pdf = el('a', { class: 'btn btn-secondary btn-sm', target: '_blank', rel: 'noopener' }, [icon('printer', 16), 'PDF / طباعة']);
          var xls = can('export_agents') ? el('a', { class: 'btn btn-secondary btn-sm' }, [icon('download', 16), 'Excel']) : null;
          function go() { ids[kind] = s.value; from = fIn.value || from; to = tIn.value || to; load(); }
          s.onchange = go; fIn.onchange = go; tIn.onchange = go;
          [s, fIn, tIn, pdf, xls].forEach(function (x) { if (x) bar.appendChild(x); });
          function load() {
            var q = '?from=' + from + '&to=' + to;
            var base = '/agents/statements/' + kind + '/' + encodeURIComponent(ids[kind]);
            pdf.href = '/agent-statement.html?kind=' + kind + '&id=' + encodeURIComponent(ids[kind]) + '&from=' + from + '&to=' + to;
            if (xls) xls.href = '/api/admin' + base + '/export.xlsx' + q;
            clear(out); out.appendChild(K.loading());
            api(base + q).then(function (r) {
              clear(out);
              var isBank = kind === 'bank';
              out.appendChild(el('div', { class: 'kpis' }, [
                K.kpi('رصيد أول الفترة', 'clock', money(r.opening), CUR),
                K.kpi(isBank ? 'الإيداعات' : 'المدين', 'download', money(r.debit), CUR, null, null, null, { tone: 'success' }),
                K.kpi(isBank ? 'السحوبات' : 'الدائن', 'upload', money(r.credit), CUR, null, null, null, { tone: 'turq' }),
                K.kpi('رصيد آخر الفترة', 'wallet', money(r.closing), CUR, r.items.length + ' حركة', null, null, { tone: 'navy' }),
              ]));
              var rows = [el('tr', { class: 'is-muted' }, [el('td', { class: 'num', text: r.from }), el('td', { text: 'رصيد افتتاحي' }), el('td'), el('td'), el('td'), el('td'), el('td', null, signed(r.opening))])];
              r.items.forEach(function (x) {
                rows.push(el('tr', { class: x.is_reversed ? 'is-muted' : '' }, isBank ? [
                  el('td', { class: 'num', text: x.date + (x.time ? ' ' + x.time : '') }), el('td', null, stBadge(TX_CLS[x.deposit ? 'deposit' : 'bank_withdrawal'], x.type_label)), el('td', { text: x.agent_name || '—' }),
                  el('td', { text: x.details || '' }), el('td', null, x.deposit ? amt(x.deposit) : ''), el('td', null, x.withdrawal ? amt(x.withdrawal) : ''), el('td', null, signed(x.balance)),
                ] : [
                  el('td', { class: 'num', text: x.date + (x.time ? ' ' + x.time : '') }), el('td', { text: x.type_label + (x.is_reversed ? ' (معكوسة)' : '') }), el('td', { text: x.agent_name || '—' }),
                  el('td', { text: [x.description, x.bank_name].filter(Boolean).join(' · ') }), el('td', null, x.debit ? amt(x.debit) : ''), el('td', null, x.credit ? amt(x.credit) : ''), el('td', null, signed(x.balance)),
                ]));
              });
              var heads = isBank ? ['التاريخ', 'النوع', 'المندوب', 'التفاصيل', 'إيداع', 'سحب', 'الرصيد'] : ['التاريخ', 'النوع', 'المندوب', 'البيان', 'مدين', 'دائن', 'الرصيد'];
              out.appendChild(K.panel(r.entity.name + (r.entity.account_number ? ' — ' + r.entity.account_number : ''), r.from + ' إلى ' + r.to + (r.entity.company_name ? ' · ' + r.entity.company_name : '') + (r.truncated ? ' · أول 5000 حركة فقط' : ''),
                r.items.length ? table(heads, rows, { main: 3 }) : el('div', null, [table(heads, rows, { main: 3 }), K.emptyState('لا حركات في الفترة', 'جرّب فترة أطول.', 'search')])));
            }).catch(function (e) { clear(out); out.appendChild(K.errorBox(e, load)); });
          }
          load();
        }
        function custody() {
          var dIn = input(to, { type: 'date', 'aria-label': 'حتى تاريخ' });
          dIn.onchange = function () { if (dIn.value) { to = dIn.value; custody(); } };
          clear(bar); bar.appendChild(el('span', { class: 'subtle', text: 'حتى تاريخ' })); bar.appendChild(dIn);
          clear(out); out.appendChild(K.loading());
          api('/agents/companies/custody?date=' + to).then(function (r) {
            clear(out);
            out.appendChild(el('p', { class: 'ag-note' }, [icon('info', 14), el('span', { text: 'لكل مندوب: تحصيلات الشركة + السحوبات من حساباتها البنكية − الإيداعات فيها (نفس حساب التطبيق القديم). الموجب نقد للشركة بعهدة المندوب.' })]));
            var grid = el('div', { class: 'grid grid-2 ag-grid' });
            r.companies.forEach(function (c) {
              var rows = c.agents.map(function (a) {
                return el('tr', null, [el('td', { text: a.agent_name }), el('td', null, amt(a.collections)), el('td', null, amt(a.withdrawals)), el('td', null, amt(a.deposits)), el('td', null, signed(a.net))]);
              });
              grid.appendChild(K.panel(c.name, 'بعهدة المناديب ' + money(c.net) + ' ' + CUR + ' · رصيد الدفتر ' + money(c.ledger_balance),
                rows.length ? table(['المندوب', 'تحصيل', 'سحب', 'إيداع', 'الصافي'], rows, { main: 0 }) : K.emptyState('لا حركات', null, 'wallet'),
                { action: el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { kind = 'company'; ids.company = c.id; draw(); } }, [icon('file', 15), 'كشف الشركة']) }));
            });
            out.appendChild(el('div', { class: 'kpis' }, [K.kpi('إجمالي عهدة الشركات لدى المناديب', 'wallet', money(r.total), CUR, r.date, null, null, { tone: 'navy' })]));
            out.appendChild(grid);
          }).catch(function (e) { clear(out); out.appendChild(K.errorBox(e, custody)); });
        }
        draw();
      }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, function () { PAGES['agents-statements'](page, params); })); });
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

    /** إرسال إشعار للمناديب (للكل أو لمحددين) — كما في شاشة الإشعارات بالتطبيق القديم */
    function notifyDialog(preset) {
      meta().then(function (m) {
        var agents = m.users.filter(function (u) { return u.role === 'agent' && u.is_active; }).map(function (u) { return [u.id, u.name]; });
        var title = input('', { maxlength: 120, id: 'nt-title' });
        var body = el('textarea', { class: 'textarea', rows: 4, maxlength: 1000, id: 'nt-body' });
        var type = select([['info', 'معلومات'], ['warning', 'تحذير'], ['success', 'نجاح'], ['error', 'تنبيه مهم']], 'info');
        var who = select([['all', 'كل المناديب'], ['some', 'مناديب محددون']], preset ? 'some' : 'all', { id: 'nt-who' });
        var list = checks(agents, preset || [], 'المناديب');
        var listField = el('div', { class: 'field full', hidden: !preset }, [el('label', { class: 'label', text: 'المستلمون' }), list]);
        who.onchange = function () { listField.hidden = who.value !== 'some'; };
        formDialog('إرسال إشعار للمناديب', [{ label: 'العنوان', input: title }, { label: 'النص', input: body },
          { label: 'النوع', input: type, half: true }, { label: 'إلى', input: who, half: true }, listField,
          el('p', { class: 'full hint', text: 'يظهر في بوابة الموظف وفي التطبيق القديم للمندوب.' })], 'إرسال', function () {
          var target = who.value === 'all' ? 'all' : list.value();
          if (target !== 'all' && !target.length) throw new Error('اختر مندوباً واحداً على الأقل');
          return sendJson('/agents/notify', 'POST', { title: title.value.trim(), body: body.value.trim(), type: type.value, target: target });
        }, function (r) { UI.toast('تم إرسال الإشعار' + (r.result && r.result.recipients ? ' إلى ' + r.result.recipients + ' مندوب' : ' لكل المناديب') + '.', 'success'); });
      }).catch(function (e) { UI.toast(e.message, 'error'); });
    }
    /** إيداع فاشل: إضافة أو تعديل (قبل بدء الاسترداد) */
    function fdForm(f, done) {
      meta().then(function (m) {
        var agents = m.users.filter(function (u) { return u.role === 'agent' && (u.is_active || (f && f.agent_id === u.id)); }).map(function (u) { return [u.id, u.name]; });
        var agent = select([['', '— اختر المندوب —']].concat(agents), f ? f.agent_id : '', { id: 'fd-agent' });
        var bank = select([['', '— اختر الحساب البنكي —']].concat(m.banks.map(function (b) { return [b.id, b.name + (b.account_number ? ' — ' + b.account_number : '')]; })), f ? f.bank_account_id : '', { id: 'fd-bank' });
        var amount = input(f ? f.amount : '', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', dir: 'ltr', id: 'fd-amount' });
        var date = input(f ? f.date : m.today, { type: 'date', max: m.today, id: 'fd-date' });
        var time = input(f && f.time ? String(f.time).slice(0, 5) : '', { type: 'time', dir: 'ltr' });
        var accNo = input(f ? f.account_number : '', { dir: 'ltr', maxlength: 60, placeholder: 'يُؤخذ من الحساب البنكي إن تُرك فارغاً' });
        var branch = input(f ? f.branch_name : '', { maxlength: 100 });
        var region = input(f ? f.region : '', { maxlength: 100 });
        formDialog(f ? 'تعديل الإيداع الفاشل' : 'إيداع فاشل جديد', [
          { label: 'المندوب', input: agent, half: true }, { label: 'الحساب البنكي', input: bank, half: true },
          { label: 'المبلغ (' + CUR + ')', input: amount, half: true }, { label: 'التاريخ', input: date, half: true },
          { label: 'الوقت', input: time, half: true }, { label: 'رقم الحساب', input: accNo, half: true },
          { label: 'الفرع / الصراف', input: branch, half: true }, { label: 'المنطقة', input: region, half: true },
        ], f ? 'حفظ' : 'إضافة', function () {
          var body = { agent_id: agent.value, bank_account_id: bank.value, amount: amount.value === '' ? null : Number(amount.value), date: date.value, time: time.value || null,
            account_number: accNo.value.trim() || null, branch_name: branch.value.trim() || null, region: region.value.trim() || null };
          return f ? sendJson('/agents/failed/' + encodeURIComponent(f.id), 'PUT', body) : sendJson('/agents/failed', 'POST', body);
        }, function () { UI.toast(f ? 'تم حفظ التعديل.' : 'تمت إضافة الإيداع الفاشل.', 'success'); done(); }, { wide: true });
      }).catch(function (e) { UI.toast(e.message, 'error'); });
    }
    function fdDelete(f, done) {
      UI.confirm('حذف الإيداع الفاشل', 'يُحذف نهائياً (' + money(f.amount) + ' ' + CUR + ' · ' + (f.agent_name || '') + ' · ' + f.date + '). يُسمح بالحذف فقط إن لم يُسترد منه شيء؛ الإيداعات المستردة تبقى في السجل.', 'حذف', true).then(function (ok) {
        if (!ok) return;
        api('/agents/failed/' + encodeURIComponent(f.id), { method: 'DELETE' })
          .then(function () { UI.toast('تم الحذف.', 'success'); done(); }).catch(function (e) { UI.toast(e.message, 'error'); });
      });
    }

    PAGES['agents-issues'] = function (page, params) {
      var ops = null;
      loadInto(page, function () { return Promise.all([api('/agents/issues'), opsStatus(true)]).then(function (x) { ops = x[1]; return x[0]; }); }, function (r, load) {
        function reload() { params.tab = tab; load(); }
        var fdAdd = ops.can ? el('button', { class: 'btn btn-primary btn-sm', id: 'fd-add', onclick: function () { fdForm(null, function () { tab = 'failed'; reload(); }); } }, [icon('plus', 16), 'إيداع فاشل جديد']) : null;
        page.appendChild(K.pageHead('الإيداعات الفاشلة وطلبات التحويل', 'متابعة الحالات المفتوحة ومعالجتها: تحديث حالة الإيداع الفاشل وقيد الاسترداد، وقبول طلبات العهدة أو رفضها.', [fdAdd]));
        page.appendChild(opsNote(ops));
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
          var untouched = !(f.refund_amount > 0);
          var extra = [];
          if (untouched && f.status !== 'refunded') extra.push(el('button', { class: 'btn btn-ghost btn-sm', 'data-fd-edit': f.id, title: 'تعديل', 'aria-label': 'تعديل الإيداع', onclick: function () { fdForm(f, done); } }, icon('edit', 15)));
          if (untouched && ['pending', 'rejected', 'claimed'].indexOf(f.status) !== -1) extra.push(el('button', { class: 'btn btn-ghost btn-sm', 'data-fd-del': f.id, title: 'حذف', 'aria-label': 'حذف الإيداع', onclick: function () { fdDelete(f, done); } }, icon('trash', 15)));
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
          }).concat(extra));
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
    // ═════════════ المرحلة الخامسة: البيانات الأساسية ═════════════
    function mdNote(r) {
      if (r.can_edit) return el('p', { class: 'ag-note ag-note-op' }, [icon('check', 14), el('span', { text: 'التعديل مفعّل بهوية «' + (r.operator.name || '—') + '» في نظام المناديب' + (r.mode === 'demo' ? ' (وضع تجريبي)' : '') + '. كل تعديل يُسجَّل في سجل التدقيق هنا وهناك.' })]);
      if (!can('manage_agents')) return readOnlyNote();
      if (r.mode !== 'off' && !r.operator) return activationCard();
      var why = r.mode === 'off' ? 'إدارة البيانات الأساسية غير مفعّلة بعد على قاعدة البيانات.'
        : 'حساب الإدارة المربوط بك غير نشط في نظام المناديب.';
      return el('p', { class: 'ag-note' }, [icon('lock', 14), el('span', { text: 'عرض فقط — ' + why })]);
    }
    /** قائمة اختيار متعدد بمربعات (القيود والتعيين) */
    function checks(items, selected, name) {
      var sel = {}; (selected || []).forEach(function (x) { sel[x] = true; });
      var q = input('', { type: 'search', placeholder: 'بحث', 'aria-label': 'بحث في ' + name });
      var box = el('div', { class: 'ag-checks', role: 'group', 'aria-label': name }, items.map(function (it) {
        var cb = el('input', { type: 'checkbox', value: it[0], checked: !!sel[it[0]] });
        return el('label', { class: 'check ag-check', 'data-q': String(it[1]).toLowerCase() }, [cb, el('span', { text: it[1] })]);
      }));
      var count = el('span', { class: 'hint' });
      function upd() { var n = box.querySelectorAll('input:checked').length; count.textContent = n ? n + ' محدد' : 'لا شيء محدد — بلا تقييد'; }
      box.addEventListener('change', upd); upd();
      q.addEventListener('input', function () {
        var f = q.value.trim().toLowerCase();
        Array.prototype.forEach.call(box.children, function (l) { l.hidden = !!f && l.getAttribute('data-q').indexOf(f) === -1; });
      });
      var wrap = el('div', { class: 'ag-checks-wrap' }, [items.length > 8 ? q : null, box, count]);
      wrap.value = function () { return Array.prototype.map.call(box.querySelectorAll('input:checked'), function (c) { return c.value; }); };
      return wrap;
    }
    /** حوار نموذج: fields [{label, input, hint, half}], send() → وعد */
    function formDialog(title, fields, label, send, done, opts) {
      var errBox = el('p', { class: 'full text-danger ag-op-err', role: 'alert' });
      var body = el('div', { class: 'form-grid' }, fields.filter(Boolean).map(function (f) {
        return f.nodeType ? f : el('div', { class: 'field' + (f.half ? '' : ' full') }, [el('label', { class: 'label', text: f.label }), f.input, f.hint ? el('span', { class: 'hint', text: f.hint }) : null]);
      }).concat([errBox]));
      UI.modal({ title: title, body: body, wide: !!(opts && opts.wide), actions: [{ label: 'إلغاء', value: null }, { label: label, class: (opts && opts.danger) ? 'btn-danger' : 'btn-primary', onClick: function () {
        errBox.textContent = '';
        var p; try { p = send(); } catch (e) { errBox.textContent = e.message; return false; }
        return p.then(function (r) { done(r); return true; }).catch(function (e) { errBox.textContent = e.message; return false; });
      } }] });
    }
    function delBtn(kind, row, label, done) {
      return el('button', { class: 'btn btn-ghost btn-sm', title: 'حذف', 'aria-label': 'حذف ' + label, onclick: function () {
        var msg = kind === 'agents' ? 'يُحذف الحساب نهائياً من نظام المناديب فقط إن لم يكن له أي عمليات أو رصيد أو سجل نشاط. إن كان له أثر فأوقفه من «تعديل» ليبقى سجله. لا يمكن التراجع.'
          : 'يُسمح بالحذف فقط إذا لم تكن عليه أي حركة مالية. لا يمكن التراجع.';
        UI.confirm('حذف «' + label + '»', msg, 'حذف', true).then(function (ok) {
          if (!ok) return;
          api('/agents/md/' + kind + '/' + encodeURIComponent(row.id), { method: 'DELETE' })
            .then(function () { UI.toast('تم الحذف.', 'success'); done(); }).catch(function (e) { UI.toast(e.message, 'error'); });
        });
      } }, icon('trash', 15));
    }
    function editBtn(onclick, label) { return el('button', { class: 'btn btn-ghost btn-sm', title: 'تعديل', 'aria-label': 'تعديل ' + label, onclick: onclick }, icon('edit', 15)); }
    function stBtn(kind, id, label) {
      return el('button', { class: 'btn btn-ghost btn-sm ag-st-btn', title: 'كشف الحساب', 'aria-label': 'كشف ' + label, onclick: function () { K.go('agents-statements', { kind: kind, id: id }); } }, [icon('file', 13), 'كشف']);
    }
    function sendJson(url, method, body) { return api(url, { method: method, body: body }); }

    PAGES['agents-master'] = function (page, params) {
      loadInto(page, '/agents/md', function (r, load) {
        var tab = ['agents', 'banks', 'companies', 'debtors', 'expenses'].indexOf(params.tab) !== -1 ? params.tab : 'agents';
        function reload() { params.tab = tab; metaCache = null; load(); }
        var addBtn = el('button', { class: 'btn btn-primary btn-sm', id: 'md-add', hidden: !r.can_edit }, [icon('plus', 16), el('span')]);
        page.appendChild(K.pageHead('البيانات الأساسية', 'حسابات المناديب والبنوك والشركات والمدينين وأنواع المصروفات في نظام المناديب. التعديل يكتب مباشرة في النظام، وبيانات بطاقات البنوك لا تُعرض ولا تُعدّل هنا.', [addBtn]));
        page.appendChild(mdNote(r));
        var tabs = el('div', { class: 'status-tabs', role: 'tablist' });
        var q = input('', { type: 'search', placeholder: 'بحث بالاسم أو الرقم', 'aria-label': 'بحث' });
        var holder = el('div');
        page.appendChild(el('div', { class: 'ag-tabbar' }, [tabs, el('div', { class: 'search' }, [icon('search', 16), q])]));
        page.appendChild(holder);
        var compOpts = r.companies.map(function (c) { return [c.id, c.name]; });
        var bankOpts = r.banks.map(function (b) { return [b.id, b.name + (b.account_number ? ' — ' + b.account_number : '')]; });
        var agentOpts = r.agents.filter(function (a) { return a.is_active; }).map(function (a) { return [a.id, a.name]; });
        var LABELS = { agents: ['المناديب', r.agents.length, 'مندوب جديد'], banks: ['البنوك', r.banks.length, 'حساب بنكي'], companies: ['الشركات', r.companies.length, 'شركة'],
          debtors: ['المديونون', r.debtors.length, 'عميل مدين'], expenses: ['أنواع المصروفات', r.expenses.length, 'نوع مصروف'] };
        function match(s) { var f = q.value.trim().toLowerCase(); return !f || String(s).toLowerCase().indexOf(f) !== -1; }

        function agentForm(a) {
          var name = input(a ? a.name : '', { maxlength: 80, required: true });
          var fields = [{ label: 'اسم المندوب', input: name }];
          var user, open, emp, active;
          if (!a) {
            user = input('', { type: 'email', dir: 'ltr', maxlength: 120, placeholder: 'اختياري' });
            open = input('', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', dir: 'ltr', placeholder: '0' });
            emp = select([['', '— لاحقاً —']].concat(r.employees.filter(function (e) { return e.is_active; }).map(function (e) { return [String(e.id), e.full_name + ' (#' + e.employee_number + ')']; })), '');
            fields.push({ label: 'اسم الدخول (بريد)', input: user, hint: 'للسجل فقط — المندوب يعمل من بوابة الموظف ولا يدخل التطبيق القديم. يُولَّد تلقائياً إن تُرك فارغاً.', half: true },
              { label: 'الرصيد الافتتاحي (' + CUR + ')', input: open, hint: 'عهدة نقدية يبدأ بها (قيد مقابل رأس المال الافتتاحي).', half: true },
              { label: 'الملف الوظيفي', input: emp, hint: 'يظهر له تبويب «المندوب» في بوابة الموظف بعد الربط.' });
          } else {
            active = el('input', { type: 'checkbox', checked: a.is_active, id: 'md-active' });
            fields.push(el('label', { class: 'check full', for: 'md-active' }, [active, el('span', { text: 'الحساب نشط (الإيقاف يمنعه من تسجيل أي عملية)' })]));
          }
          var lc = checks(compOpts, a && a.allowed_companies, 'الشركات المسموحة');
          var lb = checks(bankOpts, a && a.allowed_banks, 'البنوك المسموحة');
          var lu = checks(agentOpts.filter(function (o) { return !a || o[0] !== a.id; }), a && a.allowed_users, 'الزملاء المسموحون');
          fields.push({ label: 'الشركات المسموحة', input: lc, half: true }, { label: 'البنوك المسموحة', input: lb, half: true },
            { label: 'الزملاء المسموح التسليم لهم', input: lu, hint: 'القوائم الفارغة تعني بلا تقييد، كما في التطبيق القديم.' });
          formDialog(a ? 'تعديل حساب المندوب' : 'حساب مندوب جديد', fields, a ? 'حفظ' : 'إنشاء الحساب', function () {
            var body = { display_name: name.value.trim(), allowed_companies: lc.value(), allowed_banks: lb.value(), allowed_users: lu.value() };
            if (!a) { body.username = user.value.trim() || null; body.opening_balance = open.value === '' ? 0 : Number(open.value); body.employee_id = emp.value ? Number(emp.value) : null; } else body.is_active = active.checked;
            return a ? sendJson('/agents/md/agents/' + encodeURIComponent(a.id), 'PUT', body) : sendJson('/agents/md/agents', 'POST', body);
          }, function (res) {
            UI.toast(a ? 'تم حفظ التعديلات.' : 'تم إنشاء الحساب ' + (res.result.account_number || '') + '.', 'success'); reload();
          }, { wide: true });
        }
        function bankForm(b) {
          var name = input(b ? b.name : '', { maxlength: 100 });
          var num = input(b ? b.account_number : '', { dir: 'ltr', maxlength: 60 });
          var comp = select([['', '— بدون شركة —']].concat(compOpts), b ? b.company_id || '' : '');
          var ceil = input(b ? b.ceiling : '', { type: 'number', min: '1', step: '0.01', inputmode: 'decimal', dir: 'ltr' });
          var reset = input(b ? b.reset_time : '00:00', { type: 'time', dir: 'ltr' });
          formDialog(b ? 'تعديل الحساب البنكي' : 'حساب بنكي جديد', [
            { label: 'اسم الحساب', input: name }, { label: 'رقم الحساب / الآيبان', input: num, half: true }, { label: 'الشركة', input: comp, half: true, hint: 'الإيداع والسحب يُقيَّدان على هذه الشركة.' },
            { label: 'السقف اليومي (' + CUR + ')', input: ceil, half: true }, { label: 'وقت تصفير السقف', input: reset, half: true },
            el('p', { class: 'full hint' }, [icon('lock', 13), ' بيانات البطاقة (الرقم والرمز السري) لا تُعرض ولا تُعدّل من هنا وتبقى كما هي.']),
          ], 'حفظ', function () {
            var body = { name: name.value.trim(), account_number: num.value.trim() || null, company_id: comp.value || null, financial_ceiling: ceil.value === '' ? null : Number(ceil.value), reset_time: reset.value || '00:00' };
            return b ? sendJson('/agents/md/banks/' + encodeURIComponent(b.id), 'PUT', body) : sendJson('/agents/md/banks', 'POST', body);
          }, function () { UI.toast('تم الحفظ.', 'success'); reload(); });
        }
        function companyForm(c) {
          var name = input(c ? c.name : '', { maxlength: 100 });
          formDialog(c ? 'تعديل الشركة' : 'شركة جديدة', [{ label: 'اسم الشركة', input: name, hint: c ? null : 'يُولَّد رقم الحساب تلقائياً (COM…).' }], 'حفظ', function () {
            return c ? sendJson('/agents/md/companies/' + encodeURIComponent(c.id), 'PUT', { name: name.value.trim() }) : sendJson('/agents/md/companies', 'POST', { name: name.value.trim() });
          }, function () { UI.toast('تم الحفظ.', 'success'); reload(); });
        }
        function debtorForm(d) {
          var name = input(d ? d.name : '', { maxlength: 120 });
          var debt = input(d ? d.debt_amount : '', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', dir: 'ltr' });
          var region = input(d ? d.region : '', { maxlength: 60 });
          var phone = input(d ? d.phone : '', { type: 'tel', dir: 'ltr', maxlength: 30 });
          var wa = input(d ? d.whatsapp : '', { type: 'tel', dir: 'ltr', maxlength: 30 });
          var ag = checks(agentOpts, d && d.assigned_agents, 'المناديب المكلّفون');
          formDialog(d ? 'تعديل العميل المدين' : 'عميل مدين جديد', [
            { label: 'الاسم', input: name }, { label: 'مبلغ الدين (' + CUR + ')', input: debt, half: true, hint: d ? 'تعديل المبلغ لا يُنشئ قيداً (كما في التطبيق القديم)، ويُشعر المناديب مرة واحدة يومياً.' : null },
            { label: 'المنطقة', input: region, half: true }, { label: 'الجوال', input: phone, half: true }, { label: 'واتساب', input: wa, half: true },
            { label: 'المناديب المكلّفون بالتحصيل', input: ag, hint: 'يصل إشعار لكل مندوب يُضاف حديثاً.' },
          ], 'حفظ', function () {
            var body = { name: name.value.trim(), debt_amount: debt.value === '' ? 0 : Number(debt.value), region: region.value.trim() || null, phone: phone.value.trim() || null, whatsapp: wa.value.trim() || null, assigned_agents: ag.value() };
            return d ? sendJson('/agents/md/debtors/' + encodeURIComponent(d.id), 'PUT', body) : sendJson('/agents/md/debtors', 'POST', body);
          }, function (res) { UI.toast('تم الحفظ' + (res.result && res.result.notified ? ' وأُشعر ' + res.result.notified + ' مندوب' : '') + '.', 'success'); reload(); }, { wide: true });
        }
        function expenseForm() {
          var name = input('', { maxlength: 60 });
          formDialog('نوع مصروف جديد', [{ label: 'اسم نوع المصروف', input: name, hint: 'يُنشأ له حساب في الدليل (EXP_…) يمكن استخدامه في القيود.' }], 'إضافة', function () {
            return sendJson('/agents/md/expenses', 'POST', { name: name.value.trim() });
          }, function () { UI.toast('تمت الإضافة.', 'success'); reload(); });
        }
        var FORMS = { agents: agentForm, banks: bankForm, companies: companyForm, debtors: debtorForm, expenses: expenseForm };
        addBtn.onclick = function () { FORMS[tab](null); };

        function acts(cells, row, kind, label, form, more) {
          if (!r.can_edit) return cells;
          return cells.concat([el('td', null, el('div', { class: 'ag-actions' }, [editBtn(function () { form(row); }, label)].concat(more || []).concat([kind ? delBtn(kind, row, label, reload) : null])))]);
        }
        var isSysAdmin = !!(r.operator && r.operator.role === 'admin');
        /** كلمة مرور المندوب في التطبيق القديم — للمدير فقط، كما في التطبيق القديم */
        function pwBtn(a) {
          if (!isSysAdmin || !a.username || /@agents\.hudhaifa\.local$/.test(a.username)) return null;
          return el('button', { class: 'btn btn-ghost btn-sm', title: 'كلمة مرور التطبيق القديم', 'aria-label': 'كلمة مرور ' + a.name, 'data-pw': a.id, onclick: function () {
            var p1 = input('', { type: 'password', autocomplete: 'new-password', dir: 'ltr', minlength: 8, maxlength: 72 });
            var p2 = input('', { type: 'password', autocomplete: 'new-password', dir: 'ltr', minlength: 8, maxlength: 72 });
            formDialog('كلمة مرور «' + a.name + '» في التطبيق القديم', [{ label: 'كلمة المرور الجديدة', input: p1, hint: '8 أحرف على الأقل، حروف وأرقام. لا تُحفظ ولا تُعرض في أي سجل.' }, { label: 'تأكيدها', input: p2 }],
              'تغيير', function () {
                if (p1.value !== p2.value) throw new Error('كلمتا المرور غير متطابقتين');
                return sendJson('/agents/md/agents/' + encodeURIComponent(a.id) + '/password', 'POST', { password: p1.value, password_confirm: p2.value });
              }, function () { UI.toast('تم تغيير كلمة المرور. أبلغ المندوب بها بطريقة آمنة.', 'success'); });
          } }, icon('key', 15));
        }
        function expenseRename(x) {
          var name = input(x.name, { maxlength: 60 });
          formDialog('تعديل نوع المصروف', [{ label: 'الاسم', input: name, hint: 'رمز الحساب (' + x.account_id + ') لا يتغير، فتبقى القيود السابقة كما هي.' }], 'حفظ', function () {
            return sendJson('/agents/md/expenses/' + encodeURIComponent(x.id), 'PUT', { name: name.value.trim() });
          }, function () { UI.toast('تم الحفظ.', 'success'); reload(); });
        }
        function draw() {
          clear(tabs); clear(holder);
          Object.keys(LABELS).forEach(function (k) {
            tabs.appendChild(el('button', { class: 'tab' + (tab === k ? ' active' : ''), role: 'tab', 'aria-selected': tab === k ? 'true' : 'false', 'data-tab': k, onclick: function () { tab = k; draw(); } },
              [LABELS[k][0], el('span', { class: 'count', text: String(LABELS[k][1]) })]));
          });
          addBtn.lastChild.textContent = LABELS[tab][2];
          var h, rows;
          if (tab === 'agents') {
            h = ['المندوب', 'رقم الحساب', 'الملف الوظيفي', 'العهدة', 'القيود', 'الحالة'];
            rows = r.agents.filter(function (a) { return match([a.name, a.account_number, a.username].join(' ')); }).map(function (a) {
              var lim = [a.allowed_companies.length ? a.allowed_companies.length + ' شركة' : '', a.allowed_banks.length ? a.allowed_banks.length + ' بنك' : '', a.allowed_users.length ? a.allowed_users.length + ' زميل' : ''].filter(Boolean).join(' · ');
              return el('tr', null, acts([el('td', null, [el('strong', { text: a.name }), el('div', { class: 'subtle', dir: 'ltr', text: a.username || '' })]),
                el('td', { class: 'num', dir: 'ltr', text: a.account_number || '—' }), el('td', null, a.employee ? empChip({ employee: a.employee }) : el('span', { class: 'subtle', text: 'غير مربوط' })),
                el('td', null, signed(a.balance)), el('td', { text: lim || 'بلا تقييد' }), el('td', null, stBadge(a.is_active ? 'badge-success' : 'badge-danger', a.is_active ? 'نشط' : 'موقوف'))], a, isSysAdmin ? 'agents' : null, a.name, agentForm, [pwBtn(a)]));
            });
          } else if (tab === 'banks') {
            h = ['الحساب', 'الشركة', 'السقف اليومي', 'التصفير', 'الرصيد'];
            rows = r.banks.filter(function (b) { return match([b.name, b.account_number, b.company_name].join(' ')); }).map(function (b) {
              return el('tr', null, acts([el('td', null, [el('strong', { text: b.name }), stBtn('bank', b.id, b.name), el('div', { class: 'subtle', dir: 'ltr', text: [b.account_number, b.card_last4 ? '•••• ' + b.card_last4 : ''].filter(Boolean).join('  ') })]),
                el('td', { text: b.company_name || '—' }), el('td', null, amt(b.ceiling)), el('td', { class: 'num', dir: 'ltr', text: b.reset_time }), el('td', null, signed(b.balance))], b, 'banks', b.name, bankForm));
            });
          } else if (tab === 'companies') {
            h = ['الشركة', 'رقم الحساب', 'الحسابات البنكية', 'الرصيد'];
            rows = r.companies.filter(function (c) { return match([c.name, c.account_number].join(' ')); }).map(function (c) {
              return el('tr', null, acts([el('td', null, [el('strong', { text: c.name }), stBtn('company', c.id, c.name)]), el('td', { class: 'num', dir: 'ltr', text: c.account_number || '—' }),
                el('td', { class: 'num', text: String(c.banks) }), el('td', null, signed(c.balance))], c, 'companies', c.name, companyForm));
            });
          } else if (tab === 'debtors') {
            h = ['المدين', 'المنطقة', 'الجوال', 'المديونية', 'المناديب'];
            rows = r.debtors.filter(function (d) { return match([d.name, d.region, d.phone].join(' ')); }).map(function (d) {
              return el('tr', null, acts([el('td', null, el('strong', { text: d.name })), el('td', { text: d.region || '—' }), el('td', { class: 'num', dir: 'ltr', text: d.phone || '—' }),
                el('td', null, signed(d.debt_amount)), el('td', { text: d.agent_names.join('، ') || '—' })], d, 'debtors', d.name, debtorForm));
            });
          } else {
            h = ['نوع المصروف', 'رمز الحساب', 'الرصيد'];
            rows = r.expenses.filter(function (x) { return match([x.name, x.code].join(' ')); }).map(function (x) {
              var cells = [el('td', null, el('strong', { text: x.name })), el('td', { class: 'num', dir: 'ltr', text: x.account_id }), el('td', null, signed(x.balance))];
              if (r.can_edit) cells.push(el('td', null, el('div', { class: 'ag-actions' }, [editBtn(function () { expenseRename(x); }, x.name), delBtn('expenses', x, x.name, reload)])));
              return el('tr', null, cells);
            });
          }
          if (r.can_edit) h = h.concat(['']);
          holder.appendChild(el('div', { class: 'card' }, rows.length ? table(h, rows, { main: 0 }) : K.emptyState(q.value ? 'لا نتائج' : 'لا توجد بيانات بعد', null, q.value ? 'search' : 'database')));
        }
        q.addEventListener('input', UI.debounce(draw, 200));
        draw();
      });
    };

    // ═════════════ القيود اليدوية والإقفال اليومي ═════════════
    PAGES['agents-journal'] = function (page) {
      loadInto(page, '/agents/journal', function (r, load) {
        var arch = can('export_agents') ? el('button', { class: 'btn btn-secondary btn-sm', onclick: archiveDialog }, [icon('download', 16), 'أرشيف فترة (Excel)']) : null;
        page.appendChild(K.pageHead('القيود والإقفال اليومي', 'ترحيل قيود محاسبية يدوية متوازنة على حسابات نظام المناديب، والإقفال اليومي (لقطة للأرصدة لا تحذف شيئاً). بعد الإقفال لا يُقبل قيد يدوي بتاريخ ذلك اليوم أو قبله.', [arch]));
        var why = r.mode === 'off' ? 'غير مفعّل بعد على قاعدة البيانات.' : !r.operator ? 'حسابك غير مربوط بحساب إدارة في نظام المناديب — اطلب من المالك ربطه من «مشغّلو العمليات».' : !r.ready ? 'حساب الإدارة المربوط بك غير نشط.' : '';
        page.appendChild(r.can_post ? el('p', { class: 'ag-note ag-note-op' }, [icon('check', 14), el('span', { text: 'الترحيل بهوية «' + r.operator.name + '»' + (r.mode === 'demo' ? ' (وضع تجريبي)' : '') + (r.can_close ? '' : ' — الإقفال اليومي متاح لحساب «مدير النظام» فقط.') })])
          : (r.mode !== 'off' && !r.operator ? activationCard() : el('p', { class: 'ag-note' }, [icon('lock', 14), el('span', { text: 'عرض فقط — ' + why })])));
        var accById = {}; r.accounts.forEach(function (a) { accById[a.account_id] = a; });

        // ── نموذج القيد ──
        var key = uuid();
        var dateIn = input(r.today, { type: 'date', max: r.today, min: r.last_closed ? next(r.last_closed) : null, 'aria-label': 'تاريخ القيد', id: 'jr-date' });
        var desc = input('', { maxlength: 300, placeholder: 'بيان القيد (مثال: تسوية عهدة)', 'aria-label': 'البيان', id: 'jr-desc' });
        var linesBox = el('div', { class: 'jr-lines' });
        var indicator = el('div', { class: 'jr-balance', role: 'status' });
        var err = el('p', { class: 'text-danger ag-op-err', role: 'alert' });
        function next(d) { return new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10); }
        function accSelect() {
          var s = el('select', { class: 'select jr-acc', 'aria-label': 'الحساب' }, [el('option', { value: '', text: '— اختر الحساب —' })]);
          var groups = {};
          r.accounts.forEach(function (a) {
            if (!groups[a.group]) { groups[a.group] = el('optgroup', { label: a.group_label }); s.appendChild(groups[a.group]); }
            groups[a.group].appendChild(el('option', { value: a.account_id, text: a.name + ' (' + money(a.balance) + ')' }));
          });
          return s;
        }
        function addLine() {
          var dr = input('', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', dir: 'ltr', placeholder: 'مدين', class: 'input jr-dr', 'aria-label': 'مدين' });
          var cr = input('', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', dir: 'ltr', placeholder: 'دائن', class: 'input jr-cr', 'aria-label': 'دائن' });
          var row = el('div', { class: 'jr-line' }, [accSelect(), dr, cr, el('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': 'حذف السطر', onclick: function () { if (linesBox.children.length > 2) { row.remove(); bal(); } } }, icon('x', 15))]);
          dr.addEventListener('input', function () { if (dr.value) cr.value = ''; bal(); });
          cr.addEventListener('input', function () { if (cr.value) dr.value = ''; bal(); });
          linesBox.appendChild(row);
        }
        function lines() {
          return Array.prototype.map.call(linesBox.children, function (row) {
            return { account_id: row.querySelector('.jr-acc').value, debit: Number(row.querySelector('.jr-dr').value) || 0, credit: Number(row.querySelector('.jr-cr').value) || 0 };
          }).filter(function (l) { return l.account_id; });
        }
        function bal() {
          var d = 0, c = 0; lines().forEach(function (l) { d += l.debit; c += l.credit; });
          var diff = Math.round((d - c) * 100) / 100;
          indicator.className = 'jr-balance ' + (d > 0 && !diff ? 'is-ok' : 'is-bad');
          indicator.textContent = d > 0 && !diff ? 'القيد متوازن — ' + money(d) + ' ' + CUR : 'المدين ' + money(d) + ' · الدائن ' + money(c) + (diff ? ' · الفرق ' + money(Math.abs(diff)) : '');
        }
        addLine(); addLine(); bal();
        var postBtn = el('button', { class: 'btn btn-primary', id: 'jr-post', disabled: !r.can_post, onclick: function () {
          err.textContent = '';
          var ls = lines();
          var body = { key: key, date: dateIn.value || r.today, description: desc.value.trim() || null, lines: ls };
          var preview = ls.map(function (l) { return (accById[l.account_id] ? accById[l.account_id].name : l.account_id) + ': ' + (l.debit ? 'مدين ' + money(l.debit) : 'دائن ' + money(l.credit)); });
          if (ls.length < 2) { err.textContent = 'القيد يجب أن يحتوي سطرين على الأقل'; return; }
          UI.confirm('ترحيل القيد بتاريخ ' + body.date, el('div', { class: 'jr-preview' }, preview.map(function (t) { return el('p', { text: t }); })
            .concat([el('p', { class: 'hint', text: 'لا يمكن حذف القيد بعد ترحيله؛ يُعكس فقط من سجل العمليات.' })])), 'ترحيل').then(function (ok) {
            if (!ok) return;
            UI.setBusy(postBtn, true);
            api('/agents/journal', { method: 'POST', body: body }).then(function (res) {
              UI.toast(res.result.duplicate ? 'هذا القيد مُرحَّل مسبقاً.' : 'تم ترحيل القيد (سند ' + res.result.voucher + ').', 'success'); load();
            }).catch(function (e) { err.textContent = e.message; UI.setBusy(postBtn, false); });
          });
        } }, [icon('check', 16), 'ترحيل القيد']);
        page.appendChild(K.panel('قيد محاسبي جديد', 'أضف سطرين أو أكثر؛ يجب أن يتساوى مجموع المدين مع مجموع الدائن. المدين يزيد رصيد الحساب (عليكم) والدائن ينقصه (لكم).', el('div', { class: 'jr-form' }, [
          el('div', { class: 'form-grid' }, [el('div', { class: 'field' }, [el('label', { class: 'label', for: 'jr-date', text: 'التاريخ' }), dateIn]), el('div', { class: 'field' }, [el('label', { class: 'label', for: 'jr-desc', text: 'البيان' }), desc])]),
          el('div', { class: 'jr-head', 'aria-hidden': 'true' }, [el('span', { text: 'الحساب' }), el('span', { text: 'مدين' }), el('span', { text: 'دائن' }), el('span')]),
          linesBox,
          el('div', { class: 'jr-foot' }, [el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: function () { addLine(); } }, [icon('plus', 15), 'سطر']), indicator]),
          err, el('div', { class: 'jr-submit' }, postBtn),
        ])));

        // ── آخر القيود ──
        var jrows = r.journals.map(function (j) {
          return el('tr', null, [el('td', { class: 'num', text: j.date }), el('td', { class: 'num', dir: 'ltr', text: j.voucher || '—' }),
            el('td', null, [el('div', { text: j.details || '' }), el('div', { class: 'subtle' }, j.lines.map(function (l) { return el('div', { class: 'jr-l' }, [el('span', { text: l.name }), ' ', amt(l.debit || l.credit, l.debit ? 'is-pos' : 'is-neg'), el('span', { class: 'subtle', text: l.debit ? ' مدين' : ' دائن' })]); }))]),
            el('td', null, amt(j.amount)), el('td', { text: j.executed_by_name || '—' }), el('td', null, j.is_reversed ? stBadge('badge-danger', 'معكوس') : stBadge('badge-success', 'مُرحَّل'))]);
        });
        page.appendChild(K.panel('آخر القيود اليدوية', 'عكس القيد يتم من «سجل العمليات» بقيد معاكس.', jrows.length ? table(['التاريخ', 'السند', 'البيان والسطور', 'المبلغ', 'بواسطة', 'الحالة'], jrows, { main: 2 }) : K.emptyState('لا توجد قيود يدوية بعد', null, 'list')));

        // ── الإقفال اليومي ──
        var closeBtn = r.can_close ? el('button', { class: 'btn btn-secondary btn-sm', id: 'jr-close', onclick: closeDialog }, [icon('lock', 15), 'إقفال يوم']) : null;
        var crows = r.closings.map(function (c) {
          return el('tr', null, [el('td', { class: 'num', text: c.date }), el('td', { class: 'num', text: dtm(c.created_at) }), el('td', { class: 'num', text: String(c.accounts) }),
            el('td', null, signed(c.agents_cash)), el('td', null, signed(c.companies)), el('td', null, signed(c.debtors))]);
        });
        page.appendChild(K.panel('الإقفال اليومي', r.last_closed ? 'آخر يوم مُقفل: ' + r.last_closed : 'لم يُقفل أي يوم بعد.', el('div', null, [
          closeBtn ? el('div', { class: 'ag-actions jr-close-bar' }, closeBtn) : null,
          crows.length ? table(['اليوم', 'وقت الإقفال', 'الحسابات', 'نقد لدى المناديب', 'أرصدة الشركات', 'المديونيات'], crows, { main: 0 }) : K.emptyState('لا يوجد سجل إقفال', null, 'lock'),
        ])));

        function closeDialog() {
          var d = new Date(Date.parse(r.today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
          var dIn = input(d, { type: 'date', max: r.today, dir: 'ltr' });
          var conf = input('', { dir: 'ltr', placeholder: 'YYYY-MM-DD', 'aria-label': 'تأكيد التاريخ', id: 'jr-confirm' });
          formDialog('إقفال يوم', [
            { label: 'اليوم المراد إقفاله', input: dIn, half: true }, { label: 'اكتب التاريخ نفسه للتأكيد', input: conf, half: true },
            el('p', { class: 'full hint', text: 'يحفظ لقطة لكل الأرصدة في نهاية اليوم كما في التطبيق القديم، ولا يحذف أي عملية. لا يمكن إلغاء الإقفال، ولن يُقبل بعده قيد يدوي بتاريخ ذلك اليوم أو قبله.' }),
          ], 'إقفال', function () {
            if (!dIn.value || conf.value.trim() !== dIn.value) throw new Error('اكتب تاريخ اليوم المراد إقفاله للتأكيد');
            return api('/agents/close', { method: 'POST', body: { date: dIn.value, confirm: conf.value.trim() } });
          }, function () { UI.toast('تم إقفال اليوم.', 'success'); load(); }, { danger: true });
        }
        function archiveDialog() {
          var to = input(r.today, { type: 'date', dir: 'ltr' });
          var from = input(new Date(Date.parse(r.today + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10), { type: 'date', dir: 'ltr' });
          formDialog('أرشيف فترة', [{ label: 'من', input: from, half: true }, { label: 'إلى', input: to, half: true },
            el('p', { class: 'full hint', text: 'ملف Excel بثلاث أوراق: العمليات، القيود، والأرصدة الحالية. الحد الأقصى سنة.' })], 'تنزيل', function () {
            if (!from.value || !to.value || from.value > to.value) return Promise.reject(new Error('الفترة غير صحيحة'));
            window.location.href = '/api/admin/agents/archive.xlsx?from=' + from.value + '&to=' + to.value;
            return Promise.resolve({});
          }, function () {});
        }
      });
    };

  };
})();
