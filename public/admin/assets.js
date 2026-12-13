/* العهد والأصول الثابتة في لوحة التحكم: لوحة التنبيهات، سجل الأصول (الإهلاك والتاريخ)، وعهد الموظفين (تسليم، استلام، فقد، إيصال). */
(function () {
  'use strict';
  window.AdminAssets = function (K) {
    var el = K.el, icon = K.icon, clear = K.clear, fmtDate = K.fmtDate, api = K.api, can = K.can, PAGES = K.PAGES;
    var nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
    var A_ST = { available: 'badge-success', assigned: 'badge-info', maintenance: 'badge-warning', lost: 'badge-danger', disposed: '' };
    var C_ST = { active: 'badge-info', returned: 'badge-success', lost: 'badge-danger' };
    var SEV = { danger: 'alert-danger', warning: 'alert-warning', info: 'alert-info' };
    var metaCache = null;
    function meta(force) {
      if (metaCache && !force) return Promise.resolve(metaCache);
      return api('/assets/meta').then(function (m) { metaCache = m; return m; });
    }
    function money(v) { return v == null ? '—' : nf.format(v); }
    function amt(v, cur) { return el('span', { dir: 'ltr', style: 'white-space:nowrap', text: money(v) + ' ' + (cur || '') }); }
    function toast(e) { UI.toast(e.message || e, 'error'); }
    function input(v, attrs) { return el('input', Object.assign({ class: 'input', value: v == null ? '' : String(v) }, attrs || {})); }
    function select(opts, v, attrs) {
      var s = el('select', Object.assign({ class: 'select' }, attrs || {}), opts.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      if (v != null) s.value = String(v);
      return s;
    }
    function entries(obj) { return Object.keys(obj).map(function (k) { return [k, obj[k]]; }); }
    function field(label, inp, hint, full) { return el('div', { class: 'field' + (full ? ' full' : '') }, [el('label', { class: 'label', text: label }), inp, hint ? el('span', { class: 'hint', text: hint }) : null]); }
    function stBadge(cls, text) { return el('span', { class: 'badge badge-dot ' + (cls || ''), text: text }); }
    function receipt(id) { window.open('/custody-receipt.html?id=' + id, '_blank', 'noopener'); }
    function table(heads, rows, opts) {
      opts = opts || {};
      var body = (rows && rows.nodeType === 1 && rows.tagName === 'TBODY') ? rows : el('tbody', null, rows);
      if (opts.stack && body.tagName === 'TBODY') {
        Array.prototype.forEach.call(body.children, function (tr) {
          var tds = tr.children;
          for (var i = 0; i < tds.length && i < heads.length; i++) {
            if (!tds[i].getAttribute('data-label')) tds[i].setAttribute('data-label', heads[i]);
            if (opts.main === i) tds[i].classList.add('cell-main');
            if (opts.status === i) tds[i].classList.add('cell-status');
            if (opts.ref === i) tds[i].classList.add('cell-ref');
          }
          if (tds.length === 1 && tds[0].hasAttribute('colspan')) tds[i - 1].classList.add('cell-main');
        });
      }
      return el('div', { class: 'table-wrap' }, el('table', { class: 'table' + (opts.stack ? ' table-stack' : '') }, [el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { text: h }); }))), body]));
    }
    function custodyValue(c) {
      if (c.kind === 'cash') return money(c.amount) + ' ' + (c.currency_label || c.currency || '');
      if (c.kind === 'item') return c.quantity > 1 ? 'الكمية: ' + c.quantity : '';
      return c.asset_code || '';
    }

    // ═════════════ لوحة العهد والأصول ═════════════
    PAGES['assets-home'] = function (page) {
      function load() {
        clear(page); page.appendChild(K.loading());
        api('/assets/overview').then(draw).catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(o) {
        clear(page);
        var actions = [];
        if (can('manage_assets')) {
          actions.push(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { issueDialog(null, load); } }, [icon('key', 16), 'تسليم عهدة']));
          actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { assetDialog(null, load); } }, [icon('plus', 16), 'أصل جديد']));
        }
        page.appendChild(K.pageHead('العهد والأصول الثابتة', 'سجل أصول الشركة وقيمتها الدفترية، وما بعهدة كل موظف من أجهزة ونقد ومفاتيح، مع إقرار الموظف بالاستلام.', actions));
        var bs = o.by_status;
        var kp = [
          K.kpi('الأصول في الخدمة', 'store', String(o.total), null, (bs.available || 0) + ' متاح · ' + (bs.assigned || 0) + ' عهدة · ' + (bs.maintenance || 0) + ' صيانة'),
          K.kpi('عهد قائمة', 'key', String(o.custody.active), null, 'لدى ' + o.custody.employees + ' موظف'),
        ];
        o.value.forEach(function (v) {
          kp.push(K.kpi('القيمة الدفترية (' + v.currency_label + ')', 'wallet', money(v.book_value), null, 'تكلفة الشراء ' + money(v.cost), v.cost ? v.book_value / v.cost * 100 : null));
        });
        o.custody.cash.forEach(function (c) { kp.push(K.kpi('عهد نقدية (' + c.currency_label + ')', 'wallet', money(c.amount), null, 'مبالغ مسلّمة لموظفين ولم تُسوَّ')); });
        if (bs.lost) kp.push(K.kpi('أصول مفقودة', 'alert', String(bs.lost), null, 'تحتاج متابعة أو استبعاداً'));
        page.appendChild(el('div', { class: 'kpis' }, kp));

        var grid = el('div', { class: 'grid grid-2' });
        var al = el('div', { class: 'card panel' }, [el('h3', { text: 'تنبيهات تحتاج متابعة (' + o.alerts.length + ')' })]);
        if (!o.alerts.length) al.appendChild(K.emptyState('لا توجد تنبيهات', 'كل العهد مُقرّ بها ولا توجد أصول متأخرة أو مفقودة.', 'check'));
        o.alerts.forEach(function (a) {
          var go = a.custody_id ? function () { K.go('custody', { id: a.custody_id }); } : function () { K.go('assets', { id: a.asset_id }); };
          al.appendChild(el('div', { class: 'alert ' + (SEV[a.severity] || 'alert-info'), style: 'margin-top:8px;cursor:pointer', role: 'button', tabindex: '0', onclick: go, onkeydown: function (ev) { if (ev.key === 'Enter') go(); } }, [icon(a.severity === 'info' ? 'info' : 'alert', 18), el('span', { text: a.text })]));
        });
        grid.appendChild(al);
        var cat = el('div', { class: 'card panel' }, [el('h3', { text: 'الأصول حسب التصنيف' })]);
        var cats = entries(o.by_category).sort(function (x, y) { return y[1] - x[1]; });
        if (!cats.length) cat.appendChild(K.emptyState('لا توجد أصول مسجلة', 'أضف أصول الشركة من «سجل الأصول الثابتة».', 'store'));
        else {
          meta().then(function (m) {
            cat.appendChild(table(['التصنيف', 'العدد'], cats.map(function (c) {
              return el('tr', { class: 'row-link', onclick: function () { K.go('assets', { category: c[0] }); } }, [el('td', { text: m.categories[c[0]] || c[0] }), el('td', { class: 'num', text: String(c[1]) })]);
            })));
          }).catch(function () {});
        }
        grid.appendChild(cat);
        page.appendChild(grid);
      }
      load();
    };

    // ═════════════ سجل الأصول ═════════════
    PAGES.assets = function (page, params) {
      var items = [], m = null;
      var f = { q: '', category: params.category || '', status: '', dept: '' };
      function load() {
        clear(page); page.appendChild(K.loading());
        Promise.all([api('/assets'), meta(true)]).then(function (r) { items = r[0].items; m = r[1]; draw(); if (params.id) { openAsset(Number(params.id), load); params.id = null; } })
          .catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      var tbody = el('tbody'), countEl = el('span', { class: 'subtle' });
      function draw() {
        clear(page);
        var actions = [el('a', { class: 'btn btn-secondary btn-sm', href: '/api/admin/assets/export.xlsx' }, [icon('download', 16), 'تصدير Excel'])];
        if (m.can_manage) actions.unshift(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { assetDialog(null, load); } }, [icon('plus', 16), 'أصل جديد']));
        page.appendChild(K.pageHead('سجل الأصول الثابتة', 'القيمة الدفترية محسوبة بالقسط الثابت شهرياً من تاريخ الشراء والعمر الإنتاجي. انقر على أي أصل لعرض تاريخه وإجراءاته.', actions));
        var q = input(f.q, { type: 'search', placeholder: 'بحث بالاسم أو الرقم أو التسلسلي أو الموظف' });
        q.addEventListener('input', UI.debounce(function () { f.q = q.value.trim().toLowerCase(); rows(); }, 200));
        var cs = select([['', 'كل التصنيفات']].concat(entries(m.categories)), f.category);
        var ss = select([['', 'كل الحالات']].concat(entries(m.statuses)), f.status);
        var ds = select([['', 'كل الفروع والأقسام']].concat(m.departments.map(function (d) { return [String(d.id), d.name]; })), f.dept);
        cs.onchange = function () { f.category = cs.value; rows(); };
        ss.onchange = function () { f.status = ss.value; rows(); };
        ds.onchange = function () { f.dept = ds.value; rows(); };
        page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), q]), cs, ss, ds, countEl]));
        if (!items.length) {
          page.appendChild(el('div', { class: 'card' }, K.emptyState('لا توجد أصول بعد', m.can_manage ? 'سجّل أجهزة الفروع والخزائن والأثاث والمركبات لتتبع مكانها وقيمتها.' : 'لم يُسجّل أي أصل بعد.', 'store')));
          return;
        }
        page.appendChild(el('div', { class: 'card' }, table(['الأصل', 'التصنيف', 'الفرع/القسم', 'الحالة', 'لدى', 'التكلفة', 'القيمة الدفترية'], tbody)));
        rows();
      }
      function rows() {
        clear(tbody);
        var list = items.filter(function (a) {
          if (f.category && a.category !== f.category) return false;
          if (f.status ? a.status !== f.status : a.status === 'disposed') return false;
          if (f.dept && String(a.department_id) !== f.dept) return false;
          if (f.q) return [a.code, a.name, a.serial_number, a.brand, a.model, a.holder_name].join(' ').toLowerCase().indexOf(f.q) !== -1;
          return true;
        });
        countEl.textContent = list.length + ' أصل' + (!f.status ? ' (المستبعدة مخفية)' : '');
        list.forEach(function (a) {
          var open = function () { openAsset(a.id, load); };
          tbody.appendChild(el('tr', { class: 'row-link', tabindex: '0', onclick: open, onkeydown: function (ev) { if (ev.key === 'Enter') open(); } }, [
            el('td', { style: 'min-width:220px' }, [el('strong', { text: a.name }), el('small', { class: 'subtle', style: 'display:block;text-align:right', dir: 'ltr', text: a.code + (a.serial_number ? ' · ' + a.serial_number : '') })]),
            el('td', { text: a.category_label }),
            el('td', { text: a.department_name || a.location_note || '—' }),
            el('td', null, stBadge(A_ST[a.status], a.status_label)),
            el('td', { text: a.holder_name || '—' }),
            el('td', { class: 'num' }, a.purchase_cost == null ? '—' : amt(a.purchase_cost, a.currency)),
            el('td', { class: 'num' }, a.purchase_cost == null ? '—' : amt(a.depreciation.book_value, a.currency)),
          ]));
        });
        if (!list.length) tbody.appendChild(el('tr', null, el('td', { colspan: '7' }, K.emptyState('لا نتائج', 'غيّر البحث أو المرشحات.', 'search'))));
      }
      load();
    };

    function assetDialog(a, done) {
      meta().then(function (m) {
        var f = {};
        f.name = input(a && a.name, { maxlength: 150, placeholder: 'مثال: حاسوب مكتبي — صندوق 1' });
        f.code = input(a && a.code, { maxlength: 40, dir: 'ltr', placeholder: a ? '' : 'يُولَّد تلقائياً' });
        f.category = select(entries(m.categories), a ? a.category : 'computer');
        f.department_id = select([['', '— غير محدد —']].concat(m.departments.map(function (d) { return [String(d.id), d.name]; })), a && a.department_id);
        f.location_note = input(a && a.location_note, { maxlength: 150, placeholder: 'مثال: الصندوق رقم 2' });
        f.brand = input(a && a.brand, { maxlength: 80 });
        f.model = input(a && a.model, { maxlength: 80 });
        f.serial_number = input(a && a.serial_number, { maxlength: 80, dir: 'ltr' });
        f.condition = select(entries(m.conditions), a ? a.condition : 'new');
        f.purchase_date = input(a && a.purchase_date, { type: 'date' });
        f.purchase_cost = input(a && a.purchase_cost, { inputmode: 'decimal', dir: 'ltr' });
        f.currency = select(entries(m.currencies), a ? a.currency : 'YER');
        f.useful_life_months = input(a && a.useful_life_months, { type: 'number', min: 1, max: 600, dir: 'ltr', placeholder: String(m.default_life[a ? a.category : 'computer'] || 60) });
        f.salvage_value = input(a && a.salvage_value, { inputmode: 'decimal', dir: 'ltr', placeholder: '0' });
        f.warranty_until = input(a && a.warranty_until, { type: 'date' });
        f.supplier = input(a && a.supplier, { maxlength: 150 });
        f.invoice_number = input(a && a.invoice_number, { maxlength: 60, dir: 'ltr' });
        f.notes = el('textarea', { class: 'textarea', maxlength: 2000, style: 'min-height:60px' }); f.notes.value = (a && a.notes) || '';
        f.category.addEventListener('change', function () { f.useful_life_months.placeholder = String(m.default_life[f.category.value] || 60); });
        UI.modal({ title: a ? 'تعديل الأصل ' + a.code : 'أصل ثابت جديد', wide: true, body: el('div', { class: 'form-grid' }, [
          field('اسم الأصل', f.name), field('رقم الأصل', f.code, a ? null : 'اتركه فارغاً ليُرقَّم تلقائياً (AS-0001…).'),
          field('التصنيف', f.category), field('الفرع/القسم', f.department_id),
          field('الموقع التفصيلي', f.location_note), field('الحالة الفنية', f.condition),
          field('الماركة', f.brand), field('الطراز', f.model),
          field('الرقم التسلسلي', f.serial_number), field('تاريخ الشراء', f.purchase_date),
          field('تكلفة الشراء', f.purchase_cost), field('العملة', f.currency),
          field('العمر الإنتاجي (شهر)', f.useful_life_months, 'فارغ = العمر المعتاد للتصنيف.'), field('قيمة الخردة المتوقعة', f.salvage_value),
          field('نهاية الضمان', f.warranty_until), field('المورّد', f.supplier),
          field('رقم الفاتورة', f.invoice_number), field('ملاحظات', f.notes, null, true),
        ]), actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
          var body = {};
          Object.keys(f).forEach(function (k) { body[k] = f[k].value; });
          if (!a && !body.code) delete body.code;
          return api(a ? '/assets/' + a.id : '/assets', { method: a ? 'PATCH' : 'POST', body: body })
            .then(function (r) { UI.toast(a ? 'حُفظ الأصل.' : 'أُضيف الأصل ' + r.code + '.', 'success'); if (done) done(); })
            .catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }).catch(toast);
    }

    function statusDialog(a, action, done) {
      var T = {
        maintenance: ['إرسال للصيانة', 'السبب أو العطل (اختياري)', false, 'btn-primary'],
        repaired: ['عودة من الصيانة', 'ما الذي أُصلح؟ (اختياري)', false, 'btn-primary'],
        lost: ['تسجيل الأصل كمفقود', 'ظروف الفقد (مطلوب)', true, 'btn-danger'],
        disposed: ['استبعاد الأصل', 'سبب الاستبعاد: بيع، تلف، تبرع… (مطلوب)', true, 'btn-danger'],
        restored: ['إعادة الأصل للخدمة', 'سبب الإعادة (مطلوب)', true, 'btn-primary'],
      }[action];
      var note = el('textarea', { class: 'textarea', maxlength: 500, placeholder: T[1], style: 'min-height:70px' });
      var cond = action === 'repaired' || action === 'restored' ? select([['', '— بدون تغيير —']].concat(entries(metaCache ? metaCache.conditions : {})), '') : null;
      UI.modal({ title: T[0] + ' — ' + a.name, body: el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
        action === 'disposed' ? el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: 'يتوقف احتساب الإهلاك من تاريخ الاستبعاد ويُخفى الأصل من السجل الافتراضي. يبقى تاريخه محفوظاً.' })]) : null,
        note, cond ? field('الحالة الفنية الآن', cond) : null,
      ]), actions: [{ label: T[0], class: T[3], onClick: function () {
        var body = { action: action, note: note.value };
        if (cond && cond.value) body.condition = cond.value;
        return api('/assets/' + a.id + '/status', { method: 'POST', body: body }).then(function () { UI.toast('تم: ' + T[0] + '.', 'success'); done(); }).catch(function (e) { toast(e); return false; });
      } }, { label: 'إلغاء', class: 'btn-ghost' }] });
    }

    // ───────── درج الأصل ─────────
    function openAsset(id, onChange) {
      var backdrop = el('div', { class: 'drawer-backdrop' });
      var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'بطاقة الأصل' }, K.loading());
      function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
      function onKey(e) { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close(); }
      backdrop.addEventListener('click', close);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(backdrop); document.body.appendChild(drawer);
      function changed() { if (onChange) onChange(); load(); }
      function load() {
        Promise.all([api('/assets/' + id), meta()]).then(function (r) { draw(r[0], r[1]); }).catch(function (e) { clear(drawer); drawer.appendChild(K.errorBox(e)); });
      }
      function draw(d, m) {
        clear(drawer);
        var a = d.asset, dep = a.depreciation, manage = m.can_manage;
        drawer.appendChild(el('div', { class: 'drawer-head' }, [
          el('span', { class: 'avatar' }, icon('store', 20)),
          el('div', { style: 'flex:1;min-width:0' }, [el('h3', { text: a.name }), el('div', { class: 'meta' }, [
            el('span', { class: 'num', dir: 'ltr', text: a.code }), el('span', { text: a.category_label }), stBadge(A_ST[a.status], a.status_label),
          ])]),
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18)),
        ]));
        var body = el('div', { class: 'drawer-body' });
        if (manage) {
          var acts = [el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { assetDialog(a, changed); } }, [icon('edit', 15), 'تعديل'])];
          if (a.status === 'available') {
            acts.unshift(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { issueDialog({ kind: 'asset', asset_id: a.id }, changed); } }, [icon('key', 15), 'تسليم كعهدة']));
            acts.push(el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { statusDialog(a, 'maintenance', changed); } }, 'صيانة'));
          }
          if (a.status === 'assigned' && a.custody_id) acts.unshift(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { close(); K.go('custody', { id: a.custody_id }); } }, [icon('key', 15), 'العهدة الحالية']));
          if (a.status === 'maintenance') acts.push(el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { statusDialog(a, 'repaired', changed); } }, 'عودة من الصيانة'));
          if (a.status === 'available' || a.status === 'maintenance') acts.push(el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { statusDialog(a, 'lost', changed); } }, 'فُقد'));
          if (['available', 'maintenance', 'lost'].indexOf(a.status) !== -1) acts.push(el('button', { class: 'btn btn-danger-ghost btn-sm', onclick: function () { statusDialog(a, 'disposed', changed); } }, 'استبعاد'));
          if (a.status === 'lost' || a.status === 'disposed') acts.push(el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { statusDialog(a, 'restored', changed); } }, 'إعادة للخدمة'));
          if (!d.custody.length) acts.push(el('button', { class: 'btn btn-danger-ghost btn-sm', onclick: function () {
            UI.confirm('حذف الأصل ' + a.code, 'يُحذف الأصل وتاريخه نهائياً. استخدم الحذف فقط للإدخال الخاطئ؛ للأصول الحقيقية استخدم «استبعاد».', 'حذف', true).then(function (ok) {
              if (ok) api('/assets/' + a.id, { method: 'DELETE' }).then(function () { UI.toast('حُذف الأصل.', 'success'); close(); if (onChange) onChange(); }).catch(toast);
            });
          } }, [icon('trash', 15), 'حذف']));
          body.appendChild(el('div', { class: 'chips', style: 'margin-bottom:12px' }, acts));
        }
        if (a.status === 'assigned' && a.holder_name) body.appendChild(el('div', { class: 'alert alert-info' }, [icon('user', 18), el('span', { text: 'بعهدة: ' + a.holder_name })]));
        function kv(pairs) {
          return el('dl', { class: 'kv' }, pairs.filter(function (p) { return p; }).reduce(function (acc, p) { return acc.concat([el('dt', { text: p[0] }), el('dd', { text: p[1] == null || p[1] === '' ? '—' : String(p[1]) })]); }, []));
        }
        body.appendChild(el('div', { class: 'card panel' }, [el('h3', { text: 'البيانات' }), kv([
          ['الماركة / الطراز', [a.brand, a.model].filter(Boolean).join(' — ')], ['الرقم التسلسلي', a.serial_number],
          ['الفرع/القسم', a.department_name], ['الموقع', a.location_note], ['الحالة الفنية', a.condition_label],
          ['تاريخ الشراء', a.purchase_date ? fmtDate(a.purchase_date) : null], ['المورّد', a.supplier], ['رقم الفاتورة', a.invoice_number],
          ['نهاية الضمان', a.warranty_until ? fmtDate(a.warranty_until) + (a.warranty_active ? ' (ساري)' : ' (منتهٍ)') : null],
          a.status === 'disposed' ? ['سبب الاستبعاد', a.disposal_reason] : null, ['ملاحظات', a.notes],
        ])]));
        if (a.purchase_cost != null) {
          body.appendChild(el('div', { class: 'card panel', style: 'margin-top:12px' }, [el('h3', { text: 'القيمة والإهلاك (قسط ثابت)' }), kv([
            ['تكلفة الشراء', money(a.purchase_cost) + ' ' + a.currency_label], ['العمر الإنتاجي', a.useful_life_months ? a.useful_life_months + ' شهر' : null],
            ['قيمة الخردة', money(a.salvage_value)], ['الإهلاك الشهري', money(dep.monthly)],
            ['أشهر الاستخدام', String(dep.months_used)], ['مجمع الإهلاك', money(dep.accumulated)],
            ['القيمة الدفترية', money(dep.book_value) + ' ' + a.currency_label + (dep.fully_depreciated ? ' (مُهلَك بالكامل)' : '')],
          ]), !a.purchase_date ? el('p', { class: 'hint', text: 'أدخل تاريخ الشراء ليُحتسب الإهلاك.' }) : null]));
        }
        body.appendChild(el('div', { class: 'card panel', style: 'margin-top:12px' }, [el('h3', { text: 'سجل العهد (' + d.custody.length + ')' }),
          d.custody.length ? table(['المرجع', 'الموظف', 'التسليم', 'الإرجاع', 'الحالة'], d.custody.map(function (c) {
            return el('tr', { class: 'row-link', onclick: function () { close(); K.go('custody', { id: c.id }); } }, [
              el('td', { class: 'num', dir: 'ltr', text: c.reference }), el('td', { text: c.employee_name }), el('td', { text: fmtDate(c.issued_date) }),
              el('td', { text: c.returned_date ? fmtDate(c.returned_date) + (c.condition_in_label ? ' — ' + c.condition_in_label : '') : '—' }), el('td', null, stBadge(C_ST[c.status], c.status_label)),
            ]);
          })) : el('p', { class: 'subtle', text: 'لم يُسلَّم هذا الأصل لأي موظف بعد.' })]));
        body.appendChild(el('div', { class: 'card panel', style: 'margin-top:12px' }, [el('h3', { text: 'التاريخ' }),
          table(['التاريخ', 'الحدث', 'التفاصيل', 'بواسطة'], d.events.map(function (e) {
            return el('tr', null, [el('td', { text: fmtDate(e.created_at, true) }), el('td', { text: e.kind_label }),
              el('td', { text: [e.employee_name, e.note].filter(Boolean).join(' — ') || '—' }), el('td', { text: e.admin_name || (e.kind === 'acknowledged' ? 'الموظف' : '—') })]);
          }), { stack: true, main: 1 })]));
        drawer.appendChild(body);
      }
      load();
    }

    // ═════════════ العهد لدى الموظفين ═════════════
    PAGES.custody = function (page, params) {
      var f = { status: 'active', employee: params.employee || '', kind: '' };
      var m = null;
      function load() {
        clear(page); page.appendChild(K.loading());
        var qs = '?status=' + f.status + (f.employee ? '&employee=' + f.employee : '') + (f.kind ? '&kind=' + f.kind : '');
        Promise.all([api('/custody' + qs), meta(true)]).then(function (r) { m = r[1]; draw(r[0].items); if (params.id) { var cid = Number(params.id); params.id = null; openCustody(cid, load); } })
          .catch(function (e) { clear(page); page.appendChild(K.errorBox(e, load)); });
      }
      function draw(items) {
        clear(page);
        var actions = m.can_manage ? [el('button', { class: 'btn btn-primary btn-sm', onclick: function () { issueDialog(null, load); } }, [icon('plus', 16), 'تسليم عهدة'])] : [];
        page.appendChild(K.pageHead('العهد لدى الموظفين', 'الأجهزة والمبالغ والمفاتيح المسلَّمة للموظفين. يصل الموظفَ إشعارٌ ليُقرّ بالاستلام من بوابته، ويُطبع إيصال تسليم للتوقيع.', actions));
        var ss = select([['active', 'القائمة'], ['returned', 'المُسترجعة'], ['lost', 'المفقودة'], ['all', 'الكل']], f.status);
        var es = select([['', 'كل الموظفين']].concat(m.employees.map(function (e) { return [String(e.id), e.full_name + ' (' + e.employee_number + ')']; })), f.employee);
        var ks = select([['', 'كل الأنواع']].concat(entries(m.custody_kinds)), f.kind);
        ss.onchange = function () { f.status = ss.value; load(); };
        es.onchange = function () { f.employee = es.value; load(); };
        ks.onchange = function () { f.kind = ks.value; load(); };
        page.appendChild(el('div', { class: 'card filters' }, [ss, es, ks, el('span', { class: 'subtle', text: items.length + ' عهدة' })]));
        if (!items.length) {
          page.appendChild(el('div', { class: 'card' }, K.emptyState('لا توجد عهد', f.status === 'active' ? 'لا توجد عهد قائمة بهذه المرشحات.' : 'لا نتائج.', 'key')));
          return;
        }
        page.appendChild(el('div', { class: 'card' }, table(['المرجع', 'الموظف', 'العهدة', 'القيمة/الرقم', 'التسليم', 'الإقرار', 'الحالة', ''], items.map(function (c) {
          var open = function () { openCustody(c.id, load); };
          return el('tr', { class: 'row-link', tabindex: '0', onclick: open, onkeydown: function (ev) { if (ev.key === 'Enter') open(); } }, [
            el('td', { class: 'num', dir: 'ltr', text: c.reference }),
            el('td', null, [el('strong', { text: c.employee_name }), el('small', { class: 'subtle', style: 'display:block', text: c.employee_number + (c.department_name ? ' · ' + c.department_name : '') + (c.employee_active ? '' : ' · موقوف') })]),
            el('td', null, [el('span', { text: c.description }), el('small', { class: 'subtle', style: 'display:block', text: c.kind_label })]),
            el('td', { class: 'num', text: custodyValue(c) || '—' }),
            el('td', { text: fmtDate(c.issued_date) + (c.expected_return_date ? ' ← ' + fmtDate(c.expected_return_date) : '') }),
            el('td', null, c.acknowledged_at ? el('span', { class: 'badge badge-success', text: 'أقرّ' }) : c.status === 'active' ? el('span', { class: 'badge badge-warning', text: 'بانتظار الإقرار' }) : el('span', { class: 'subtle', text: '—' })),
            el('td', null, stBadge(C_ST[c.status], c.status_label)),
            el('td', null, el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'طباعة إيصال', title: 'طباعة إيصال', onclick: function (ev) { ev.stopPropagation(); receipt(c.id); } }, icon('printer', 16))),
          ]);
        }), { stack: true, main: 1, status: 6, ref: 0 })));
      }
      load();
    };

    function issueDialog(preset, done) {
      Promise.all([meta(true), api('/assets')]).then(function (r) {
        var m = r[0], avail = r[1].items.filter(function (a) { return a.status === 'available'; });
        if (!m.employees.length) { UI.toast('لا يوجد موظفون نشطون.', 'error'); return; }
        var kind = select(entries(m.custody_kinds), preset && preset.kind || 'asset');
        var emp = select([['', '— اختر الموظف —']].concat(m.employees.map(function (e) { return [String(e.id), e.full_name + ' (' + e.employee_number + ')' + (e.department_name ? ' — ' + e.department_name : '')]; })), preset && preset.employee_id);
        var asset = select([['', avail.length ? '— اختر الأصل —' : 'لا توجد أصول متاحة']].concat(avail.map(function (a) { return [String(a.id), a.code + ' — ' + a.name + (a.serial_number ? ' (' + a.serial_number + ')' : '')]; })), preset && preset.asset_id);
        var amount = input('', { inputmode: 'decimal', dir: 'ltr' });
        var currency = select(entries(m.currencies), 'YER');
        var desc = input('', { maxlength: 200 });
        var qty = input('1', { type: 'number', min: 1, max: 10000, dir: 'ltr' });
        var issued = input(m.today, { type: 'date' });
        var expected = input('', { type: 'date' });
        var cond = select([['', '— حالة الأصل المسجلة —']].concat(entries(m.conditions)), '');
        var note = el('textarea', { class: 'textarea', maxlength: 500, placeholder: 'ملاحظات التسليم (ملحقات، شاحن، رقم الخزينة…)', style: 'min-height:60px' });
        var notify = el('label', { class: 'switch' }, [el('input', { type: 'checkbox', checked: true }), el('span', { class: 'track' }), 'إشعار الموظف ليُقرّ بالاستلام من بوابته']);
        var fAsset = field('الأصل', asset, 'تظهر الأصول المتاحة فقط.', true), fCond = field('الحالة عند التسليم', cond);
        var fAmount = field('المبلغ', amount), fCur = field('العملة', currency);
        var fDesc = field('الوصف', desc, null, true), fQty = field('الكمية', qty);
        function sync() {
          var k = kind.value;
          fAsset.hidden = fCond.hidden = k !== 'asset';
          fAmount.hidden = fCur.hidden = k !== 'cash';
          fQty.hidden = k !== 'item';
          desc.placeholder = k === 'item' ? 'مثال: مفتاح الخزينة الاحتياطي' : 'اختياري';
        }
        kind.addEventListener('change', sync); sync();
        UI.modal({ title: 'تسليم عهدة لموظف', wide: true, body: el('div', { class: 'form-grid' }, [
          field('نوع العهدة', kind), field('الموظف', emp),
          fAsset, fCond, fAmount, fCur, fDesc, fQty,
          field('تاريخ التسليم', issued), field('موعد الإرجاع (اختياري)', expected, 'للعهد المؤقتة؛ يظهر تنبيه عند التأخر.'),
          field('ملاحظات', note, null, true), el('div', { class: 'field full' }, notify),
        ]), actions: [{ label: 'تسليم', class: 'btn-primary', onClick: function () {
          var body = { kind: kind.value, employee_id: emp.value, issued_date: issued.value, expected_return_date: expected.value, note: note.value, notify: notify.querySelector('input').checked, description: desc.value };
          if (kind.value === 'asset') { body.asset_id = asset.value; if (cond.value) body.condition_out = cond.value; }
          if (kind.value === 'cash') { body.amount = amount.value; body.currency = currency.value; }
          if (kind.value === 'item') body.quantity = qty.value;
          if (!body.employee_id) { UI.toast('اختر الموظف.', 'error'); return false; }
          if (kind.value === 'asset' && !body.asset_id) { UI.toast('اختر الأصل.', 'error'); return false; }
          return api('/custody', { method: 'POST', body: body }).then(function (res) {
            UI.toast('سُلّمت العهدة' + (res.notified ? ' وأُشعر الموظف.' : '.'), 'success');
            if (done) done();
            UI.confirm('طباعة إيصال التسليم؟', 'يُطبع إيصال بالعهدة ليوقّعه الموظف وأمين العهدة.', 'طباعة').then(function (ok) { if (ok) receipt(res.id); });
          }).catch(function (e) { toast(e); return false; });
        } }, { label: 'إلغاء', class: 'btn-ghost' }] });
      }).catch(toast);
    }

    // ───────── درج العهدة ─────────
    function openCustody(id, onChange) {
      var backdrop = el('div', { class: 'drawer-backdrop' });
      var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'العهدة' }, K.loading());
      function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
      function onKey(e) { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close(); }
      backdrop.addEventListener('click', close);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(backdrop); document.body.appendChild(drawer);
      function changed() { if (onChange) onChange(); load(); }
      function load() {
        Promise.all([api('/custody/' + id), meta()]).then(function (r) { draw(r[0].custody, r[1]); }).catch(function (e) { clear(drawer); drawer.appendChild(K.errorBox(e)); });
      }
      function draw(c, m) {
        clear(drawer);
        drawer.appendChild(el('div', { class: 'drawer-head' }, [
          el('span', { class: 'avatar' }, icon('key', 20)),
          el('div', { style: 'flex:1;min-width:0' }, [el('h3', { text: c.description }), el('div', { class: 'meta' }, [
            el('span', { class: 'num', dir: 'ltr', text: c.reference }), el('span', { text: c.kind_label }), stBadge(C_ST[c.status], c.status_label),
          ])]),
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18)),
        ]));
        var body = el('div', { class: 'drawer-body' });
        var acts = [el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { receipt(c.id); } }, [icon('printer', 15), 'إيصال التسليم'])];
        if (m.can_manage && c.status === 'active') {
          acts.unshift(el('button', { class: 'btn btn-primary btn-sm', onclick: function () { returnDialog(c, m, changed); } }, [icon('check', 15), 'استلام العهدة']));
          acts.push(el('button', { class: 'btn btn-danger-ghost btn-sm', onclick: function () { lostDialog(c, changed); } }, 'فُقدت'));
        }
        if (c.asset_id) acts.push(el('button', { class: 'btn btn-ghost btn-sm', onclick: function () { close(); K.go('assets', { id: c.asset_id }); } }, [icon('store', 15), 'بطاقة الأصل']));
        body.appendChild(el('div', { class: 'chips', style: 'margin-bottom:12px' }, acts));
        if (c.status === 'active' && !c.employee_active) body.appendChild(el('div', { class: 'alert alert-danger' }, [icon('alert', 18), el('span', { text: 'الموظف موقوف ولديه هذه العهدة. استلمها منه أو سجّلها كمفقودة.' })]));
        var pairs = [
          ['الموظف', c.employee_name + ' (' + c.employee_number + ')'], ['الفرع/القسم', c.department_name],
          c.kind === 'asset' ? ['الأصل', (c.asset_code || '') + ' — ' + (c.asset_name || '') + (c.asset_serial ? ' — ' + c.asset_serial : '')] : null,
          c.kind === 'cash' ? ['المبلغ', money(c.amount) + ' ' + (c.currency_label || '')] : null,
          c.kind === 'item' ? ['الكمية', String(c.quantity)] : null,
          ['تاريخ التسليم', fmtDate(c.issued_date)], ['موعد الإرجاع', c.expected_return_date ? fmtDate(c.expected_return_date) : null],
          ['الحالة عند التسليم', c.condition_out_label], ['ملاحظات التسليم', c.issue_note], ['سلّمها', c.issued_by_name],
          ['إقرار الموظف', c.acknowledged_at ? 'أقرّ بالاستلام في ' + fmtDate(c.acknowledged_at, true) : 'لم يُقرّ بعد'],
        ];
        if (c.status !== 'active') pairs = pairs.concat([
          [c.status === 'lost' ? 'تاريخ تسجيل الفقد' : 'تاريخ الإرجاع', c.returned_date ? fmtDate(c.returned_date) : null],
          c.kind === 'asset' && c.status === 'returned' ? ['الحالة عند الإرجاع', c.condition_in_label] : null,
          c.kind === 'cash' && c.status === 'returned' ? ['المبلغ المُعاد', money(c.returned_amount) + ' ' + (c.currency_label || '')] : null,
          ['ملاحظات', c.return_note], ['استلمها', c.received_by_name],
        ]);
        body.appendChild(el('div', { class: 'card panel' }, el('dl', { class: 'kv' }, pairs.filter(Boolean).reduce(function (acc, p) {
          return acc.concat([el('dt', { text: p[0] }), el('dd', { text: p[1] == null || p[1] === '' ? '—' : String(p[1]) })]);
        }, []))));
        drawer.appendChild(body);
      }
      load();
    }

    function returnDialog(c, m, done) {
      var date = input(m.today, { type: 'date' });
      var cond = select(entries(m.conditions), c.condition_out || 'good');
      var maint = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'إرسال الأصل للصيانة بعد الاستلام']);
      var amount = input(c.amount, { inputmode: 'decimal', dir: 'ltr' });
      var note = el('textarea', { class: 'textarea', maxlength: 500, placeholder: c.kind === 'cash' ? 'مطلوب إذا كان المبلغ المُعاد أقل (مثال: صُرف منه بفواتير…)' : 'ملاحظات الاستلام', style: 'min-height:60px' });
      UI.modal({ title: 'استلام العهدة ' + c.reference, body: el('div', { class: 'form-grid' }, [
        field('تاريخ الاستلام', date),
        c.kind === 'asset' ? field('الحالة عند الإرجاع', cond, 'الأصل التالف يُرسل للصيانة تلقائياً.') : c.kind === 'cash' ? field('المبلغ المُعاد (' + (c.currency_label || '') + ')', amount, 'من أصل ' + money(c.amount)) : el('div'),
        c.kind === 'asset' ? el('div', { class: 'field full' }, maint) : null,
        field('ملاحظات', note, null, true),
      ]), actions: [{ label: 'تأكيد الاستلام', class: 'btn-primary', onClick: function () {
        var body = { returned_date: date.value, note: note.value };
        if (c.kind === 'asset') { body.condition_in = cond.value; if (maint.querySelector('input').checked) body.asset_status = 'maintenance'; }
        if (c.kind === 'cash') body.returned_amount = amount.value;
        return api('/custody/' + c.id + '/return', { method: 'POST', body: body }).then(function () { UI.toast('استُلمت العهدة وأُغلقت.', 'success'); done(); }).catch(function (e) { toast(e); return false; });
      } }, { label: 'إلغاء', class: 'btn-ghost' }] });
    }
    function lostDialog(c, done) {
      var note = el('textarea', { class: 'textarea', maxlength: 500, placeholder: 'ظروف الفقد والإجراء المتخذ (مطلوب)', style: 'min-height:70px' });
      UI.modal({ title: 'تسجيل العهدة ' + c.reference + ' كمفقودة', body: el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
        el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: 'تُغلق العهدة كمفقودة' + (c.kind === 'asset' ? ' ويُسجّل الأصل كمفقود' : '') + '. أي تحميل مالي على الموظف يُعالَج خارج النظام وفق سياسة الشركة.' })]),
        note,
      ]), actions: [{ label: 'تسجيل الفقد', class: 'btn-danger', onClick: function () {
        return api('/custody/' + c.id + '/lost', { method: 'POST', body: { note: note.value } }).then(function () { UI.toast('سُجّلت العهدة كمفقودة.', 'success'); done(); }).catch(function (e) { toast(e); return false; });
      } }, { label: 'إلغاء', class: 'btn-ghost' }] });
    }
  };
})();
