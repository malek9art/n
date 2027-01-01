/* مساحة الموارد البشرية في لوحة التحكم: لوحة، ملفات الموظفين، العقود، الإشعارات، قالب العقد. */
(function () {
  'use strict';
  window.AdminHR = function (K) {
    var el = K.el, icon = K.icon, clear = K.clear, fmt = K.fmt, fmtDate = K.fmtDate, api = K.api, can = K.can, PAGES = K.PAGES;
    var MAX_DOC = 3 * 1024 * 1024;
    var META = null;
    function meta(force) {
      if (META && !force) return Promise.resolve(META);
      return api('/hr/meta').then(function (m) { META = m; return m; });
    }
    var CST = { draft: ['مسودة', 'badge-warning'], active: ['ساري', 'badge-success'], ended: ['منتهٍ', 'badge'], terminated: ['مُنهى', 'badge-danger'] };
    var SEV = { danger: 'badge-danger', warning: 'badge-warning', info: 'badge-info', muted: 'badge' };
    var ALERT_LABEL = { contract_end: 'انتهاء عقد', probation_end: 'نهاية التجربة', id_expiry: 'انتهاء هوية', doc_expiry: 'انتهاء مستند', no_contract: 'بلا عقد' };
    var nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
    function money(v, cur) { return v == null ? '—' : nf.format(v) + (cur ? ' ' + cur : ''); }
    function field(label, input, opts) { opts = opts || {}; return el('div', { class: 'field' + (opts.full ? ' full' : '') }, [el('label', { class: 'label', text: label }), input, opts.hint ? el('span', { class: 'hint', text: opts.hint }) : null]); }
    function input(v, attrs) { return el('input', Object.assign({ class: 'input', value: v == null ? '' : String(v) }, attrs || {})); }
    function select(options, v, attrs) {
      var s = el('select', Object.assign({ class: 'select' }, attrs || {}), options.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      s.value = v == null ? '' : String(v);
      return s;
    }
    function pairs(obj) { return Object.keys(obj).map(function (k) { return [k, obj[k]]; }); }
    function toast(e) { UI.toast(e.message || e, 'error'); }
    function readFile(file) {
      return new Promise(function (res, rej) {
        if (file.size > MAX_DOC) return rej(new Error('حجم الملف يتجاوز 3 ميجابايت.'));
        var r = new FileReader();
        r.onload = function () { res({ name: file.name, data: String(r.result) }); };
        r.onerror = function () { rej(new Error('تعذّرت قراءة الملف.')); };
        r.readAsDataURL(file);
      });
    }
    function contractUrl(id, download) { return '/contract.html?id=' + id + (download ? '&download=1' : ''); }
    function copyText(t) {
      return (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject(new Error('x'))).then(function () { UI.toast('تم النسخ.', 'success'); }).catch(function () { window.prompt('انسخ:', t); });
    }
    function waNumber(p) { return window.AccountDef && AccountDef.waNumber ? AccountDef.waNumber(p) : String(p || '').replace(/\D/g, ''); }

    // ═════════════ لوحة الموارد البشرية ═════════════
    PAGES['hr-home'] = function (page) {
      api('/hr/overview').then(function (o) {
        clear(page);
        var actions = [];
        if (can('manage_hr')) {
          actions.push(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { employeeCreateDialog(function (id) { openEmployee(id); }); } }, [icon('plus', 16), 'موظف جديد']));
          actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { contractDialog(null, null, function (c) { K.go('hr-contracts'); setTimeout(function () { contractActions(c); }, 300); }); } }, [icon('signature', 16), 'عقد جديد']));
        }
        if (can('manage_portal')) actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { K.go('hr-notify'); } }, [icon('bell', 16), 'إرسال إشعار']));
        page.appendChild(K.pageHead('لوحة الموارد البشرية', 'ملخص الموظفين والعقود، والتنبيهات التي تحتاج إجراءً خلال 30 يوماً.', actions));
        var pct = o.employees ? Math.round(o.portal_activated / o.employees * 100) : 0;
        page.appendChild(el('div', { class: 'kpis kpis-5' }, [
          (function () {
            var rq = o.requests || { pending: 0, in_review: 0 };
            var k = K.kpi('طلبات الموظفين الجديدة', 'list', fmt(rq.pending), null, rq.in_review ? rq.in_review + ' قيد المراجعة' : 'لا طلبات قيد المراجعة');
            k.classList.add('hr-req-kpi'); k.setAttribute('role', 'link'); k.tabIndex = 0;
            k.addEventListener('click', function () { K.go('hr-requests'); });
            k.addEventListener('keydown', function (e) { if (e.key === 'Enter') K.go('hr-requests'); });
            return k;
          })(),
          K.kpi('الموظفون النشطون', 'users', fmt(o.employees)),
          K.kpi('العقود السارية', 'signature', fmt(o.active_contracts), null, o.draft_contracts ? o.draft_contracts + ' مسودة بانتظار الاعتماد' : 'لا توجد مسودات'),
          K.kpi('مفعّلون في البوابة', 'user', fmt(o.portal_activated), '/ ' + fmt(o.employees), o.portal_accounts - o.portal_activated > 0 ? (o.portal_accounts - o.portal_activated) + ' لم يغيّروا كلمة المرور المؤقتة' : null, pct),
          K.kpi('إشعارات الجوال مفعّلة', 'bell', fmt(o.push_devices), 'موظف'),
        ]));
        var c = o.counts || {};
        var chips = el('div', { class: 'chips hr-chips' }, ['contract_end', 'probation_end', 'id_expiry', 'doc_expiry', 'no_contract'].map(function (k) {
          return el('span', { class: 'badge ' + (c[k] ? (k === 'no_contract' ? 'badge' : 'badge-warning') : 'badge-success') }, ALERT_LABEL[k] + ': ' + (c[k] || 0));
        }));
        var list = el('div', { class: 'hr-alerts' });
        if (!o.alerts.length) list.appendChild(K.emptyState('لا توجد تنبيهات', 'كل العقود والهويات والمستندات سارية خلال الثلاثين يوماً القادمة.', 'check'));
        function alertRow(a) {
          return el('button', { type: 'button', class: 'hr-alert', onclick: function () { openEmployee(a.employee_id, null, a.type === 'doc_expiry' ? 'docs' : a.type === 'id_expiry' ? 'profile' : 'contracts'); } }, [
            el('span', { class: 'badge badge-dot ' + SEV[a.severity], text: ALERT_LABEL[a.type] }),
            el('span', { class: 'txt', text: a.text }),
            a.date ? el('span', { class: 'subtle num', text: fmtDate(a.date) }) : null,
          ]);
        }
        // تنبيهات «بلا عقد» قد تكون كثيرة: نعرض أول 5 ونطوي الباقي
        var urgent = o.alerts.filter(function (a) { return a.type !== 'no_contract'; });
        var noContract = o.alerts.filter(function (a) { return a.type === 'no_contract'; });
        urgent.forEach(function (a) { list.appendChild(alertRow(a)); });
        var LIMIT = 5;
        noContract.slice(0, LIMIT).forEach(function (a) { list.appendChild(alertRow(a)); });
        if (noContract.length > LIMIT) {
          var rest = el('div', { class: 'hr-alerts', hidden: true }, noContract.slice(LIMIT).map(alertRow));
          var more = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'عرض ' + (noContract.length - LIMIT) + ' موظفاً آخر بلا عقد', onclick: function () { rest.hidden = false; more.remove(); } });
          list.appendChild(rest);
          list.appendChild(more);
        }
        page.appendChild(K.panel('التنبيهات', 'انقر على أي تنبيه لفتح ملف الموظف.', el('div', null, [chips, list])));
      }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, K.route)); });
    };

    // ═════════════ ملفات الموظفين ═════════════
    function portalBadge(r) {
      if (!r.has_account) return el('span', { class: 'subtle', text: 'بلا حساب' });
      if (!r.account_enabled) return el('span', { class: 'badge', text: 'موقوف' });
      if (r.must_change) return el('span', { class: 'badge badge-warning', text: 'لم يفعّل بعد' });
      return el('span', { class: 'badge badge-success', text: 'مفعّل' + (r.devices ? ' · 🔔' : '') });
    }
    PAGES['hr-employees'] = function (page, params) {
      function load() {
        api('/hr/employees').then(function (r) { draw(r.items); }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(items) {
        clear(page);
        var actions = can('manage_hr') ? [el('button', { class: 'btn btn-primary btn-sm', onclick: function () { employeeCreateDialog(function (id) { load(); openEmployee(id, load); }); } }, [icon('plus', 16), 'موظف جديد'])] : [];
        var active = items.filter(function (i) { return i.is_active; });
        var noAcc = active.filter(function (i) { return !i.has_account; });
        if (can('manage_portal')) actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { portalAccounts(null, load); } }, [icon('user', 16), 'إنشاء حسابات البوابة']));
        page.appendChild(K.pageHead('ملفات الموظفين', active.length + ' موظف نشط · ' + active.filter(function (i) { return i.active_contract; }).length + ' بعقد ساري · ' + active.filter(function (i) { return i.has_account && !i.must_change && i.account_enabled; }).length + ' مفعّل في البوابة', actions));
        var search = el('input', { class: 'input', placeholder: 'بحث بالاسم أو الرقم الوظيفي أو الجوال…', value: params.q || '' });
        var st = select([['active', 'النشطون'], ['inactive', 'الموقوفون'], ['', 'الكل']], 'active');
        var ct = select([['', 'كل حالات العقد'], ['none', 'بلا عقد ساري'], ['has', 'بعقد ساري'], ['draft', 'لديهم مسودة'], ['alerts', 'لديهم تنبيهات']], '');
        var pt = select([['', 'كل حالات البوابة'], ['none', 'بلا حساب'], ['pending', 'لم يفعّلوا'], ['on', 'مفعّلون']], '');
        if (noAcc.length && can('manage_portal')) {
          page.appendChild(el('div', { class: 'alert alert-warning', style: 'margin-bottom:14px' }, [icon('user', 18),
            el('span', { style: 'flex:1', text: noAcc.length + ' موظف نشط بلا حساب في بوابة الموظف، فلا يستطيعون تسجيل الحضور أو تقديم الطلبات. رمز الاستبيان لا يكفي للدخول إلى البوابة.' }),
            el('button', { class: 'btn btn-primary btn-sm', onclick: function () { portalAccounts(null, load); } }, 'إنشاء حساباتهم الآن')]));
        }
        page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), search]), st, ct, pt]));
        var card = el('div', { class: 'card' });
        page.appendChild(card);
        function fill() {
          clear(card);
          var term = search.value.trim().toLowerCase();
          var rows = items.filter(function (e) {
            if (st.value === 'active' && !e.is_active) return false;
            if (st.value === 'inactive' && e.is_active) return false;
            if (ct.value === 'none' && e.active_contract) return false;
            if (ct.value === 'has' && !e.active_contract) return false;
            if (ct.value === 'draft' && !e.draft_contracts) return false;
            if (ct.value === 'alerts' && !e.alerts) return false;
            if (pt.value === 'none' && e.has_account) return false;
            if (pt.value === 'pending' && !(e.has_account && e.must_change)) return false;
            if (pt.value === 'on' && !(e.has_account && !e.must_change && e.account_enabled)) return false;
            return !term || (e.full_name + ' ' + e.employee_number + ' ' + (e.phone || '')).toLowerCase().indexOf(term) !== -1;
          });
          if (!rows.length) { card.appendChild(K.emptyState('لا توجد نتائج', items.length ? 'غيّر عوامل التصفية.' : 'أضف الموظف الأول.', 'users')); return; }
          var tb = el('tbody');
          rows.forEach(function (e) {
            var ac = e.active_contract;
            tb.appendChild(el('tr', { class: 'row-link', tabindex: '0', onclick: function () { openEmployee(e.id, load); }, onkeydown: function (ev) { if (ev.key === 'Enter') openEmployee(e.id, load); } }, [
              el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(e.full_name) }), el('div', null, [el('span', { text: e.full_name }), el('small', { text: e.employee_number })])])),
              el('td', null, [el('div', { text: e.job_title || '—' }), el('small', { class: 'subtle', text: e.department_name || '' })]),
              el('td', null, ac ? [el('span', { class: 'badge badge-success', text: ac.kind_label }), el('small', { class: 'subtle', style: 'display:block', text: ac.end_date ? 'حتى ' + fmtDate(ac.end_date) : 'غير محدد المدة' })]
                : e.draft_contracts ? el('span', { class: 'badge badge-warning', text: 'مسودة' }) : el('span', { class: 'subtle', text: 'بلا عقد' })),
              el('td', null, (!e.has_account && e.is_active && can('manage_portal'))
                ? el('button', { class: 'btn btn-secondary btn-sm', onclick: function (ev) { ev.stopPropagation(); portalAccounts([e.id], load); } }, [icon('plus', 14), 'إنشاء حساب'])
                : portalBadge(e)),
              el('td', { class: 'num', text: String(e.documents) }),
              el('td', null, e.alerts ? el('span', { class: 'badge badge-danger', text: e.alerts + ' تنبيه' }) : (e.is_active ? el('span', { class: 'subtle', text: '—' }) : el('span', { class: 'badge', text: 'موقوف' }))),
            ]));
          });
          card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الموظف', 'الوظيفة', 'العقد', 'البوابة', 'المستندات', 'تنبيهات'].map(function (h) { return el('th', { text: h }); }))), tb])));
        }
        search.addEventListener('input', UI.debounce(fill, 150));
        [st, ct, pt].forEach(function (x) { x.addEventListener('change', fill); });
        fill();
        if (params.open) openEmployee(Number(params.open), load);
      }
      load();
    };

    function employeeCreateDialog(done) {
      meta().then(function (m) {
        var num = input('', { maxlength: 40, dir: 'ltr' });
        var name = input('', { maxlength: 120 });
        var title = input('', { maxlength: 120 });
        var dep = select([['', '—']].concat(m.departments.filter(function (d) { return d.is_active; }).map(function (d) { return [String(d.id), d.name]; })), '');
        var phone = input('', { maxlength: 30, dir: 'ltr', inputmode: 'tel' });
        var hire = input('', { type: 'date' });
        var portal = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'إنشاء حساب في بوابة الموظف الآن (كلمة مرور مؤقتة تظهر بعد الحفظ)']);
        portal.querySelector('input').checked = true;
        var withPortal = can('manage_portal');
        UI.modal({ title: 'موظف جديد', body: el('div', { class: 'form-grid' }, [
          field('الرقم الوظيفي', num, { hint: 'يستخدمه الموظف لتسجيل الدخول إلى البوابة' }), field('الاسم الكامل', name), field('المسمى الوظيفي', title), field('القسم/الفرع', dep), field('رقم الجوال', phone), field('تاريخ التعيين', hire),
          withPortal ? el('div', { class: 'field full' }, portal) : null,
          el('p', { class: 'hint full', text: 'تُكمل باقي البيانات (الهوية، الطوارئ، البنك…) من ملف الموظف بعد الإنشاء.' }),
        ]), actions: [{ label: 'إنشاء', class: 'btn-primary', onClick: function () {
          var phoneV = phone.value;
          return api('/hr/employees', { method: 'POST', body: { employee_number: num.value, full_name: name.value, job_title: title.value, department_id: dep.value ? Number(dep.value) : null, profile: { phone: phone.value, hire_date: hire.value }, create_portal: withPortal && portal.querySelector('input').checked } })
            .then(function (r) {
              UI.toast('تم إنشاء ملف الموظف.', 'success'); META = null;
              setTimeout(function () {
                if (r.portal) credentialsDialog(r.portal, { phone: phoneV }).then(function () { if (done) done(r.id); });
                else if (done) done(r.id);
              }, 50);
            })
            .catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }).catch(toast);
    }

    // ───────────── درج ملف الموظف ─────────────
    function openEmployee(id, onChange, tab) {
      var backdrop = el('div', { class: 'drawer-backdrop' });
      var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'ملف الموظف' }, K.loading());
      function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
      function onKey(e) { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close(); }
      backdrop.addEventListener('click', close);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(backdrop); document.body.appendChild(drawer);
      var current = tab || 'profile';
      function changed() { if (onChange) onChange(); load(); }
      function load() {
        Promise.all([api('/hr/employees/' + id), meta()]).then(function (r) { draw(r[0], r[1]); }).catch(function (e) { clear(drawer); drawer.appendChild(K.errorBox(e)); });
      }
      function draw(d, m) {
        clear(drawer);
        var e = d.employee;
        drawer.appendChild(el('div', { class: 'drawer-head' }, [
          el('span', { class: 'avatar', text: K.initials(e.full_name) }),
          el('div', { style: 'flex:1;min-width:0' }, [el('h3', { text: e.full_name }), el('div', { class: 'meta' }, [
            el('span', { class: 'num', text: e.employee_number }), el('span', { text: e.job_title || '—' }), el('span', { text: e.department_name || '—' }),
            e.is_active ? el('span', { class: 'badge badge-success', text: 'نشط' }) : el('span', { class: 'badge', text: 'موقوف' }),
          ])]),
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18)),
        ]));
        var TABS = [['profile', 'البيانات', 'user'], ['contracts', 'العقود (' + d.contracts.length + ')', 'signature'], ['docs', 'المستندات (' + d.documents.length + ')', 'file'], ['portal', 'البوابة والإشعارات', 'bell']];
        var tabs = el('div', { class: 'drawer-tabs', role: 'tablist' });
        var body = el('div', { class: 'drawer-body' });
        TABS.forEach(function (t) {
          tabs.appendChild(el('button', { class: 'tab' + (t[0] === current ? ' active' : ''), role: 'tab', type: 'button', onclick: function () { current = t[0]; draw(d, m); } }, [icon(t[2], 15), t[1]]));
        });
        drawer.appendChild(tabs);
        if (d.alerts.length) body.appendChild(el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('div', null, d.alerts.map(function (a) { return el('div', { text: a.text }); }))]));
        ({ profile: profileTab, contracts: contractsTab, docs: docsTab, portal: portalTab })[current](body, d, m);
        drawer.appendChild(body);
      }

      // بطاقة المندوب (إن كان الموظف مربوطاً بحساب في نظام المناديب) — لمن يملك صلاحية إدارة المناديب
      function agentCard(body, empId) {
        var box = el('div');
        body.appendChild(box);
        api('/agents/by-employee/' + empId).then(function (r) {
          var a = r.agent;
          if (!a) return;
          var nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
          var t = a.totals || {};
          function tot(k) { return t[k] ? nf.format(t[k].amount) : '0'; }
          box.appendChild(el('section', { class: 'card panel hr-agent' }, [
            el('div', { class: 'panel-head' }, [
              el('div', null, [el('h3', { text: 'حساب المندوب: ' + (a.user.display_name || a.user.username) }), el('p', { text: 'من نظام المناديب — آخر 30 يوماً (' + a.from + ' — ' + a.to + ')' })]),
              el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { close(); K.go('agents-list', { id: a.user.id }); } }, [icon('external', 15), 'كشف الحساب']),
            ]),
            el('div', { class: 'hr-agent-grid' }, [
              el('div', null, [el('span', { class: 'subtle', text: 'العهدة النقدية الآن' }), el('strong', { class: 'num' + (a.user.balance < 0 ? ' is-neg' : ''), dir: 'ltr', text: nf.format(a.user.balance) + ' ' + a.currency })]),
              el('div', null, [el('span', { class: 'subtle', text: 'التحصيل' }), el('strong', { class: 'num', dir: 'ltr', text: tot('collection') })]),
              el('div', null, [el('span', { class: 'subtle', text: 'الإيداع' }), el('strong', { class: 'num', dir: 'ltr', text: tot('deposit') })]),
              el('div', null, [el('span', { class: 'subtle', text: 'المصروفات' }), el('strong', { class: 'num', dir: 'ltr', text: tot('expense') })]),
            ]),
            a.recent.length ? el('ul', { class: 'hr-agent-recent' }, a.recent.map(function (x) {
              return el('li', null, [el('span', { class: 'num subtle', text: x.date }), el('span', { text: x.type_label }), el('span', { class: 'num', dir: 'ltr', text: nf.format(x.amount) })]);
            })) : null,
          ]));
        }).catch(function () {});
      }

      function profileTab(body, d, m) {
        var e = d.employee, p = d.profile || {};
        if (can('view_agents')) agentCard(body, e.id);
        var edit = can('manage_hr');
        var f = {};
        function inp(k, v, attrs) { f[k] = input(v, Object.assign({ disabled: !edit }, attrs || {})); return f[k]; }
        function sel(k, opts, v) { f[k] = select(opts, v, { disabled: !edit }); return f[k]; }
        var active = el('label', { class: 'switch' }, [el('input', { type: 'checkbox', disabled: !edit }), el('span', { class: 'track' }), 'الموظف على رأس العمل (نشط)']);
        active.querySelector('input').checked = e.is_active;
        var deps = [['', '—']].concat(m.departments.map(function (x) { return [String(x.id), x.name + (x.is_active ? '' : ' (موقوف)')]; }));
        var mgrs = [['', '—']].concat(m.employees.filter(function (x) { return x.id !== e.id && x.is_active; }).map(function (x) { return [String(x.id), x.full_name]; }));
        function section(title, ic, fields) { return el('section', { class: 'card answer-section' }, [el('h4', null, [icon(ic, 18), title]), el('div', { class: 'form-grid' }, fields)]); }
        body.appendChild(section('البيانات الوظيفية', 'briefcase', [
          field('الرقم الوظيفي', inp('employee_number', e.employee_number, { dir: 'ltr', maxlength: 40 })), field('الاسم الكامل', inp('full_name', e.full_name, { maxlength: 120 })),
          field('المسمى الوظيفي', inp('job_title', e.job_title, { maxlength: 120 })), field('القسم/الفرع', sel('department_id', deps, e.department_id)),
          field('تاريخ التعيين', inp('hire_date', p.hire_date, { type: 'date' })), field('المدير المباشر', sel('manager_id', mgrs, p.manager_id)),
          field('المؤهل', inp('qualification', p.qualification, { maxlength: 200 })), el('div', { class: 'field' }, active),
        ]));
        body.appendChild(section('البيانات الشخصية والهوية', 'id', [
          field('نوع الهوية', sel('id_type', [['', '—']].concat(pairs(m.id_types)), p.id_type)), field('رقم الهوية', inp('national_id', p.national_id, { dir: 'ltr', maxlength: 40 })),
          field('تاريخ انتهاء الهوية', inp('id_expiry', p.id_expiry, { type: 'date' })), field('الجنسية', inp('nationality', p.nationality, { maxlength: 60 })),
          field('تاريخ الميلاد', inp('birth_date', p.birth_date, { type: 'date' })), field('الجنس', sel('gender', [['', '—'], ['male', 'ذكر'], ['female', 'أنثى']], p.gender)),
          field('الحالة الاجتماعية', sel('marital_status', [['', '—'], ['single', 'أعزب/عزباء'], ['married', 'متزوج/ة'], ['divorced', 'مطلق/ة'], ['widowed', 'أرمل/ة']], p.marital_status)),
        ]));
        body.appendChild(section('التواصل والطوارئ', 'phone', [
          field('رقم الجوال', inp('phone', p.phone, { dir: 'ltr', inputmode: 'tel', maxlength: 30 })), field('رقم الواتساب', inp('whatsapp', p.whatsapp, { dir: 'ltr', inputmode: 'tel', maxlength: 30 })),
          field('البريد الإلكتروني', inp('email', p.email, { dir: 'ltr', type: 'email', maxlength: 120 })), field('العنوان', inp('address', p.address, { maxlength: 300 })),
          field('جهة الاتصال للطوارئ', inp('emergency_name', p.emergency_name, { maxlength: 120 })), field('هاتف الطوارئ', inp('emergency_phone', p.emergency_phone, { dir: 'ltr', maxlength: 30 })),
          field('صلة القرابة', inp('emergency_relation', p.emergency_relation, { maxlength: 60 })),
        ]));
        f.notes = el('textarea', { class: 'textarea', maxlength: 2000, disabled: !edit, style: 'min-height:70px' }); f.notes.value = p.notes || '';
        body.appendChild(section('البنك وملاحظات داخلية', 'wallet', [
          field('البنك / الصرافة', inp('bank_name', p.bank_name, { maxlength: 120 })), field('رقم الحساب', inp('bank_account', p.bank_account, { dir: 'ltr', maxlength: 60 })),
          field('ملاحظات داخلية (لا تظهر للموظف)', f.notes, { full: true }),
        ]));
        if (!edit) return;
        var save = el('button', { class: 'btn btn-primary' }, [icon('check', 16), 'حفظ التعديلات']);
        save.addEventListener('click', function () {
          var BASIC = ['employee_number', 'full_name', 'job_title', 'department_id'];
          var b = { profile: {} };
          Object.keys(f).forEach(function (k) {
            var v = f[k].value;
            if (BASIC.indexOf(k) !== -1) b[k] = k === 'department_id' ? (v ? Number(v) : null) : v;
            else b.profile[k] = k === 'manager_id' ? (v ? Number(v) : null) : v;
          });
          b.is_active = active.querySelector('input').checked;
          var go = function () {
            UI.setBusy(save, true, 'جارٍ الحفظ…');
            api('/hr/employees/' + e.id, { method: 'PATCH', body: b }).then(function () { UI.toast('تم حفظ ملف الموظف.', 'success'); META = null; changed(); })
              .catch(function (er) { toast(er); UI.setBusy(save, false); });
          };
          if (e.is_active && !b.is_active) UI.confirm('إيقاف الموظف', 'سيُوقف دخوله إلى بوابة الموظف فوراً ولن يظهر في القوائم النشطة. عقوده ومستنداته تبقى محفوظة.', 'إيقاف', true).then(function (ok) { if (ok) go(); });
          else go();
        });
        body.appendChild(el('div', { class: 'sticky-actions' }, save));
      }

      function contractsTab(body, d) {
        if (can('manage_hr')) body.appendChild(el('div', { style: 'display:flex;gap:8px' }, [el('button', { class: 'btn btn-primary btn-sm', onclick: function () { contractDialog(null, d.employee.id, function (c) { changed(); contractActions(c, changed); }); } }, [icon('plus', 16), 'عقد جديد لهذا الموظف'])]));
        if (!d.contracts.length) { body.appendChild(el('div', { class: 'card' }, K.emptyState('لا توجد عقود', 'أنشئ عقد العمل الأول لهذا الموظف.', 'signature'))); return; }
        d.contracts.forEach(function (c) { body.appendChild(contractCard(c, changed)); });
      }

      function docsTab(body, d, m) {
        var grid = el('div', { class: 'doc-grid' });
        if (!d.documents.length) grid.appendChild(el('p', { class: 'subtle', text: 'لا توجد مستندات بعد.' }));
        d.documents.forEach(function (x) {
          var url = '/api/admin/hr/documents/' + x.id;
          var isImg = /^image\//.test(x.mime);
          var locked = x.kind === 'signed_contract' && !can('view_salaries');
          var tools = el('div', { class: 'doc-tools' });
          if (can('manage_hr')) {
            tools.appendChild(el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: x.visible_to_employee ? 'إخفاء عن الموظف' : 'إظهار للموظف في البوابة', onclick: function (ev) { ev.preventDefault(); api('/hr/documents/' + x.id, { method: 'PATCH', body: { visible_to_employee: !x.visible_to_employee } }).then(changed).catch(toast); } }, icon(x.visible_to_employee ? 'eye' : 'lock', 15)));
            tools.appendChild(el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل التاريخ والوصف', onclick: function (ev) { ev.preventDefault(); docEditDialog(x, changed); } }, icon('edit', 15)));
            tools.appendChild(el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: 'حذف', onclick: function (ev) { ev.preventDefault(); UI.confirm('حذف المستند', 'سيُحذف «' + (x.label || x.kind_label) + '» نهائياً.', 'حذف', true).then(function (ok) { if (ok) api('/hr/documents/' + x.id, { method: 'DELETE' }).then(function () { UI.toast('تم الحذف.', 'success'); changed(); }).catch(toast); }); } }, icon('trash', 15)));
          }
          var expired = x.expiry_date && x.expiry_date < new Date().toISOString().slice(0, 10);
          grid.appendChild(el('div', { class: 'doc hr-doc' }, [
            locked ? el('span', { class: 'doc-icon' }, [icon('lock', 28), 'يتطلب صلاحية الرواتب'])
              : el('a', { href: url, target: '_blank', rel: 'noopener', title: 'فتح المستند' }, isImg ? el('img', { src: url, alt: x.label || '', loading: 'lazy' }) : el('span', { class: 'doc-icon' }, [icon('file', 28), 'PDF'])),
            el('strong', { text: x.label || x.kind_label }),
            el('small', { text: x.kind_label + ' · ' + fmtDate(x.created_at) }),
            x.expiry_date ? el('small', { class: expired ? 'text-danger' : '', text: (expired ? 'منتهي منذ ' : 'ينتهي ') + fmtDate(x.expiry_date) }) : null,
            el('small', { class: 'subtle', text: x.visible_to_employee ? 'ظاهر للموظف' : 'داخلي (مخفي عن الموظف)' }),
            tools,
          ]));
        });
        body.appendChild(el('section', { class: 'card answer-section' }, [el('h4', null, [icon('file', 18), 'مستندات الموظف']), grid]));
        if (!can('manage_hr')) return;
        var kind = select(pairs(m.doc_kinds).filter(function (k) { return k[0] !== 'signed_contract'; }), 'id_front');
        var label = input('', { maxlength: 120, placeholder: 'وصف اختياري' });
        var exp = input('', { type: 'date' });
        var vis = el('label', { class: 'checkbox' }, [el('input', { type: 'checkbox' }), el('span', { text: 'إظهاره للموظف في البوابة' })]);
        var file = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,application/pdf', hidden: true });
        var btn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: function () { file.click(); } }, [icon('upload', 16), 'اختيار ملف ورفعه']);
        file.addEventListener('change', function () {
          var fl = file.files && file.files[0]; if (!fl) return;
          UI.setBusy(btn, true, 'جارٍ الرفع…');
          readFile(fl).then(function (doc) {
            return api('/hr/employees/' + d.employee.id + '/documents', { method: 'POST', body: { kind: kind.value, label: label.value, expiry_date: exp.value, visible_to_employee: vis.querySelector('input').checked, document: doc } });
          }).then(function () { UI.toast('تم رفع المستند.', 'success'); changed(); }).catch(function (e) { toast(e); UI.setBusy(btn, false); file.value = ''; });
        });
        body.appendChild(el('section', { class: 'card answer-section' }, [el('h4', null, [icon('upload', 18), 'رفع مستند']),
          el('div', { class: 'form-grid' }, [field('نوع المستند', kind), field('الوصف', label), field('تاريخ الانتهاء (إن وجد)', exp, { hint: 'يظهر تنبيه قبل الانتهاء بـ30 يوماً.' }), el('div', { class: 'field' }, vis)]),
          el('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:10px' }, [btn, file, el('span', { class: 'hint', text: 'JPG أو PNG أو PDF، حتى 3 ميجابايت.' })])]));
      }

      function portalTab(body, d) {
        var e = d.employee, a = d.account;
        var box = el('section', { class: 'card answer-section' }, [el('h4', null, [icon('user', 18), 'حساب بوابة الموظف'])]);
        var status = !a ? 'لا يوجد حساب بعد' : !a.is_enabled ? 'الحساب موقوف' : a.must_change ? 'أُنشئ الحساب ولم يغيّر الموظف كلمة المرور المؤقتة بعد' : 'مفعّل — آخر دخول: ' + (a.last_login_at ? fmtDate(a.last_login_at, true) : '—');
        box.appendChild(el('div', { class: 'qa' }, [el('div', { class: 'q', text: 'الحالة' }), el('div', { class: 'a', text: status })]));
        if (a) box.appendChild(el('div', { class: 'qa' }, [el('div', { class: 'q', text: 'إشعارات الجوال' }), el('div', { class: 'a', text: a.devices ? 'مفعّلة على ' + a.devices + ' جهاز' : 'غير مفعّلة' })]));
        if (can('manage_portal')) {
          var acts = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' });
          function act(action, label, cls, confirmText) {
            return el('button', { class: 'btn btn-sm ' + cls, onclick: function () {
              var run = function () {
                api('/hr/employees/' + e.id + '/portal', { method: 'POST', body: { action: action } }).then(function (r) {
                  if (r.temp_password) credentialsDialog(r, d.profile);
                  else UI.toast('تم.', 'success');
                  changed();
                }).catch(toast);
              };
              if (confirmText) UI.confirm(label, confirmText, label, action === 'disable').then(function (ok) { if (ok) run(); }); else run();
            } }, label);
          }
          if (!a) acts.appendChild(act('create', 'إنشاء حساب وكلمة مرور مؤقتة', 'btn-primary'));
          else {
            acts.appendChild(act('reset', 'إعادة تعيين كلمة المرور', 'btn-secondary', 'ستُلغى كلمة المرور الحالية وتُسجَّل خروج الموظف من كل أجهزته، وتُنشأ كلمة مرور مؤقتة جديدة.'));
            acts.appendChild(a.is_enabled ? act('disable', 'إيقاف الحساب', 'btn-danger-ghost', 'لن يتمكن الموظف من الدخول إلى البوابة، وتُلغى إشعارات الجوال.') : act('enable', 'تفعيل الحساب', 'btn-secondary'));
          }
          box.appendChild(acts);
        }
        body.appendChild(box);
        if (can('manage_portal') && a && a.is_enabled) {
          var t = input('', { maxlength: 120, placeholder: 'عنوان الإشعار' });
          var b = el('textarea', { class: 'textarea', maxlength: 1000, placeholder: 'نص الإشعار', style: 'min-height:70px' });
          var send = el('button', { class: 'btn btn-primary btn-sm' }, [icon('bell', 16), 'إرسال للموظف']);
          send.addEventListener('click', function () {
            UI.setBusy(send, true);
            api('/hr/notifications', { method: 'POST', body: { employee_ids: [e.id], title: t.value, body: b.value } }).then(function (r) {
              UI.toast('أُرسل الإشعار' + (r.pushed ? ' ووصل إلى جواله.' : '. سيظهر له في البوابة.'), 'success'); changed();
            }).catch(function (er) { toast(er); UI.setBusy(send, false); });
          });
          body.appendChild(el('section', { class: 'card answer-section' }, [el('h4', null, [icon('message', 18), 'إشعار خاص لهذا الموظف']), el('div', { style: 'display:flex;flex-direction:column;gap:8px' }, [t, b, el('div', null, send)])]));
        }
        var hist = el('section', { class: 'card answer-section' }, [el('h4', null, [icon('clock', 18), 'آخر الإشعارات'])]);
        if (!d.notifications.length) hist.appendChild(el('p', { class: 'subtle', text: 'لا توجد إشعارات.' }));
        d.notifications.forEach(function (n) {
          hist.appendChild(el('div', { class: 'timeline-item' }, [el('div', null, [el('strong', { text: n.title }), n.body ? el('div', { class: 'muted', text: n.body }) : null]),
            el('small', { class: 'subtle', text: fmtDate(n.created_at, true) + ' · ' + (n.read_at ? 'مقروء' : 'غير مقروء') })]));
        });
        body.appendChild(hist);
      }
      load();
    }

    /** بيانات الدخول المؤقتة: تُعرض مرة واحدة، مع نسخ وإرسال عبر واتساب. */
    function credentialsDialog(r, profile) {
      var url = location.origin + '/employee';
      var msg = 'مرحباً ' + r.full_name + '،\nتم إنشاء حسابك في بوابة موظفي أبو حذيفة للصرافة والتحويلات.\n\nالرابط: ' + url + '\nالرقم الوظيفي: ' + r.employee_number + '\nكلمة المرور المؤقتة: ' + r.temp_password +
        '\n\nسيُطلب منك تغيير كلمة المرور عند أول دخول. لا تشارك كلمة المرور مع أي شخص.\nيمكنك تثبيت البوابة على شاشة جوالك وتفعيل الإشعارات.';
      var wa = waNumber((profile && (profile.whatsapp || profile.phone)) || '');
      return UI.modal({ title: 'بيانات دخول بوابة الموظف', body: el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
        el('div', { class: 'alert alert-warning' }, [icon('lock', 18), el('span', { text: 'كلمة المرور المؤقتة تُعرض الآن فقط ولا تُحفظ في النظام إلا مشفّرة. سلّمها للموظف بشكل شخصي.' })]),
        el('div', { class: 'cred' }, [el('div', null, [el('span', { text: 'الرقم الوظيفي' }), el('strong', { dir: 'ltr', text: r.employee_number })]), el('div', null, [el('span', { text: 'كلمة المرور المؤقتة' }), el('strong', { class: 'code-list', dir: 'ltr', text: r.temp_password })])]),
        el('textarea', { class: 'textarea', readonly: true, style: 'min-height:170px', text: msg }),
      ]), actions: [
        wa ? { label: 'إرسال عبر واتساب', class: 'btn-primary', onClick: function () { window.open('https://wa.me/' + wa + '?text=' + encodeURIComponent(msg), '_blank', 'noopener'); return false; } } : null,
        { label: 'نسخ الرسالة', class: wa ? 'btn-secondary' : 'btn-primary', onClick: function () { copyText(msg); return false; } },
        { label: 'إغلاق', class: 'btn-ghost' },
      ].filter(Boolean) });
    }

    /** ينشئ حسابات البوابة (لمن ليس لديهم حساب، أو لقائمة محددة) ويعرض كلمات المرور المؤقتة مرة واحدة. */
    function portalAccounts(ids, done) {
      var run = function () {
        api('/hr/portal/accounts', { method: 'POST', body: ids ? { ids: ids } : {} }).then(function (r) {
          if (done) done();
          if (!r.items.length) { UI.toast('كل الموظفين النشطين لديهم حساب في البوابة.', 'success'); return; }
          if (r.items.length === 1) { credentialsDialog(r.items[0], { phone: r.items[0].phone }); return; }
          bulkCredentialsDialog(r.items);
        }).catch(toast);
      };
      if (ids) return run();
      UI.confirm('إنشاء حسابات بوابة الموظف', 'سيُنشأ حساب بكلمة مرور مؤقتة لكل موظف نشط ليس لديه حساب. تُعرض كلمات المرور مرة واحدة فقط لتوزيعها، ويُطلب من كل موظف تغييرها عند أول دخول. الحسابات الموجودة لا تتغير.', 'إنشاء الحسابات').then(function (ok) { if (ok) run(); });
    }
    function portalMessage(r) {
      return 'مرحباً ' + r.full_name + '،\nتم إنشاء حسابك في بوابة موظفي أبو حذيفة للصرافة والتحويلات.\n\nالرابط: ' + location.origin + '/employee\nالرقم الوظيفي: ' + r.employee_number + '\nكلمة المرور المؤقتة: ' + r.temp_password +
        '\n\nسيُطلب منك تغيير كلمة المرور عند أول دخول. لا تشارك كلمة المرور مع أي شخص.';
    }
    function bulkCredentialsDialog(items) {
      var csv = 'الرقم الوظيفي,الاسم,القسم,كلمة المرور المؤقتة,رابط البوابة\n' + items.map(function (i) { return [i.employee_number, i.full_name, i.department || '', i.temp_password, location.origin + '/employee'].map(K.csvCell).join(','); }).join('\n');
      var tb = el('tbody', null, items.map(function (i) {
        var wa = waNumber(i.phone || '');
        return el('tr', null, [el('td', { class: 'num', text: i.employee_number }), el('td', { text: i.full_name }), el('td', { text: i.department || '—' }), el('td', { class: 'code-list', dir: 'ltr', text: i.temp_password }),
          el('td', null, el('div', { style: 'display:flex;gap:4px' }, [
            wa ? el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'إرسال عبر واتساب', onclick: function () { window.open('https://wa.me/' + wa + '?text=' + encodeURIComponent(portalMessage(i)), '_blank', 'noopener'); } }, icon('whatsapp', 15)) : null,
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'نسخ الرسالة', onclick: function () { copyText(portalMessage(i)); } }, icon('copy', 15)),
          ]))]);
      }));
      return UI.modal({ title: 'حسابات بوابة الموظف (' + items.length + ')', wide: true, body: el('div', null, [
        el('div', { class: 'alert alert-warning', style: 'margin-bottom:12px' }, [icon('lock', 18), el('span', { text: 'كلمات المرور المؤقتة تُعرض الآن فقط ولا تُحفظ في النظام إلا مشفّرة. سلّم كل موظف بياناته بشكل شخصي، ويُطلب منه تغييرها عند أول دخول. إن نزّلت الملف فاحذفه بعد التوزيع.' })]),
        el('div', { class: 'table-wrap', style: 'max-height:50vh' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الرقم الوظيفي', 'الاسم', 'القسم', 'كلمة المرور المؤقتة', ''].map(function (h) { return el('th', { text: h }); }))), tb])),
      ]), actions: [{ label: 'تنزيل CSV', class: 'btn-primary', onClick: function () { K.download('portal-accounts-' + new Date().toISOString().slice(0, 10) + '.csv', csv); return false; } }, { label: 'إغلاق', class: 'btn-ghost' }] });
    }
    K.portalAccounts = portalAccounts;
    K.portalCredentials = function (r) { return credentialsDialog(r, {}); };

    function docEditDialog(x, done) {
      var label = input(x.label || '', { maxlength: 120 });
      var exp = input(x.expiry_date || '', { type: 'date' });
      UI.modal({ title: 'تعديل المستند', body: el('div', { class: 'form-grid' }, [field('الوصف', label), field('تاريخ الانتهاء', exp)]), actions: [
        { label: 'حفظ', class: 'btn-primary', onClick: function () { return api('/hr/documents/' + x.id, { method: 'PATCH', body: { label: label.value, expiry_date: exp.value } }).then(function () { UI.toast('تم الحفظ.', 'success'); done(); }).catch(function (e) { toast(e); return false; }); } },
        { label: 'إلغاء', class: 'btn-ghost' }] });
    }

    // ═════════════ العقود ═════════════
    function contractCard(c, changed) {
      var salary = c.salary_hidden ? 'مخفي' : c.has_salary ? money(c.total_salary, c.currency_label) : 'لم يُحدد بعد';
      return el('section', { class: 'card contract-card' }, [
        el('div', { class: 'cc-head' }, [
          el('span', { class: 'icon-badge' }, icon('signature', 18)),
          el('div', { style: 'flex:1;min-width:0' }, [el('strong', { text: c.kind_label + ' — ' + (c.job_title || '') }), el('div', { class: 'subtle num', dir: 'ltr', style: 'text-align:right', text: c.reference })]),
          K.badge(CST, c.status),
        ]),
        el('div', { class: 'cc-grid' }, [
          kv('البداية', fmtDate(c.start_date)), kv('النهاية', c.end_date ? fmtDate(c.end_date) : 'غير محدد المدة'),
          kv('التجربة', c.probation_months ? c.probation_months + ' شهر (حتى ' + fmtDate(c.probation_end) + ')' : 'لا يوجد'), kv('إجمالي الراتب', salary),
          c.end_reason ? kv('سبب الانتهاء', c.end_reason) : null,
        ]),
        el('div', { class: 'cc-actions' }, [el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { contractActions(c, changed); } }, [icon('settings', 15), 'الإجراءات']),
          el('a', { class: 'btn btn-ghost btn-sm', href: contractUrl(c.id), target: '_blank', rel: 'noopener' }, [icon('eye', 15), 'عرض العقد'])]),
      ]);
    }
    function kv(label, value) { return el('div', { class: 'qa' }, [el('div', { class: 'q', text: label }), el('div', { class: 'a', text: value })]); }

    /** نافذة إجراءات العقد حسب حالته. */
    function contractActions(c, changed) {
      changed = changed || K.route;
      var list = el('div', { class: 'action-list' });
      function item(ic, title, desc, fn, cls) {
        list.appendChild(el('button', { type: 'button', class: 'action-item ' + (cls || ''), onclick: function () { closeIt(); fn(); } }, [el('span', { class: 'icon-badge' }, icon(ic, 18)), el('div', null, [el('strong', { text: title }), el('small', { text: desc })])]));
      }
      var closeIt = function () {};
      item('eye', 'عرض العقد', 'معاينة العقد كاملاً بصفحات A4', function () { window.open(contractUrl(c.id), '_blank', 'noopener'); });
      if (can('view_salaries') && c.status !== 'draft') item('download', 'تنزيل PDF', 'ملف جاهز للطباعة والتوقيع', function () { window.open(contractUrl(c.id, true), '_blank', 'noopener'); });
      if (can('manage_hr')) {
        if (c.status === 'draft') {
          item('edit', 'تعديل المسودة', 'البيانات والمدة والراتب والشروط الخاصة', function () { contractDialog(c, null, function () { changed(); }); });
          item('check', 'اعتماد العقد', 'يصبح سارياً ويُنهي العقد السابق، ويصل إشعار للموظف', function () {
            UI.confirm('اعتماد العقد ' + c.reference, 'بعد الاعتماد لا يمكن تعديل العقد، ويُنهى أي عقد ساري سابق لهذا الموظف تلقائياً، ويصل للموظف إشعار في البوابة.', 'اعتماد', false).then(function (ok) {
              if (ok) api('/hr/contracts/' + c.id + '/activate', { method: 'POST' }).then(function (r) { UI.toast('تم اعتماد العقد' + (r.ended ? ' وإنهاء العقد السابق' : '') + '.', 'success'); changed(); }).catch(toast);
            });
          });
          item('trash', 'حذف المسودة', 'حذف نهائي (المسودات فقط)', function () {
            UI.confirm('حذف المسودة', 'ستُحذف المسودة ' + c.reference + ' نهائياً.', 'حذف', true).then(function (ok) { if (ok) api('/hr/contracts/' + c.id, { method: 'DELETE' }).then(function () { UI.toast('تم الحذف.', 'success'); changed(); }).catch(toast); });
          }, 'danger');
        } else {
          item('refresh', 'تجديد العقد', 'مسودة جديدة بنفس الشروط تبدأ بعد نهاية هذا العقد', function () {
            api('/hr/contracts/' + c.id + '/renew', { method: 'POST' }).then(function (n) { UI.toast('أُنشئت مسودة التجديد ' + n.reference + '.', 'success'); changed(); contractDialog(n, null, changed); }).catch(toast);
          });
          item('upload', c.signed_document_id ? 'استبدال النسخة الموقّعة' : 'رفع النسخة الموقّعة', 'صورة أو PDF للعقد بعد التوقيع والختم — تظهر للموظف', function () { uploadSigned(c, changed); });
          if (c.status === 'active') item('x', 'إنهاء العقد', 'انتهاء أو فسخ مع ذكر السبب', function () { endDialog(c, changed); }, 'danger');
        }
      }
      UI.modal({ title: 'العقد ' + c.reference + ' — ' + (c.employee_name || ''), body: list, actions: [{ label: 'إغلاق', class: 'btn-ghost' }] });
      closeIt = function () { var b = document.querySelector('.modal-backdrop'); if (b) b.remove(); };
    }

    function uploadSigned(c, changed) {
      var file = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,application/pdf' });
      file.addEventListener('change', function () {
        var fl = file.files && file.files[0]; if (!fl) return;
        readFile(fl).then(function (doc) { return api('/hr/contracts/' + c.id + '/signed', { method: 'POST', body: { document: doc } }); })
          .then(function () { UI.toast('تم رفع العقد الموقّع وإتاحته للموظف.', 'success'); changed(); }).catch(toast);
      });
      file.click();
    }

    function endDialog(c, changed) {
      var st = select([['ended', 'انتهاء (اتفاق / انتهاء المدة / استقالة)'], ['terminated', 'فسخ من صاحب العمل']], 'ended');
      var date = input(new Date().toISOString().slice(0, 10), { type: 'date' });
      var reason = el('textarea', { class: 'textarea', maxlength: 500, placeholder: 'السبب (إلزامي)' });
      UI.modal({ title: 'إنهاء العقد ' + c.reference, body: el('div', { class: 'form-grid' }, [field('نوع الإنهاء', st), field('تاريخ الإنهاء', date), field('السبب', reason, { full: true }),
        el('p', { class: 'hint full', text: 'الإنهاء لا يحذف العقد ولا يوقف الموظف. لإيقاف الموظف عدّل حالته من ملفه.' })]), actions: [
        { label: 'إنهاء العقد', class: 'btn-danger', onClick: function () { return api('/hr/contracts/' + c.id + '/end', { method: 'POST', body: { status: st.value, date: date.value, reason: reason.value } }).then(function () { UI.toast('تم إنهاء العقد.', 'success'); changed(); }).catch(function (e) { toast(e); return false; }); } },
        { label: 'إلغاء', class: 'btn-ghost' }] });
    }

    /** إنشاء مسودة عقد أو تعديلها. */
    function contractDialog(c, employeeId, done) {
      meta().then(function (m) {
        var d = m.defaults;
        var emp = select([['', 'اختر الموظف…']].concat(m.employees.filter(function (x) { return x.is_active; }).map(function (x) { return [String(x.id), x.full_name + ' — ' + x.employee_number]; })), c ? c.employee_id : employeeId || '', { disabled: !!c || !!employeeId });
        var kind = select(pairs(m.kinds), c ? c.kind : 'full_time');
        var start = input(c ? c.start_date : new Date().toISOString().slice(0, 10), { type: 'date' });
        var end = input(c ? c.end_date : '', { type: 'date' });
        var endField = field('تاريخ النهاية', end, { hint: 'إلزامي للعقد المؤقت وعقد التجربة.' });
        var prob = input(c ? c.probation_months : d.probation_months, { type: 'number', min: 0, max: 12 });
        var job = input(c ? c.job_title : '', { maxlength: 120, placeholder: 'يُؤخذ من ملف الموظف إن تُرك فارغاً' });
        var dep = select([['', 'من ملف الموظف']].concat(m.departments.map(function (x) { return [String(x.id), x.name]; })), c ? c.department_id : '');
        var loc = input(c ? c.work_location : d.work_location, { maxlength: 200 });
        var hours = input(c ? c.weekly_hours : d.weekly_hours, { type: 'number', min: 1, max: 84 });
        var leave = input(c ? c.annual_leave_days : d.annual_leave_days, { type: 'number', min: 0, max: 90 });
        var notice = input(c ? c.notice_days : d.notice_days, { type: 'number', min: 0, max: 180 });
        var cur = select(pairs(m.currencies), c ? c.currency : d.currency);
        var extra = el('textarea', { class: 'textarea', maxlength: 4000, placeholder: 'شروط إضافية خاصة بهذا الموظف (اختياري) — تُضاف كبند مستقل قبل الأحكام الختامية', style: 'min-height:70px' });
        extra.value = c && c.extra_terms ? c.extra_terms : '';
        function syncKind() { endField.hidden = m.fixed_kinds.indexOf(kind.value) === -1 && !end.value; }
        kind.addEventListener('change', syncKind); syncKind();

        var salaryBox;
        var basic, allowRows = [];
        if (can('manage_salaries')) {
          basic = input(c && c.basic_salary != null ? c.basic_salary : '', { type: 'number', min: 0, step: 'any', dir: 'ltr' });
          var list = el('div', { class: 'allow-list' });
          var total = el('strong', { class: 'num' });
          var calc = function () {
            var t = Number(basic.value) || 0;
            allowRows.forEach(function (r) { t += Number(r.amount.value) || 0; });
            total.textContent = basic.value === '' ? '—' : money(t, m.currencies[cur.value]);
          };
          var addRow = function (a) {
            var row = { name: input(a ? a.name : '', { maxlength: 60, placeholder: 'اسم البدل (سكن، مواصلات…)' }), amount: input(a ? a.amount : '', { type: 'number', min: 0, step: 'any', dir: 'ltr', placeholder: 'المبلغ' }) };
            row.node = el('div', { class: 'allow-row' }, [row.name, row.amount, el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'حذف البدل', onclick: function () { row.node.remove(); allowRows.splice(allowRows.indexOf(row), 1); calc(); } }, icon('x', 15))]);
            row.amount.addEventListener('input', calc);
            allowRows.push(row); list.appendChild(row.node);
          };
          (c && c.allowances ? c.allowances : []).forEach(addRow);
          basic.addEventListener('input', calc); cur.addEventListener('change', calc); calc();
          salaryBox = el('div', { class: 'field full salary-box' }, [
            el('div', { class: 'form-grid' }, [field('الراتب الأساسي الشهري', basic), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الإجمالي الشهري' }), total])]),
            el('label', { class: 'label', text: 'البدلات' }), list,
            el('button', { type: 'button', class: 'btn btn-ghost btn-sm', style: 'align-self:flex-start', onclick: function () { addRow(); } }, [icon('plus', 15), 'إضافة بدل']),
          ]);
        } else {
          salaryBox = el('div', { class: 'alert alert-info full' }, [icon('lock', 18), el('span', { text: 'الراتب والبدلات يحددها مستخدم يملك صلاحية «الرواتب». تُحفظ المسودة الآن، ولا يمكن اعتمادها قبل تحديد الراتب.' })]);
        }
        UI.modal({ title: c ? 'تعديل مسودة العقد ' + c.reference : 'عقد عمل جديد', wide: true, body: el('div', { class: 'form-grid' }, [
          field('الموظف', emp), field('نوع العقد', kind), field('تاريخ البداية', start), endField,
          field('فترة التجربة (بالأشهر)', prob, { hint: '0 = بلا فترة تجربة' }), field('المسمى الوظيفي في العقد', job), field('القسم/الفرع', dep), field('مقر العمل', loc),
          field('ساعات العمل الأسبوعية', hours), field('الإجازة السنوية (يوم)', leave), field('مدة الإخطار قبل الإنهاء (يوم)', notice), field('عملة الراتب', cur),
          salaryBox, field('شروط خاصة', extra, { full: true }),
        ]), actions: [{ label: c ? 'حفظ المسودة' : 'إنشاء المسودة', class: 'btn-primary', onClick: function () {
          var b = { kind: kind.value, start_date: start.value, end_date: end.value || null, probation_months: prob.value, job_title: job.value, department_id: dep.value ? Number(dep.value) : null,
            work_location: loc.value, weekly_hours: hours.value, annual_leave_days: leave.value, notice_days: notice.value, currency: cur.value, extra_terms: extra.value };
          if (basic) {
            b.basic_salary = basic.value;
            b.allowances = allowRows.map(function (r) { return { name: r.name.value, amount: r.amount.value }; });
          }
          if (!c) { b.employee_id = Number(emp.value); if (!b.employee_id) { toast('اختر الموظف.'); return false; } }
          return api(c ? '/hr/contracts/' + c.id : '/hr/contracts', { method: c ? 'PATCH' : 'POST', body: b }).then(function (r) {
            UI.toast(c ? 'تم حفظ المسودة.' : 'أُنشئت المسودة ' + r.reference + '. راجعها ثم اعتمدها.', 'success');
            if (done) setTimeout(function () { done(r); }, 50);
          }).catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }).catch(toast);
    }

    PAGES['hr-contracts'] = function (page, params) {
      var status = params.status || 'all';
      function load() {
        api('/hr/contracts').then(draw).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(r) {
        clear(page);
        var actions = can('manage_hr') ? [el('button', { class: 'btn btn-primary btn-sm', onclick: function () { contractDialog(null, null, function (c) { load(); contractActions(c, load); }); } }, [icon('plus', 16), 'عقد جديد'])] : [];
        page.appendChild(K.pageHead('عقود العمل', 'كل عقد يبدأ مسودة، ثم يُعتمد فيصبح سارياً ويُشعَر الموظف. العقود السارية لا تُعدَّل؛ استخدم التجديد.', actions));
        if (r.salary_hidden) page.appendChild(el('div', { class: 'alert alert-info', style: 'margin-bottom:12px' }, [icon('lock', 18), el('span', { text: 'الرواتب مخفية عنك لأن حسابك لا يملك نطاق «الرواتب».' })]));
        var counts = { all: r.items.length };
        r.items.forEach(function (c) { counts[c.status] = (counts[c.status] || 0) + 1; });
        var tabs = el('div', { class: 'status-tabs' });
        [['all', 'الكل'], ['draft', 'مسودات'], ['active', 'سارية'], ['ended', 'منتهية'], ['terminated', 'مفسوخة']].forEach(function (t) {
          tabs.appendChild(el('button', { class: 'tab' + (status === t[0] ? ' active' : ''), onclick: function () { status = t[0]; draw(r); } }, [t[1], el('span', { class: 'count', text: String(counts[t[0]] || 0) })]));
        });
        page.appendChild(tabs);
        var search = el('input', { class: 'input', placeholder: 'بحث بالاسم أو رقم العقد…' });
        page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), search])]));
        var card = el('div', { class: 'card' });
        page.appendChild(card);
        function fill() {
          clear(card);
          var term = search.value.trim().toLowerCase();
          var rows = r.items.filter(function (c) { return (status === 'all' || c.status === status) && (!term || (c.employee_name + ' ' + c.reference + ' ' + c.employee_number).toLowerCase().indexOf(term) !== -1); });
          if (!rows.length) { card.appendChild(K.emptyState('لا توجد عقود', null, 'signature')); return; }
          var head = ['رقم العقد', 'الموظف', 'النوع', 'المدة', 'الراتب', 'الحالة'];
          var tb = el('tbody', null, rows.map(function (c) {
            return el('tr', { class: 'row-link', tabindex: '0', onclick: function () { contractActions(c, load); }, onkeydown: function (ev) { if (ev.key === 'Enter') contractActions(c, load); } }, [
              el('td', { class: 'num', dir: 'ltr', style: 'text-align:right', text: c.reference }),
              el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(c.employee_name) }), el('div', null, [el('span', { text: c.employee_name }), el('small', { text: c.job_title || '' })])])),
              el('td', { text: c.kind_label }),
              el('td', { class: 'num', text: fmtDate(c.start_date) + ' ← ' + (c.end_date ? fmtDate(c.end_date) : 'مفتوح') }),
              el('td', { class: 'num', text: c.salary_hidden ? 'مخفي' : c.has_salary ? money(c.total_salary, c.currency_label) : 'لم يُحدد' }),
              el('td', null, K.badge(CST, c.status)),
            ]);
          }));
          card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, head.map(function (h) { return el('th', { text: h }); }))), tb])));
        }
        search.addEventListener('input', UI.debounce(fill, 150));
        fill();
      }
      load();
    };

    // ═════════════ طلبات الموظفين ═════════════
    var RST = { pending: ['جديد', 'badge-info'], in_review: ['قيد المراجعة', 'badge-warning'], approved: ['مقبول', 'badge-success'], completed: ['مكتمل', 'badge-success'], rejected: ['مرفوض', 'badge-danger'], cancelled: ['ملغى', 'badge'] };
    var RTYPE_ICON = { leave: 'calendar', permission: 'clock', advance: 'wallet', letter: 'file', shift_swap: 'refresh', data_update: 'edit', complaint: 'alert', grievance: 'shield', suggestion: 'idea', other: 'message' };
    var RMETA = null;
    function reqMeta() { return RMETA ? Promise.resolve(RMETA) : api('/hr/requests/meta').then(function (m) { RMETA = m; return m; }); }
    function refreshBadge() {
      if (!can('view_hr')) return;
      api('/hr/requests?status=open').then(function (r) {
        var b = document.querySelector('.nav-item[data-route="hr-requests"] .nav-badge');
        if (!b) return;
        b.textContent = String(r.counts.pending || 0);
        b.hidden = !r.counts.pending;
      }).catch(function () { /* ignore */ });
    }
    window.AdminHR.refreshBadge = refreshBadge;
    function fmtWhenAdmin(iso) { return iso ? fmtDate(iso, true) : ''; }

    PAGES['hr-requests'] = function (page, params) {
      var status = params.status || 'open';
      var type = params.type || '';
      function load() {
        Promise.all([api('/hr/requests?status=all'), reqMeta()]).then(function (x) { draw(x[0], x[1]); }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
        refreshBadge();
      }
      function draw(r, m) {
        clear(page);
        page.appendChild(K.pageHead('طلبات الموظفين', 'إجازات واستئذان وسلف وخطابات وشكاوى وتظلمات يقدّمها الموظفون من البوابة. يُشعَر الموظف بكل تغيير في الحالة وبكل رد.'));
        if (m.confidential_hidden) page.appendChild(el('div', { class: 'alert alert-info', style: 'margin-bottom:12px' }, [icon('lock', 18), el('span', { text: 'الشكاوى والتظلمات سرية ولا تظهر إلا لمن يملك صلاحية إدارة الموارد البشرية.' })]));
        var c = r.counts;
        var tabs = el('div', { class: 'status-tabs' });
        [['open', 'المفتوحة', c.pending + c.in_review], ['pending', 'جديدة', c.pending], ['in_review', 'قيد المراجعة', c.in_review], ['closed', 'المغلقة', c.approved + c.rejected + c.completed + c.cancelled], ['all', 'الكل', r.items.length]].forEach(function (t) {
          tabs.appendChild(el('button', { class: 'tab' + (status === t[0] ? ' active' : ''), onclick: function () { status = t[0]; draw(r, m); } }, [t[1], el('span', { class: 'count', text: String(t[2] || 0) })]));
        });
        page.appendChild(tabs);
        var search = el('input', { class: 'input', placeholder: 'بحث بالاسم أو رقم الطلب…' });
        var typeSel = select([['', 'كل الأنواع']].concat(m.types.filter(function (t) { return !(m.confidential_hidden && t.confidential); }).map(function (t) { return [t.key, t.label]; })), type);
        typeSel.addEventListener('change', function () { type = typeSel.value; fill(); });
        page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), search]), typeSel]));
        var card = el('div', { class: 'card' });
        page.appendChild(card);
        var OPEN = { pending: 1, in_review: 1 };
        function fill() {
          clear(card);
          var term = search.value.trim().toLowerCase();
          var rows = r.items.filter(function (q) {
            var okS = status === 'all' || (status === 'open' ? OPEN[q.status] : status === 'closed' ? !OPEN[q.status] : q.status === status);
            return okS && (!type || q.type === type) && (!term || (q.employee_name + ' ' + q.reference + ' ' + q.employee_number + ' ' + q.summary).toLowerCase().indexOf(term) !== -1);
          });
          if (!rows.length) { card.appendChild(K.emptyState(status === 'open' ? 'لا توجد طلبات مفتوحة' : 'لا توجد طلبات', null, 'list')); return; }
          var tb = el('tbody', null, rows.map(function (q) {
            var open = function () { openRequest(q.id, load); };
            return el('tr', { class: 'row-link', tabindex: '0', onclick: open, onkeydown: function (ev) { if (ev.key === 'Enter') open(); } }, [
              el('td', { class: 'num', dir: 'ltr', style: 'text-align:right', text: q.reference }),
              el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: K.initials(q.employee_name) }), el('div', null, [el('span', { text: q.employee_name }), el('small', { text: q.employee_number + (q.department_name ? ' · ' + q.department_name : '') })])])),
              el('td', null, el('span', { class: 'req-type' }, [icon(RTYPE_ICON[q.type] || 'list', 15), q.type_label])),
              el('td', { class: 'req-sum', text: q.summary || '—' }),
              el('td', { class: 'num subtle', text: fmtDate(q.created_at) }),
              el('td', null, [K.badge(RST, q.status), q.comments ? el('span', { class: 'subtle req-cm', title: 'ردود' }, [icon('message', 13), String(q.comments)]) : null]),
            ]);
          }));
          card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['رقم الطلب', 'الموظف', 'النوع', 'التفاصيل', 'التاريخ', 'الحالة'].map(function (h) { return el('th', { text: h }); }))), tb])));
        }
        search.addEventListener('input', UI.debounce(fill, 150));
        fill();
      }
      load();
    };

    function fieldVal(f, v) {
      if (v == null || v === '') return null;
      if (f.type === 'select') return f.options[v] || v;
      if (f.type === 'date') return fmtDate(v);
      if (f.type === 'number') return fmt(Number(v));
      return String(v);
    }
    function openRequest(id, onChange) {
      var backdrop = el('div', { class: 'drawer-backdrop' });
      var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'طلب موظف' }, K.loading());
      function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
      function onKey(e) { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close(); }
      backdrop.addEventListener('click', close);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(backdrop); document.body.appendChild(drawer);
      function changed() { if (onChange) onChange(); refreshBadge(); load(); }
      function load() {
        Promise.all([api('/hr/requests/' + id), reqMeta()]).then(function (x) { draw(x[0], x[1]); }).catch(function (e) { clear(drawer); drawer.appendChild(K.errorBox(e)); });
      }
      function draw(d, m) {
        clear(drawer);
        var q = d.request;
        var t = m.types.filter(function (x) { return x.key === q.type; })[0] || { fields: [], details: { label: 'التفاصيل' } };
        drawer.appendChild(el('div', { class: 'drawer-head' }, [
          el('span', { class: 'icon-badge' + (q.confidential ? ' navy' : '') }, icon(RTYPE_ICON[q.type] || 'list', 20)),
          el('div', { style: 'flex:1;min-width:0' }, [el('h3', { text: q.type_label + ' — ' + q.employee_name }), el('div', { class: 'meta' }, [
            el('span', { class: 'num', text: q.reference }), el('span', { class: 'num', text: q.employee_number }), el('span', { text: q.job_title || q.department_name || '' }), K.badge(RST, q.status),
            q.confidential ? el('span', { class: 'badge badge-navy', text: 'سري' }) : null,
          ])]),
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18)),
        ]));
        var body = el('div', { class: 'drawer-body' });
        drawer.appendChild(body);

        var rows = [['تاريخ التقديم', fmtWhenAdmin(q.created_at)]];
        t.fields.forEach(function (f) { var v = fieldVal(f, q.data[f.key]); if (v) rows.push([f.label, v]); });
        if (q.type === 'leave') rows.push(['عدد الأيام', String(q.data.days) + (q.data.requested_days ? ' (طلب ' + q.data.requested_days + ')' : '')]);
        var info = el('div', null, [
          el('dl', { class: 'kv' }, rows.map(function (r) { return el('div', null, [el('dt', { text: r[0] }), el('dd', { text: r[1] })]); })),
          q.details ? el('div', { class: 'req-details' }, [el('span', { class: 'subtle', text: t.details.label }), el('p', { text: q.details })]) : null,
          q.attachment ? el('div', { class: 'doc-tools', style: 'margin-top:12px' }, [
            el('a', { class: 'btn btn-secondary btn-sm', href: '/api/admin/hr/requests/' + q.id + '/attachment', target: '_blank', rel: 'noopener' }, [icon('eye', 15), 'عرض المرفق']),
            el('a', { class: 'btn btn-ghost btn-sm', href: '/api/admin/hr/requests/' + q.id + '/attachment?download=1' }, [icon('download', 15), 'تنزيل']),
          ]) : null,
        ]);
        body.appendChild(K.panel('تفاصيل الطلب', null, info));

        if (d.leave_balance && d.leave_balance.entitled != null) {
          var b = d.leave_balance;
          body.appendChild(el('div', { class: 'alert alert-info' }, [icon('calendar', 18), el('span', { text: 'رصيد الإجازة السنوية ' + b.year + ': المستحق ' + b.entitled + ' · المعتمد ' + b.used + ' · قيد الطلب ' + b.pending + ' · المتبقي ' + b.remaining + ' يوماً.' })]));
        }
        if (q.decision_note || q.decided_at) {
          body.appendChild(el('div', { class: 'alert ' + (q.status === 'rejected' ? 'alert-danger' : 'alert-success') }, [icon(q.status === 'rejected' ? 'x' : 'check', 18),
            el('span', { text: 'القرار: ' + RST[q.status][0] + (q.decided_by_name ? ' — ' + q.decided_by_name : '') + (q.decided_at ? ' · ' + fmtWhenAdmin(q.decided_at) : '') + (q.decision_note ? '\n' + q.decision_note : '') })]));
        }

        // الإجراءات
        var openSt = q.status === 'pending' || q.status === 'in_review';
        if (openSt && can('manage_hr')) {
          var acts = el('div', { class: 'req-actions' });
          if (q.status === 'pending') acts.appendChild(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { setStatus('in_review'); } }, [icon('eye', 15), 'بدء المراجعة']));
          q.outcomes.forEach(function (o) {
            acts.appendChild(el('button', { class: 'btn btn-sm ' + (o === 'rejected' ? 'btn-danger-ghost' : 'btn-primary'), onclick: function () { decide(o); } }, [icon(o === 'rejected' ? 'x' : 'check', 15), o === 'approved' ? 'موافقة' : o === 'completed' ? 'تم الإنجاز' : 'رفض']));
          });
          body.appendChild(K.panel('القرار', 'يصل الموظفَ إشعار بكل تغيير في الحالة.', acts));
        }

        // سجل المتابعة
        var tl = el('ol', { class: 'req-timeline' }, [el('li', null, [el('strong', { text: q.employee_name + ' قدّم الطلب' }), el('span', { class: 'subtle', text: fmtWhenAdmin(q.created_at) })])]
          .concat(d.events.map(function (ev) {
            var who = ev.author === 'employee' ? q.employee_name : ev.author_name;
            var title = ev.kind === 'status' ? who + ': ' + (ev.to_status === 'cancelled' ? 'ألغى الطلب' : 'الحالة ← ' + ev.to_status_label) : who;
            return el('li', { class: (ev.author === 'employee' ? 'emp' : 'hr') + (ev.internal ? ' internal' : '') }, [
              el('strong', null, [title, ev.internal ? el('span', { class: 'badge', text: 'داخلي' }) : null]),
              ev.body && !(ev.kind === 'status' && ev.to_status === 'cancelled') ? el('p', { text: ev.body }) : null,
              el('span', { class: 'subtle', text: fmtWhenAdmin(ev.created_at) }),
            ]);
          })));
        var replyBox = null;
        if (can('manage_hr')) {
          var ta = el('textarea', { class: 'textarea', rows: 3, maxlength: 2000, placeholder: 'اكتب رداً للموظف أو ملاحظة داخلية…' });
          var internal = el('input', { type: 'checkbox' });
          var send = el('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: function () {
            if (ta.value.trim().length < 1) { ta.focus(); return; }
            UI.setBusy(send, true);
            api('/hr/requests/' + q.id + '/comments', { method: 'POST', body: { body: ta.value.trim(), internal: internal.checked } })
              .then(function () { UI.toast(internal.checked ? 'حُفظت الملاحظة الداخلية.' : 'أُرسل الرد للموظف.', 'success'); changed(); })
              .catch(function (e) { toast(e); UI.setBusy(send, false); });
          } }, [icon('message', 15), 'إرسال']);
          replyBox = el('div', { class: 'req-reply' }, [ta, el('div', { class: 'req-reply-foot' }, [el('label', { class: 'checkbox' }, [internal, el('span', { text: 'ملاحظة داخلية (لا يراها الموظف)' })]), send])]);
        }
        body.appendChild(K.panel('المتابعة والردود', null, el('div', null, [tl, replyBox])));

        if (d.other_requests && d.other_requests.length) {
          body.appendChild(K.panel('طلبات أخرى للموظف', null, el('div', { class: 'req-others' }, d.other_requests.map(function (o) {
            return el('button', { type: 'button', class: 'req-other', onclick: function () { id = o.id; load(); } }, [
              el('span', { class: 'num', text: o.reference }), el('span', { text: o.type_label + (o.summary ? ' · ' + o.summary : '') }), K.badge(RST, o.status),
            ]);
          }))));
        }

        function setStatus(to, note, days) {
          return api('/hr/requests/' + q.id + '/status', { method: 'POST', body: { status: to, note: note || '', days: days } })
            .then(function () { UI.toast('تم تحديث حالة الطلب وإشعار الموظف.', 'success'); changed(); });
        }
        function decide(o) {
          var note = el('textarea', { class: 'textarea', rows: 3, maxlength: 2000, placeholder: o === 'rejected' ? 'سبب الرفض (يظهر للموظف)' : 'ملاحظة للموظف (اختياري)' });
          var daysIn = q.type === 'leave' && o === 'approved' ? input(q.data.days, { type: 'number', min: 1, max: 365 }) : null;
          UI.modal({ title: (o === 'approved' ? 'الموافقة على ' : o === 'completed' ? 'إنجاز ' : 'رفض ') + q.reference, body: el('div', { class: 'form-grid' }, [
            daysIn ? field('عدد أيام الإجازة المعتمدة', daysIn, { full: true, hint: 'عدّلها إن استبعدت أيام العطل.' }) : null,
            field(o === 'rejected' ? 'سبب الرفض' : 'ملاحظة', note, { full: true }),
          ]), actions: [
            { label: o === 'rejected' ? 'رفض الطلب' : 'تأكيد', class: o === 'rejected' ? 'btn-danger' : 'btn-primary', onClick: function () {
              if (o === 'rejected' && !note.value.trim()) { toast(new Error('اذكر سبب الرفض.')); return false; }
              return setStatus(o, note.value.trim(), daysIn ? daysIn.value : undefined).catch(function (e) { toast(e); return false; });
            } },
            { label: 'إلغاء', class: 'btn-ghost' },
          ] });
        }
      }
      load();
    }

    // ═════════════ الإشعارات والتعاميم ═════════════
    PAGES['hr-notify'] = function (page) {
      function load() {
        Promise.all([api('/hr/notifications'), api('/hr/employees')]).then(function (r) { draw(r[0].items, r[1].items); }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(hist, emps) {
        clear(page);
        page.appendChild(K.pageHead('الإشعارات والتعاميم', 'تصل الإشعارات إلى بوابة الموظف، وإلى جواله إن فعّل الإشعارات.'));
        var withAcc = emps.filter(function (e) { return e.is_active && e.has_account && e.account_enabled; });
        if (can('manage_portal')) {
          var to = select([['all', 'كل الموظفين الذين لديهم حساب (' + withAcc.length + ')'], ['some', 'موظفون محددون']], 'all');
          var picks = el('div', { class: 'pick-list', hidden: true }, withAcc.map(function (e) {
            return el('label', { class: 'checkbox' }, [el('input', { type: 'checkbox', value: String(e.id) }), el('span', { text: e.full_name + ' — ' + (e.department_name || '') })]);
          }));
          to.addEventListener('change', function () { picks.hidden = to.value !== 'some'; });
          var title = input('', { maxlength: 120, placeholder: 'مثال: تحديث جدول الدوام' });
          var body = el('textarea', { class: 'textarea', maxlength: 1000, placeholder: 'نص الإشعار', style: 'min-height:90px' });
          var send = el('button', { class: 'btn btn-primary' }, [icon('bell', 16), 'إرسال']);
          send.addEventListener('click', function () {
            var b = { title: title.value, body: body.value };
            if (to.value === 'all') b.to = 'all';
            else b.employee_ids = Array.prototype.slice.call(picks.querySelectorAll('input:checked')).map(function (x) { return Number(x.value); });
            UI.setBusy(send, true, 'جارٍ الإرسال…');
            api('/hr/notifications', { method: 'POST', body: b }).then(function (r) {
              UI.toast('أُرسل إلى ' + r.count + ' موظف' + (r.pushed ? '، ووصل إلى ' + r.pushed + ' جهاز.' : '.'), 'success'); load();
            }).catch(function (e) { toast(e); UI.setBusy(send, false); });
          });
          if (!withAcc.length) page.appendChild(el('div', { class: 'alert alert-warning', style: 'margin-bottom:12px' }, [icon('info', 18), el('span', { text: 'لا يوجد موظفون لديهم حساب في البوابة بعد. أنشئ الحسابات من «ملفات الموظفين» ← تبويب «البوابة والإشعارات».' })]));
          page.appendChild(K.panel('إشعار جديد', null, el('div', { class: 'form-grid' }, [field('المستلمون', to), field('العنوان', title), el('div', { class: 'field full' }, picks), field('النص', body, { full: true }), el('div', null, send)])));
          page.appendChild(el('div', { style: 'height:14px' }));
        }
        var tb = el('tbody', null, hist.map(function (h) {
          return el('tr', null, [el('td', null, [el('strong', { text: h.title }), h.body ? el('div', { class: 'muted', style: 'font-size:12.5px', text: h.body }) : null]),
            el('td', { text: { announcement: 'تعميم', contract: 'عقد', document: 'مستند' }[h.kind] || h.kind }),
            el('td', { class: 'num', text: h.read_count + ' / ' + h.recipients }), el('td', { text: h.sent_by || 'النظام' }), el('td', { class: 'num', text: fmtDate(h.created_at, true) })]);
        }));
        page.appendChild(K.panel('السجل', 'المقروء / المستلمون', hist.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الإشعار', 'النوع', 'قُرئ', 'المرسل', 'التاريخ'].map(function (x) { return el('th', { text: x }); }))), tb])) : K.emptyState('لا توجد إشعارات بعد', null, 'bell')));
      }
      load();
    };

    // ═════════════ قالب العقد والإعدادات ═════════════
    PAGES['hr-settings'] = function (page) {
      api('/hr/settings').then(function (r) {
        clear(page);
        var edit = can('manage_hr');
        page.appendChild(K.pageHead('قالب العقد والإعدادات', 'بيانات الشركة والقيم الافتراضية ونص بنود عقد العمل.'));
        page.appendChild(el('div', { class: 'alert alert-warning', style: 'margin-bottom:14px' }, [icon('alert', 18), el('span', { text: 'نص العقد مسودة عامة مبنية على المتعارف عليه في عقود العمل وقانون العمل اليمني. يجب مراجعته من مستشار قانوني قبل اعتماده، وكل البنود قابلة للتعديل هنا.' })]));
        var s = r.settings, f = {};
        function inp(k, attrs) { f[k] = input(s[k], Object.assign({ disabled: !edit }, attrs || {})); return f[k]; }
        f.hr_currency = select(pairs(r.currencies), s.hr_currency, { disabled: !edit });
        var saveS = el('button', { class: 'btn btn-primary btn-sm', hidden: !edit }, 'حفظ البيانات');
        saveS.addEventListener('click', function () {
          var b = {}; Object.keys(f).forEach(function (k) { b[k] = f[k].value; });
          api('/hr/settings', { method: 'PATCH', body: { settings: b } }).then(function () { UI.toast('تم الحفظ.', 'success'); META = null; }).catch(toast);
        });
        page.appendChild(K.panel('بيانات الشركة في العقود', 'تظهر في تمهيد العقد وخانة التوقيع. الحقول الفارغة تُطبع فراغاً للتعبئة اليدوية.', el('div', { class: 'form-grid' }, [
          field('الاسم القانوني للشركة', inp('hr_company_legal_name', { maxlength: 200 })), field('رقم السجل التجاري', inp('hr_commercial_reg', { maxlength: 60, dir: 'ltr' })),
          field('عنوان الشركة', inp('hr_company_address', { maxlength: 200 })), field('مقر العمل الافتراضي', inp('hr_work_location', { maxlength: 200 })),
          field('اسم من يوقّع عن الشركة', inp('hr_signatory_name', { maxlength: 120 })), field('صفته', inp('hr_signatory_title', { maxlength: 120 })),
        ]), { action: saveS }));
        page.appendChild(el('div', { style: 'height:14px' }));
        var saveD = el('button', { class: 'btn btn-primary btn-sm', hidden: !edit }, 'حفظ القيم');
        saveD.addEventListener('click', function () { saveS.click(); });
        page.appendChild(K.panel('القيم الافتراضية للعقود الجديدة', 'تُستخدم عند إنشاء عقد، ويمكن تغييرها لكل عقد. راجعها مع سياسة الشركة.', el('div', { class: 'form-grid' }, [
          field('عملة الرواتب', f.hr_currency), field('ساعات العمل الأسبوعية', inp('hr_weekly_hours', { type: 'number', min: 1, max: 84 })),
          field('الإجازة السنوية (يوم)', inp('hr_annual_leave_days', { type: 'number', min: 0, max: 90 })), field('مدة الإخطار قبل الإنهاء (يوم)', inp('hr_notice_days', { type: 'number', min: 0, max: 180 })),
          field('فترة التجربة الافتراضية (شهر)', inp('hr_probation_months', { type: 'number', min: 0, max: 12 })),
        ]), { action: saveD }));
        page.appendChild(el('div', { style: 'height:14px' }));
        page.appendChild(templateEditor(r, edit));
      }).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, K.route)); });
    };

    function templateEditor(r, edit) {
      var tpl = JSON.parse(JSON.stringify(r.template));
      var wrap = el('div');
      var condOpts = pairs(r.conditions);
      function draw() {
        clear(wrap);
        var title = input(tpl.title, { maxlength: 80, disabled: !edit });
        title.addEventListener('input', function () { tpl.title = title.value; });
        var pre = el('textarea', { class: 'textarea', maxlength: 4000, disabled: !edit, style: 'min-height:130px' }); pre.value = tpl.preamble || '';
        pre.addEventListener('input', function () { tpl.preamble = pre.value; });
        wrap.appendChild(el('div', { class: 'form-grid' }, [field('عنوان العقد', title), el('div'), field('التمهيد (أطراف العقد)', pre, { full: true })]));
        tpl.clauses.forEach(function (c, i) {
          var t = input(c.title, { maxlength: 120, disabled: !edit });
          var w = select(condOpts, c.when || 'always', { disabled: !edit });
          var b = el('textarea', { class: 'textarea', maxlength: 4000, disabled: !edit, style: 'min-height:' + Math.min(260, 60 + Math.ceil(c.body.length / 90) * 22) + 'px' }); b.value = c.body;
          t.addEventListener('input', function () { c.title = t.value; }); w.addEventListener('change', function () { c.when = w.value; }); b.addEventListener('input', function () { c.body = b.value; });
          var tools = edit ? el('div', { class: 'clause-tools' }, [
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'لأعلى', disabled: i === 0, onclick: function () { tpl.clauses.splice(i - 1, 0, tpl.clauses.splice(i, 1)[0]); draw(); } }, '↑'),
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'لأسفل', disabled: i === tpl.clauses.length - 1, onclick: function () { tpl.clauses.splice(i + 1, 0, tpl.clauses.splice(i, 1)[0]); draw(); } }, '↓'),
            el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: 'حذف البند', onclick: function () { tpl.clauses.splice(i, 1); draw(); } }, icon('trash', 15)),
          ]) : null;
          wrap.appendChild(el('div', { class: 'clause-edit' }, [el('div', { class: 'clause-head' }, [el('span', { class: 'clause-no', text: String(i + 1) }), t, w, tools]), b]));
        });
        if (edit) {
          wrap.appendChild(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { tpl.clauses.push({ title: 'بند جديد', when: 'always', body: '' }); draw(); } }, [icon('plus', 15), 'إضافة بند']));
        }
      }
      draw();
      var vars = el('div', { class: 'chips var-chips' }, Object.keys(r.variables).map(function (k) {
        return el('button', { type: 'button', class: 'badge', title: 'نسخ', onclick: function () { copyText('{{' + k + '}}'); } }, r.variables[k] + ' {{' + k + '}}');
      }));
      var actions = edit ? el('div', { style: 'display:flex;gap:8px' }, [
        el('button', { class: 'btn btn-secondary btn-sm', onclick: function () {
          UI.confirm('استعادة القالب الافتراضي', 'سيُستبدل القالب الحالي بالقالب الافتراضي. العقود الموجودة لا تتأثر.', 'استعادة', true).then(function (ok) {
            if (ok) api('/hr/settings', { method: 'PATCH', body: { template: null } }).then(function () { UI.toast('تمت الاستعادة.', 'success'); K.route(); }).catch(toast);
          });
        } }, 'استعادة الافتراضي'),
        el('button', { class: 'btn btn-primary btn-sm', onclick: function () {
          api('/hr/settings', { method: 'PATCH', body: { template: tpl } }).then(function () { UI.toast('تم حفظ القالب. يُطبَّق على العقود الجديدة فقط.', 'success'); }).catch(toast);
        } }, 'حفظ القالب'),
      ]) : null;
      return K.panel('بنود عقد العمل' + (r.custom_template ? ' (معدّل)' : ' (الافتراضي)'), 'يُحفظ نص البنود داخل كل عقد عند إنشائه، فتعديل القالب لا يغيّر العقود السابقة. البند المشروط يظهر فقط عند تحقق شرطه.', el('div', { class: 'tpl-editor' }, [
        el('div', { class: 'alert alert-info' }, [icon('info', 18), el('div', null, [el('div', { text: 'المتغيرات تُعبّأ تلقائياً من ملف الموظف والعقد. انقر على متغير لنسخه:' }), vars])]),
        wrap,
      ]), { action: actions });
    }
  };
})();
