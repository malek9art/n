/* بوابة المندوب داخل بوابة الموظف (#/agent): العهدة الحالية، ملخص اليوم (مع مشاركته)، عمليات اليوم وتعديلها/إلغاؤها، العملاء المدينون، تسجيل العمليات (تحصيل، إيداع، سحب، مصروف،
   تسليم لزميل، تسليم خارجي، طلب عهدة، بلاغ إيداع فاشل)، الرد على طلبات العهدة الواردة، كشف الحساب، وإشعارات نظام المناديب.
   كل عملية تُنفَّذ في الخادم بهوية المندوب نفسه في نظام المناديب وبنفس قيوده. */
(function () {
  'use strict';
  var P = window.EmpPortal; if (!P) return;
  var el = UI.el, icon = UI.icon;
  var moneyFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  function money(n) { return moneyFmt.format(Number(n) || 0) + ' ر.س'; }
  function signed(n) { n = Number(n) || 0; return (n < 0 ? '−' : '') + money(Math.abs(n)); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  var TR_STATUS = { pending: 'بانتظار الرد', approved: 'مقبول', accepted: 'مقبول', rejected: 'مرفوض', cancelled: 'ملغى' };
  var TR_BADGE = { pending: 'badge-warning', approved: 'badge-success', accepted: 'badge-success', rejected: 'badge-danger' };
  var FD_STATUS = { pending: 'معلّق', claimed: 'قيد المطالبة', bank_processing: 'إجراءات البنك', partial_refund: 'استرداد جزئي', refunded: 'تم الاسترداد', rejected: 'مرفوض' };
  var FD_BADGE = { pending: 'badge-warning', refunded: 'badge-success', rejected: 'badge-danger' };
  var data = null;

  // ───────── نموذج عام داخل نافذة ─────────
  // fields: [{ name, label, type: text|number|select|date|time|textarea, options:[{value,label}], required, hint, value, dir, show(values) }]
  function formDialog(title, intro, fields, submit) {
    var key = uuid(); // مفتاح واحد لكل نافذة: إعادة الإرسال لا تُسجّل العملية مرتين
    var inputs = {}; var wraps = {};
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var note = el('div', { class: 'ag-warn', role: 'status', hidden: true });
    var body = el('form', { class: 'emp-form', novalidate: true, onsubmit: function (e) { e.preventDefault(); } }, [intro ? el('p', { class: 'subtle', text: intro }) : null]);
    fields.forEach(function (f) {
      var id = 'agf-' + f.name; var input;
      if (f.type === 'select') {
        input = el('select', { class: 'select', id: id, name: f.name }, [el('option', { value: '', text: f.placeholder || '— اختر —' })].concat((f.options || []).map(function (o) {
          return el('option', { value: o.value, text: o.label });
        })));
      } else if (f.type === 'textarea') {
        input = el('textarea', { class: 'textarea', id: id, name: f.name, rows: 2, maxlength: 300 });
      } else {
        input = el('input', { class: 'input', id: id, name: f.name, type: f.type === 'number' ? 'text' : f.type || 'text', inputmode: f.type === 'number' ? 'decimal' : null,
          dir: f.dir || (f.type === 'number' || f.type === 'date' || f.type === 'time' ? 'ltr' : null), maxlength: f.max || 120, autocomplete: 'off' });
      }
      if (f.value != null) input.value = f.value;
      inputs[f.name] = input;
      var hint = f.hint ? el('span', { class: 'hint', text: typeof f.hint === 'function' ? '' : f.hint }) : null;
      wraps[f.name] = el('div', { class: 'field' }, [el('label', { class: 'label', for: id }, [f.label, f.required ? el('span', { class: 'req', text: ' *' }) : null]), input, hint]);
      wraps[f.name]._hint = hint;
      body.appendChild(wraps[f.name]);
    });
    body.appendChild(note); body.appendChild(err);
    function values() { var v = {}; Object.keys(inputs).forEach(function (k) { v[k] = inputs[k].value.trim(); }); return v; }
    function refresh() {
      var v = values();
      fields.forEach(function (f) {
        if (f.show) wraps[f.name].hidden = !f.show(v);
        if (typeof f.hint === 'function' && wraps[f.name]._hint) wraps[f.name]._hint.textContent = f.hint(v) || '';
      });
      note.hidden = true; confirmed = false;
    }
    var confirmed = false;
    Object.keys(inputs).forEach(function (k) { inputs[k].addEventListener('input', refresh); inputs[k].addEventListener('change', refresh); });
    refresh();
    return UI.modal({ title: title, body: body, actions: [
      { label: 'حفظ', class: 'btn-primary', onClick: function (btn) {
        err.hidden = true;
        var v = values();
        for (var i = 0; i < fields.length; i++) {
          var f = fields[i];
          if (f.show && !f.show(v)) { v[f.name] = ''; continue; }
          if (f.required && !v[f.name]) { err.textContent = 'أكمل حقل «' + f.label + '».'; err.hidden = false; inputs[f.name].focus(); return false; }
          if (f.type === 'number' && v[f.name]) {
            var n = Number(v[f.name].replace(/,/g, '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); }));
            if (!(n > 0)) { err.textContent = 'أدخل مبلغاً صحيحاً أكبر من صفر.'; err.hidden = false; inputs[f.name].focus(); return false; }
            v[f.name] = Math.round(n * 100) / 100;
          }
        }
        var w = submit.warn ? submit.warn(v) : null;
        if (w && !confirmed) { note.textContent = w + ' اضغط «حفظ» مرة أخرى للتأكيد.'; note.hidden = false; confirmed = true; return false; }
        UI.setBusy(btn, true, ' جارٍ الحفظ…');
        // العمليات ذات المفتاح تُعاد تلقائياً عند انقطاع الشبكة (الخادم لا يكررها)
        var run = submit.noRetry ? submit.send(v, key) : withRetry(function () { return submit.send(v, key); }, btn);
        return run.then(function (r) {
          UI.setBusy(btn, false);
          if (v.amount) lastReceipt = { title: title, amount: v.amount, at: new Date(), duplicate: !!(r && r.duplicate) };
          return r || true;
        }, function (e) {
          UI.setBusy(btn, false);
          err.textContent = e.network ? (submit.noRetry ? 'تعذّر الاتصال بالخادم. تحقق من الشبكة ثم حاول مرة أخرى.' : 'لم يصل الطلب بسبب انقطاع الشبكة. تحقق من الاتصال ثم اضغط «حفظ» مرة أخرى — لن تُسجَّل العملية مرتين.') : e.message;
          err.hidden = false; return false;
        });
      } },
      { label: 'إلغاء', class: 'btn-ghost', value: null },
    ] });
  }
  /** إعادة المحاولة تلقائياً عند انقطاع الشبكة بنفس مفتاح العملية */
  function withRetry(fn, btn) {
    var delays = [1200, 3000];
    function attempt(i) {
      return fn().catch(function (e) {
        if (!e || !e.network || i >= delays.length) throw e;
        if (btn) UI.setBusy(btn, true, ' إعادة المحاولة…');
        return new Promise(function (res) { window.setTimeout(res, delays[i]); }).then(function () { return attempt(i + 1); });
      });
    }
    return attempt(0);
  }
  var lastReceipt = null;
  function done(msg, r) {
    if (!lastReceipt) { // الإيصال داخل الصفحة يغني عن التنبيه
      if (r && r.duplicate) UI.toast('هذه العملية مسجّلة مسبقاً.', 'info');
      else UI.toast(msg, 'success');
    }
    var w = r && r.result && r.result.ceiling_warning;
    if (w) UI.toast('تنبيه: تجاوزت إيداعات اليوم سقف هذا الحساب البنكي بمقدار ' + money(w.over_by) + '.', 'error');
    page();
  }
  function post(path, body) { return P.api(path, { method: 'POST', body: body }); }
  function txSend(type, build) { return function (v, key) { var b = build(v); b.type = type; b.key = key; return post('/agent/tx', b); }; }
  function opts(list, label) { return list.map(function (x) { return { value: x.id, label: label(x) }; }); }

  // ───────── العمليات ─────────
  var ACTIONS = [
    { id: 'collection', label: 'تحصيل', ic: 'download', sub: 'من عميل لصالح شركة أو من عميل مدين', run: function (preset) {
      var comps = data.companies; var debs = data.debtors;
      var pre = preset && preset.debtor_id ? preset.debtor_id : null;
      var kinds = [];
      if (comps.length) kinds.push({ value: 'company', label: 'لصالح شركة' });
      if (debs.length) kinds.push({ value: 'debtor', label: 'من عميل مدين مسند إليّ' });
      if (!kinds.length) return UI.toast('لا توجد شركات أو عملاء مدينون متاحون لك.', 'error');
      var debtOf = function (id) { var d = debs.filter(function (x) { return x.id === id; })[0]; return d ? d.debt : null; };
      formDialog('تسجيل تحصيل', 'يُضاف المبلغ إلى عهدتك.', [
        { name: 'kind', label: 'نوع التحصيل', type: 'select', options: kinds, value: pre ? 'debtor' : kinds[0].value, required: true },
        { name: 'company_id', label: 'الشركة', type: 'select', options: opts(comps, function (c) { return c.name; }), required: true, show: function (v) { return v.kind === 'company'; } },
        { name: 'customer_name', label: 'اسم العميل', show: function (v) { return v.kind === 'company'; } },
        { name: 'debtor_id', label: 'العميل المدين', type: 'select', options: opts(debs, function (d) { return d.name + ' — المتبقي ' + money(d.debt); }), value: pre, required: true, show: function (v) { return v.kind === 'debtor'; } },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], {
        warn: function (v) { var d = v.kind === 'debtor' ? debtOf(v.debtor_id) : null; return d != null && v.amount > d ? 'المبلغ (' + money(v.amount) + ') أكبر من دين العميل (' + money(d) + ').' : null; },
        send: txSend('collection', function (v) { return v.kind === 'company' ? { company_id: v.company_id, customer_name: v.customer_name, amount: v.amount, details: v.details } : { debtor_id: v.debtor_id, amount: v.amount, details: v.details }; }),
      }).then(function (r) { if (r) done('سُجّل التحصيل.', r); });
    } },
    { id: 'deposit', label: 'إيداع بنكي', ic: 'building', sub: 'إيداع نقد من عهدتك في حساب بنكي', run: function () {
      var banks = data.banks.filter(function (b) { return b.has_company; });
      if (!banks.length) return UI.toast('لا توجد حسابات بنكية متاحة لك.', 'error');
      var bankOf = function (id) { return banks.filter(function (b) { return b.id === id; })[0]; };
      formDialog('تسجيل إيداع بنكي', 'يُخصم المبلغ من عهدتك.', [
        { name: 'bank_account_id', label: 'الحساب البنكي', type: 'select', options: opts(banks, function (b) { return b.name + (b.account_number ? ' — ' + b.account_number : ''); }), required: true,
          hint: function (v) { var b = bankOf(v.bank_account_id); return b && b.ceiling > 0 ? 'سقف اليوم ' + money(b.ceiling) + ' · المُودَع اليوم ' + money(b.used_today) + ' · المتبقي ' + money(Math.max(0, b.ceiling - b.used_today)) : ''; } },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], {
        warn: function (v) { var b = bankOf(v.bank_account_id); return b && b.ceiling > 0 && b.used_today + v.amount > b.ceiling ? 'هذا الإيداع يتجاوز السقف اليومي للحساب بمقدار ' + money(b.used_today + v.amount - b.ceiling) + '.' : null; },
        send: txSend('deposit', function (v) { return { bank_account_id: v.bank_account_id, amount: v.amount, details: v.details }; }),
      }).then(function (r) { if (r) done('سُجّل الإيداع.', r); });
    } },
    { id: 'bank_withdrawal', label: 'سحب بنكي', ic: 'upload', sub: 'نقد استلمته من البنك يُضاف لعهدتك', run: function () {
      var banks = data.banks.filter(function (b) { return b.has_company; });
      if (!banks.length) return UI.toast('لا توجد حسابات بنكية متاحة لك.', 'error');
      formDialog('تسجيل سحب بنكي', 'يُضاف المبلغ إلى عهدتك.', [
        { name: 'bank_account_id', label: 'الحساب البنكي', type: 'select', options: opts(banks, function (b) { return b.name + (b.account_number ? ' — ' + b.account_number : ''); }), required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], { send: txSend('bank_withdrawal', function (v) { return { bank_account_id: v.bank_account_id, amount: v.amount, details: v.details }; }) })
        .then(function (r) { if (r) done('سُجّل السحب.', r); });
    } },
    { id: 'expense', label: 'مصروف', ic: 'wallet', sub: 'مصروف دفعته من عهدتك', run: function () {
      var types = Object.keys(data.expense_types).map(function (k) { return { value: k, label: data.expense_types[k] }; }).concat([{ value: 'OTHER', label: 'أخرى (اكتب النوع)' }]);
      formDialog('تسجيل مصروف', 'يُخصم المبلغ من عهدتك.', [
        { name: 'expense_type', label: 'نوع المصروف', type: 'select', options: types, required: true },
        { name: 'other', label: 'اكتب نوع المصروف', required: true, max: 40, show: function (v) { return v.expense_type === 'OTHER'; } },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'التفاصيل', type: 'textarea' },
      ], { send: txSend('expense', function (v) { return { expense_type: v.expense_type === 'OTHER' ? v.other : v.expense_type, amount: v.amount, details: v.details }; }) })
        .then(function (r) { if (r) done('سُجّل المصروف.', r); });
    } },
    { id: 'delivery', label: 'تسليم لزميل', ic: 'users', sub: 'تسليم عهدة مباشرة لمستخدم آخر', run: function () {
      if (!data.users.length) return UI.toast('لا يوجد مستخدمون متاحون للتسليم.', 'error');
      formDialog('تسليم عهدة لزميل', 'يُخصم المبلغ من عهدتك ويُضاف لعهدة المستلم فوراً، ويصله إشعار.', [
        { name: 'to_user_id', label: 'المستلم', type: 'select', options: opts(data.users, function (u) { return u.name; }), required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], { send: txSend('delivery', function (v) { return { to_user_id: v.to_user_id, amount: v.amount, details: v.details }; }) })
        .then(function (r) { if (r) done('تم التسليم.', r); });
    } },
    { id: 'request', label: 'طلب عهدة', ic: 'inbox', sub: 'اطلب مبلغاً من زميل (يقبله أو يرفضه)', run: function () {
      if (!data.users.length) return UI.toast('لا يوجد مستخدمون متاحون.', 'error');
      formDialog('طلب عهدة من زميل', 'يصل الطلب إلى الزميل، وعند قبوله يُحوَّل المبلغ من عهدته إلى عهدتك.', [
        { name: 'to_user_id', label: 'المطلوب منه', type: 'select', options: opts(data.users, function (u) { return u.name; }), required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'reason', label: 'السبب', type: 'textarea' },
      ], { noRetry: true, send: function (v) { return post('/agent/requests', { to_user_id: v.to_user_id, amount: v.amount, reason: v.reason }); } })
        .then(function (r) { if (r) done('أُرسل الطلب.', null); });
    } },
    { id: 'external_handover', label: 'تسليم خارجي', ic: 'share', sub: 'تسليم عهدة لحساب تسوية العملاء أو الصندوق', run: function () {
      formDialog('تسليم عهدة خارجي', 'يُخصم المبلغ من عهدتك ويُقيَّد على الجهة المختارة.', [
        { name: 'destination', label: 'الجهة', type: 'select', options: [{ value: 'debtor_settlement', label: 'حساب تسوية العملاء' }, { value: 'general_fund', label: 'الصندوق الرئيسي' }], value: 'debtor_settlement', required: true },
        { name: 'party', label: 'اسم الشخص/الجهة المستلمة', required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
      ], { send: txSend('external_handover', function (v) { return { destination: v.destination, party: v.party, amount: v.amount }; }) })
        .then(function (r) { if (r) done('سُجّل التسليم.', r); });
    } },
    { id: 'failed', label: 'إيداع فاشل', ic: 'alert', sub: 'بلّغ عن إيداع لم يصل للحساب', run: function () {
      if (!data.banks.length) return UI.toast('لا توجد حسابات بنكية متاحة لك.', 'error');
      formDialog('بلاغ إيداع فاشل', 'يصل البلاغ إلى الإدارة لمتابعته مع البنك. لا يتغير رصيدك حتى يُسترد المبلغ.', [
        { name: 'bank_account_id', label: 'الحساب البنكي', type: 'select', options: opts(data.banks, function (b) { return b.name + (b.account_number ? ' — ' + b.account_number : ''); }), required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'date', label: 'تاريخ الإيداع', type: 'date', value: data.date, required: true },
        { name: 'time', label: 'الوقت', type: 'time' },
        { name: 'branch_name', label: 'اسم الفرع/الجهاز', max: 80 },
        { name: 'region', label: 'المنطقة', max: 80 },
      ], { noRetry: true, send: function (v) { return post('/agent/failed', v); } })
        .then(function (r) { if (r) done('أُرسل البلاغ.', null); });
    } },
  ];

  function respond(t, accept, btn) {
    var go = function (reason) {
      UI.setBusy(btn, true);
      return post('/agent/requests/' + encodeURIComponent(t.id) + '/respond', { accept: accept, reason: reason || null })
        .then(function () { UI.toast(accept ? 'قبلت الطلب وحُوّل المبلغ.' : 'رُفض الطلب.', 'success'); page(); })
        .catch(function (e) { UI.setBusy(btn, false); UI.toast(e.message, 'error'); });
    };
    if (accept) {
      UI.confirm('قبول طلب العهدة', 'سيُخصم ' + money(t.amount) + ' من عهدتك ويُضاف إلى عهدة ' + t.other + '.', 'قبول وتحويل').then(function (ok) { if (ok) go(); });
    } else {
      var reason = el('textarea', { class: 'textarea', rows: 2, maxlength: 300, 'aria-label': 'سبب الرفض' });
      UI.modal({ title: 'رفض طلب العهدة', body: el('div', { class: 'emp-form' }, [el('p', { class: 'subtle', text: 'طلب ' + t.other + ' بمبلغ ' + money(t.amount) + '. السبب اختياري ويصل إليه.' }), reason]),
        actions: [{ label: 'رفض الطلب', class: 'btn-danger', value: true }, { label: 'إلغاء', class: 'btn-ghost', value: false }] })
        .then(function (ok) { if (ok) go(reason.value.trim()); });
    }
  }

  // ───────── عمليات اليوم: تعديل وإلغاء (قيد عكسي، لا حذف) ─────────
  var OP_STATUS = { cancelled: ['ملغاة', 'badge-danger'], pending: ['بانتظار الاعتماد', 'badge-warning'], rejected: ['مرفوضة', 'badge-danger'] };
  function cancelOp(o, btn) {
    UI.confirm('إلغاء العملية', 'سيُلغى ' + o.label + ' بمبلغ ' + money(o.amount) + (o.target ? ' (' + o.target + ')' : '') +
      ' بقيد عكسي يظهر في كشفك، ويعود أثره على عهدتك' + (o.type === 'collection' ? ' ودين العميل' : '') + (o.type === 'delivery' ? '، ويُشعَر المستلم' : '') + '.', 'نعم، ألغِ العملية', true).then(function (ok) {
      if (!ok) return;
      UI.setBusy(btn, true);
      post('/agent/tx/' + encodeURIComponent(o.id) + '/cancel', { confirm: true })
        .then(function () { UI.toast('أُلغيت العملية.', 'success'); page(); })
        .catch(function (e) { UI.setBusy(btn, false); UI.toast(e.message, 'error'); });
    });
  }
  function editOp(o) {
    var party = o.type === 'external_handover';
    formDialog('تعديل ' + o.label, 'تُلغى العملية الأصلية (' + money(o.amount) + ') بقيد عكسي وتُسجَّل عملية جديدة بنفس الأطراف والقيم الجديدة.', [
      { name: 'amount', label: 'المبلغ الجديد', type: 'number', value: String(o.amount), required: true },
      { name: 'details', label: party ? 'اسم الشخص/الجهة المستلمة' : 'ملاحظات', type: party ? 'text' : 'textarea', value: party ? o.target || '' : o.details || '', required: party },
    ], { send: function (v, key) { return post('/agent/tx/' + encodeURIComponent(o.id) + '/edit', { amount: v.amount, details: v.details, key: key }); } })
      .then(function (r) { if (r) done('عُدّلت العملية.', r); });
  }
  function opsSection(r, canWrite) {
    var editable = canWrite && r.changes;
    var rows = r.ops.map(function (o) {
      var st = OP_STATUS[o.status];
      var acts = editable && o.can_change ? el('span', { class: 'emp-row-actions' }, [
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-op-edit': o.id, onclick: function () { editOp(o); } }, [icon('edit', 14), el('span', { text: 'تعديل' })]),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm ag-danger', 'data-op-cancel': o.id, onclick: function (e) { cancelOp(o, e.currentTarget); } }, [icon('undo', 14), el('span', { text: 'إلغاء' })]),
      ]) : null;
      return el('div', { class: 'emp-row ag-op' + (o.status === 'cancelled' ? ' is-cancelled' : '') }, [
        el('span', null, [el('strong', { text: o.label + (o.target ? ' · ' + o.target : '') }),
          el('span', { class: 'subtle num', text: (o.time || '') + (o.from_request ? ' · من طلب عهدة' : '') }),
          st ? el('span', { class: 'badge ' + st[1], text: st[0] }) : null]),
        el('b', { class: 'num', text: money(o.amount) }), acts,
      ]);
    });
    var hint = r.ops.length && editable ? el('p', { class: 'subtle ag-hint', text: 'يمكنك تعديل أو إلغاء ما سجّلته أنت اليوم فقط. لما قبل ذلك تواصل مع الإدارة.' }) : null;
    return P.section('عمليات اليوم', 'clock', rows.length ? el('div', { class: 'emp-list' }, [hint].concat(rows)) : P.emptyNote('لا عمليات مسجّلة لك اليوم.'));
  }

  // ───────── مشاركة ملخص اليوم ─────────
  function summaryText(r) {
    var lines = ['ملخص يوم ' + r.date + ' — ' + r.agent.name];
    if (!r.today.length) lines.push('لا عمليات مسجّلة اليوم.');
    r.today.forEach(function (t) { lines.push('• ' + t.label + ': ' + money(t.total) + ' (' + t.count + ')'); });
    lines.push('العهدة الحالية: ' + signed(r.balance));
    return lines.join('\n');
  }
  function share(r) {
    var text = summaryText(r);
    var box = el('textarea', { class: 'textarea ag-share-text', rows: Math.min(10, text.split('\n').length + 1), readonly: true, 'aria-label': 'نص الملخص' });
    box.value = text;
    var copy = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: function () {
      var ok = function () { UI.toast('نُسخ الملخص.', 'success'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, function () { box.select(); document.execCommand('copy'); ok(); });
      else { box.select(); document.execCommand('copy'); ok(); }
    } }, [icon('copy', 15), el('span', { text: 'نسخ' })]);
    var wa = el('a', { class: 'btn btn-primary btn-sm', href: 'https://wa.me/?text=' + encodeURIComponent(text), target: '_blank', rel: 'noopener' }, [icon('whatsapp', 15), el('span', { text: 'واتساب' })]);
    var native = navigator.share ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: function () {
      navigator.share({ text: text }).catch(function () {});
    } }, [icon('share', 15), el('span', { text: 'مشاركة' })]) : null;
    UI.modal({ title: 'مشاركة ملخص اليوم', body: el('div', { class: 'emp-form' }, [box, el('div', { class: 'ag-share-actions' }, [wa, copy, native])]),
      actions: [{ label: 'إغلاق', class: 'btn-ghost', value: null }] });
  }

  // ───────── العملاء المدينون المسندون إليّ ─────────
  function debtorsSection(r, canWrite) {
    var regions = []; r.debtors.forEach(function (d) { if (d.region && regions.indexOf(d.region) < 0) regions.push(d.region); });
    regions.sort();
    var total = r.debtors.reduce(function (s, d) { return s + d.debt; }, 0);
    var list = el('div', { class: 'emp-list' });
    var region = el('select', { class: 'select ag-filter', 'aria-label': 'المنطقة' }, [el('option', { value: '', text: 'كل المناطق' })].concat(regions.map(function (x) { return el('option', { value: x, text: x }); })));
    var q = el('input', { class: 'input ag-filter', type: 'search', placeholder: 'بحث بالاسم', 'aria-label': 'بحث بالاسم', maxlength: 60 });
    var sum = el('span', { class: 'subtle' });
    function draw() {
      UI.clear(list);
      var term = q.value.trim(); var reg = region.value;
      var rows = r.debtors.filter(function (d) { return (!reg || d.region === reg) && (!term || d.name.indexOf(term) >= 0); });
      sum.textContent = rows.length + ' عميل · المتبقي ' + money(rows.reduce(function (s, d) { return s + d.debt; }, 0));
      if (!rows.length) { list.appendChild(P.emptyNote('لا نتائج.')); return; }
      rows.forEach(function (d) {
        list.appendChild(el('div', { class: 'emp-row' }, [
          el('span', null, [el('strong', { text: d.name }), el('span', { class: 'subtle', text: d.region || 'بلا منطقة' })]),
          el('b', { class: 'num' + (d.debt > 0 ? ' ag-neg' : ''), text: money(d.debt) }),
          el('span', { class: 'emp-row-actions' }, el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-collect': d.id, disabled: !canWrite || !(d.debt > 0),
            onclick: function () { ACTIONS[0].run({ debtor_id: d.id }); } }, [icon('download', 14), el('span', { text: 'تحصيل' })])),
        ]));
      });
    }
    region.addEventListener('change', draw); q.addEventListener('input', UI.debounce ? UI.debounce(draw, 150) : draw);
    draw();
    return P.section('العملاء المدينون (' + money(total) + ')', 'users', el('div', null, [
      el('div', { class: 'ag-filters' }, [regions.length ? region : null, q, sum]), list]));
  }

  // ───────── الصفحة ─────────
  var HIDE_KEY = 'emp.agent.hide';
  var SUBS = [
    { id: 'today', label: 'اليوم', ic: 'clock' },
    { id: 'statement', label: 'الكشف', ic: 'list' },
    { id: 'debtors', label: 'المديونون', ic: 'users' },
    { id: 'requests', label: 'الطلبات', ic: 'inbox' },
    { id: 'notifs', label: 'الإشعارات', ic: 'bell' },
  ];
  var sub = 'today';
  var loadedAt = 0;
  function hidden() { try { return localStorage.getItem(HIDE_KEY) === '1'; } catch (e) { return false; } }
  function mask(text) { return hidden() ? '••••••' : text; }

  function heroCard(r) {
    var neg = r.balance < 0;
    var bal = el('strong', { class: 'num ag-hero-amount' + (neg ? ' ag-neg' : ''), text: mask(signed(r.balance)) });
    var eye = el('button', { type: 'button', class: 'ag-eye', 'aria-pressed': hidden() ? 'true' : 'false', 'aria-label': hidden() ? 'إظهار الرصيد' : 'إخفاء الرصيد', onclick: function () {
      try { localStorage.setItem(HIDE_KEY, hidden() ? '0' : '1'); } catch (e) { /* ignore */ }
      draw();
    } }, icon('eye', 18));
    var refresh = el('button', { type: 'button', class: 'ag-eye', 'aria-label': 'تحديث', title: 'تحديث', onclick: function () { page(); } }, icon('refresh', 18));
    var chips = r.today.length ? r.today.map(function (t) {
      return el('span', { class: 'ag-chip' }, [el('span', { text: t.label }), el('b', { class: 'num', text: mask(money(t.total)) }), el('span', { class: 'num ag-chip-n', text: '×' + t.count })]);
    }) : [el('span', { class: 'ag-hero-sub', text: 'لا عمليات مسجّلة لك اليوم.' })];
    return el('section', { class: 'ag-hero' }, [
      el('div', { class: 'ag-hero-top' }, [
        el('span', { class: 'ag-hero-who' }, [el('span', { class: 'ag-hero-avatar', 'aria-hidden': 'true' }, icon('wallet', 18)), el('span', null, [
          el('strong', { text: r.agent.name }), el('span', { class: 'ag-hero-sub', text: 'عهدتك الحالية' })])]),
        el('span', { class: 'ag-hero-tools' }, [eye, refresh]),
      ]),
      bal,
      el('span', { class: 'ag-hero-sub', text: neg ? 'رصيد سالب: سلّمت أكثر مما في عهدتك.' : 'آخر تحديث ' + new Date(loadedAt).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', numberingSystem: 'latn' }) }),
      el('div', { class: 'ag-today' }, [el('span', { class: 'ag-hero-sub', text: 'اليوم ' + P.fmtDate(r.date) })].concat(chips)),
      el('div', { class: 'ag-hero-actions' }, el('button', { type: 'button', class: 'btn btn-sm ag-hero-btn', 'data-share': '1', onclick: function () { share(r); } },
        [icon('share', 15), el('span', { text: 'مشاركة ملخص اليوم' })])),
    ]);
  }

  function receiptCard() {
    var x = lastReceipt; if (!x) return null;
    lastReceipt = null;
    var text = (x.duplicate ? 'مسجّلة مسبقاً: ' : 'تم: ') + x.title.replace(/^تسجيل /, '') + ' بمبلغ ' + money(x.amount) + ' — ' + x.at.toLocaleString('ar', { numberingSystem: 'latn', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
    var card = el('div', { class: 'ag-receipt', role: 'status' }, [
      el('span', { class: 'ag-receipt-ic', 'aria-hidden': 'true' }, icon('check', 18)),
      el('span', { class: 'ag-receipt-body' }, [el('strong', { text: x.duplicate ? 'العملية مسجّلة مسبقاً' : 'سُجّلت العملية بنجاح' }), el('span', { text: x.title.replace(/^تسجيل /, '') + ' · ' + money(x.amount) })]),
      el('a', { class: 'btn btn-ghost btn-sm', href: 'https://wa.me/?text=' + encodeURIComponent(text), target: '_blank', rel: 'noopener', 'aria-label': 'مشاركة عبر واتساب' }, icon('whatsapp', 16)),
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-label': 'إغلاق', onclick: function () { card.remove(); } }, icon('x', 16)),
    ]);
    return card;
  }

  function incomingSection(r, canWrite) {
    var incoming = r.transfers.filter(function (t) { return t.direction === 'in' && t.status === 'pending'; });
    if (!incoming.length) return null;
    return P.section('طلبات عهدة بانتظار ردك', 'inbox', el('div', { class: 'emp-list' }, incoming.map(function (t) {
      var acc = el('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: !canWrite, onclick: function (e) { respond(t, true, e.currentTarget); } }, [icon('check', 15), el('span', { text: 'قبول' })]);
      var rej = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: !canWrite, onclick: function (e) { respond(t, false, e.currentTarget); } }, [icon('x', 15), el('span', { text: 'رفض' })]);
      return el('div', { class: 'emp-row' }, [
        el('span', null, [el('strong', { text: t.other + ' يطلب ' + money(t.amount) }), el('span', { class: 'subtle', text: (t.reason ? 'السبب: ' + t.reason + ' · ' : '') + P.fmtWhen(t.created_at) })]),
        el('span', { class: 'emp-row-actions' }, [acc, rej]),
      ]);
    })));
  }

  function actionsGrid(canWrite) {
    return el('section', { class: 'card ag-grid-card', 'aria-label': 'تسجيل عملية' }, el('div', { class: 'ag-actions' }, ACTIONS.map(function (a) {
      return el('button', { type: 'button', class: 'ag-action', 'data-action': a.id, disabled: !canWrite, title: a.sub, onclick: function () { a.run(); } }, [
        el('span', { class: 'ag-action-ic ag-ic-' + a.id, 'aria-hidden': 'true' }, icon(a.ic, 20)), el('span', { class: 'ag-action-label', text: a.label })]);
    })));
  }

  // ───── كشف الحساب: مجمّع حسب اليوم مع تصفية وبحث ─────
  function statementSection(r) {
    var mode = 'all'; var shown = 40;
    var list = el('div', { class: 'ag-stmt' });
    var q = el('input', { class: 'input ag-filter', type: 'search', placeholder: 'بحث في الوصف أو رقم السند', 'aria-label': 'بحث في الكشف', maxlength: 60 });
    var seg = el('div', { class: 'ag-seg', role: 'group', 'aria-label': 'نوع الحركة' });
    [['all', 'الكل'], ['in', 'وارد'], ['out', 'صادر']].forEach(function (m) {
      seg.appendChild(el('button', { type: 'button', class: 'ag-seg-btn' + (m[0] === mode ? ' active' : ''), 'aria-pressed': m[0] === mode ? 'true' : 'false', 'data-mode': m[0], onclick: function (e) {
        mode = m[0]; shown = 40;
        Array.prototype.forEach.call(seg.children, function (b) { var on = b === e.currentTarget; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
        paint();
      }, text: m[1] }));
    });
    function paint() {
      UI.clear(list);
      var term = q.value.trim();
      var rows = r.statement.filter(function (l) {
        var amt = l.debit - l.credit;
        if (mode === 'in' && amt < 0) return false;
        if (mode === 'out' && amt >= 0) return false;
        return !term || (l.description || '').indexOf(term) >= 0 || (l.voucher || '').indexOf(term) >= 0;
      });
      if (!rows.length) { list.appendChild(P.emptyNote(r.statement.length ? 'لا نتائج.' : 'لا حركات بعد.')); return; }
      var day = null;
      rows.slice(0, shown).forEach(function (l) {
        var d = String(l.date || '').slice(0, 10);
        if (d !== day) { day = d; list.appendChild(el('div', { class: 'ag-day', text: P.fmtDate(d) })); }
        var amt = l.debit - l.credit;
        list.appendChild(el('div', { class: 'emp-row ag-line' }, [
          el('span', { class: 'ag-line-ic ' + (amt >= 0 ? 'in' : 'out'), 'aria-hidden': 'true' }, icon(amt >= 0 ? 'download' : 'upload', 15)),
          el('span', { class: 'ag-line-body' }, [el('strong', { text: l.description || '—' }), el('span', { class: 'subtle num', text: l.voucher || '' })]),
          el('b', { class: 'num ' + (amt >= 0 ? 'ag-pos' : 'ag-neg'), dir: 'ltr', text: (amt >= 0 ? '+' : '−') + moneyFmt.format(Math.abs(amt)) }),
        ]));
      });
      if (rows.length > shown) {
        list.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-sm ag-more', onclick: function () { shown += 40; paint(); } },
          el('span', { text: 'عرض المزيد (' + (rows.length - shown) + ')' })));
      }
    }
    q.addEventListener('input', UI.debounce ? UI.debounce(paint, 150) : paint);
    paint();
    return P.section('كشف الحساب', 'list', el('div', null, [el('div', { class: 'ag-filters' }, [seg, q]), list]));
  }

  function requestsSection(r) {
    var parts = [];
    var others = r.transfers.filter(function (t) { return !(t.direction === 'in' && t.status === 'pending'); });
    parts.push(P.section('طلبات العهدة', 'inbox', others.length ? el('div', { class: 'emp-list' }, others.map(function (t) {
      return el('div', { class: 'emp-row' }, [el('span', null, [
        el('strong', { text: (t.direction === 'in' ? 'من ' : 'إلى ') + t.other + ' · ' + money(t.amount) }),
        el('span', { class: 'subtle', text: (t.direction === 'in' ? 'طلب وارد' : 'طلبك') + (t.reason ? ' · ' + t.reason : '') + (t.rejection_reason ? ' · سبب الرفض: ' + t.rejection_reason : '') + ' · ' + P.fmtWhen(t.created_at) }),
        el('span', { class: 'badge ' + (TR_BADGE[t.status] || ''), text: TR_STATUS[t.status] || t.status }),
      ])]);
    })) : P.emptyNote('لا طلبات عهدة.')));
    parts.push(P.section('بلاغات الإيداع الفاشل', 'alert', r.failed.length ? el('div', { class: 'emp-list' }, r.failed.map(function (f) {
      return el('div', { class: 'emp-row' }, [el('span', null, [
        el('strong', { text: money(f.amount) + ' · ' + f.bank_name }),
        el('span', { class: 'subtle', text: P.fmtDate(f.date) + (f.refund_amount ? ' · المسترد ' + money(f.refund_amount) : '') + (f.rejection_reason ? ' · ' + f.rejection_reason : '') }),
        el('span', { class: 'badge ' + (FD_BADGE[f.status] || 'badge-info'), text: FD_STATUS[f.status] || f.status }),
      ])]);
    })) : P.emptyNote('لا بلاغات.')));
    return el('div', { class: 'emp-stack' }, parts);
  }

  function notifsSection(canWrite, onCount) {
    var notifBox = el('div', { class: 'emp-list' }, el('div', { class: 'skeleton-line' }));
    var markBtn = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', hidden: true, onclick: function (e) {
      var b = e.currentTarget; UI.setBusy(b, true);
      post('/agent/notifications/read', {}).then(function () { load(); }).catch(function (x) { UI.toast(x.message, 'error'); }).then(function () { UI.setBusy(b, false); });
    } }, [icon('check', 14), el('span', { text: 'تعليم الكل كمقروء' })]);
    function load() {
      P.api('/agent/notifications').then(function (n) {
        UI.clear(notifBox);
        var unread = n.items.filter(function (x) { return !x.read; }).length;
        markBtn.hidden = !unread; if (onCount) onCount(unread);
        if (!n.items.length) { notifBox.appendChild(P.emptyNote('لا إشعارات.')); return; }
        n.items.forEach(function (x) {
          notifBox.appendChild(el('div', { class: 'emp-row ag-notif' + (x.read ? '' : ' unread') }, [el('span', null, [
            el('strong', { text: x.title }), el('span', { class: 'ag-notif-body', text: x.body }), el('span', { class: 'subtle', text: P.fmtWhen(x.created_at) }),
          ])]));
        });
      }).catch(function (e) { UI.clear(notifBox); notifBox.appendChild(P.emptyNote(e.message)); });
    }
    load();
    return P.section('إشعارات نظام المناديب', 'bell', notifBox, canWrite ? markBtn : null);
  }

  var view = null; // { r, canWrite }
  function subTabs(r) {
    var counts = { today: r.ops.length, debtors: r.debtors.length, requests: r.transfers.filter(function (t) { return t.status === 'pending'; }).length + r.failed.filter(function (f) { return f.status === 'pending'; }).length };
    var bar = el('nav', { class: 'ag-subtabs', 'aria-label': 'أقسام المندوب', role: 'tablist' });
    SUBS.forEach(function (t) {
      if (t.id === 'debtors' && !r.debtors.length) return;
      var on = sub === t.id;
      var b = el('button', { type: 'button', role: 'tab', class: 'ag-subtab' + (on ? ' active' : ''), 'aria-selected': on ? 'true' : 'false', 'data-sub': t.id, onclick: function () {
        sub = t.id; try { history.replaceState(null, '', '#/agent/' + t.id); } catch (e) { /* ignore */ }
        draw(true);
      } }, [icon(t.ic, 16), el('span', { text: t.label })]);
      if (counts[t.id]) b.appendChild(el('span', { class: 'ag-count num', text: String(counts[t.id]) }));
      if (t.id === 'notifs') b.appendChild(el('span', { class: 'ag-count num', hidden: true, 'data-notif-count': '1' }));
      bar.appendChild(b);
    });
    return bar;
  }

  function draw(keepScroll) {
    if (!view) return;
    var r = view.r, canWrite = view.canWrite;
    if (sub === 'debtors' && !r.debtors.length) sub = 'today';
    var y = window.scrollY;
    var wrap = el('div', { class: 'emp-stack ag-page' });
    if (!navigator.onLine) wrap.appendChild(el('div', { class: 'ag-offline', role: 'status' }, [icon('alert', 16), el('span', { text: 'لا يوجد اتصال بالشبكة. البيانات المعروضة من آخر تحديث، ولن تُحفظ العمليات حتى يعود الاتصال.' })]));
    wrap.appendChild(heroCard(r));
    var rc = receiptCard(); if (rc) wrap.appendChild(rc);
    if (!canWrite) wrap.appendChild(el('div', { class: 'card card-pad ag-warn', text: 'تسجيل العمليات من البوابة غير مفعّل بعد. يمكنك الاطلاع على عهدتك وكشفك فقط.' }));
    var inc = incomingSection(r, canWrite); if (inc) wrap.appendChild(inc);
    wrap.appendChild(actionsGrid(canWrite));
    var tabs = subTabs(r);
    wrap.appendChild(tabs);
    var panel = el('div', { class: 'ag-panel', role: 'tabpanel' });
    if (sub === 'today') panel.appendChild(opsSection(r, canWrite));
    else if (sub === 'statement') panel.appendChild(statementSection(r));
    else if (sub === 'debtors') panel.appendChild(debtorsSection(r, canWrite));
    else if (sub === 'requests') panel.appendChild(requestsSection(r));
    else if (sub === 'notifs') panel.appendChild(notifsSection(canWrite, setNotifCount));
    wrap.appendChild(panel);
    P.render(wrap);
    if (sub !== 'notifs') P.api('/agent/notifications').then(function (n) { setNotifCount(n.items.filter(function (x) { return !x.read; }).length); }).catch(function () {});
    if (keepScroll) window.scrollTo(0, y);
  }
  function setNotifCount(n) {
    var c = document.querySelector('[data-notif-count]');
    if (c) { c.hidden = !n; c.textContent = String(n); }
  }

  function page(params) {
    if (params && params[0] && SUBS.some(function (t) { return t.id === params[0]; })) sub = params[0];
    if (!view) P.loading();
    P.api('/agent').then(function (r) {
      if (!r.linked || !r.active) {
        view = null;
        P.render(el('div', { class: 'emp-stack' }, [
          el('div', { class: 'emp-hello' }, [el('h1', { text: 'المندوب' })]),
          el('div', { class: 'card card-pad emp-state' }, [el('span', { class: 'icon-badge' }, icon('lock', 20)),
            el('p', { text: r.linked ? 'حساب المندوب المربوط بك موقوف في نظام المناديب. تواصل مع الإدارة.' : 'حسابك غير مربوط بحساب مندوب.' })]),
        ]));
        if (P.state.me.agent) P.refreshMe();
        return;
      }
      data = r; loadedAt = Date.now();
      view = { r: r, canWrite: r.mode !== 'off' };
      draw(!!params && params.keep);
    }).catch(function (e) {
      if (e.status === 401) return;
      if (view && e.network) { UI.toast('تعذّر التحديث: لا يوجد اتصال. تُعرض آخر بيانات محمّلة.', 'error'); draw(true); return; }
      P.render(P.errorView(e, function () { page(); }));
    });
  }
  // تحديث تلقائي عند العودة للتطبيق أو رجوع الاتصال (إن كانت الصفحة مفتوحة)
  function onAgentPage() { return /^#\/agent/.test(location.hash) && view; }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && onAgentPage() && Date.now() - loadedAt > 60000 && !document.querySelector('.modal')) page({ keep: true });
  });
  window.addEventListener('online', function () { if (onAgentPage() && !document.querySelector('.modal')) page({ keep: true }); });
  window.addEventListener('offline', function () { if (onAgentPage() && !document.querySelector('.modal')) draw(true); });

  window.EmpAgent = { page: page };
})();
