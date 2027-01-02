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


  // ───────── البحث الذكي (شركة، عميل مدين، حساب بنكي، زميل) + المفضلة ─────────
  // يطابق العربية بمرونة: يتجاهل التشكيل والتطويل و«ال»، ويوحّد أ/إ/آ وة/ه وى/ي، ويقبل الأرقام العربية،
  // ويبحث في الاسم ورقم الحساب والمنطقة، ويسامح الأخطاء البسيطة عند عدم وجود تطابق مباشر.
  var favs = { company: [], debtor: [], bank: [] };
  function norm(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1776); })
      .replace(/[^0-9a-z\u0621-\u064A\u066E-\u06D3]+/g, ' ').trim();
  }
  function words(s) { return s ? s.split(' ').map(function (w) { return w.length > 3 && w.indexOf('ال') === 0 ? w.slice(2) : w; }) : []; }
  function subseq(q, h) { var i = 0; for (var j = 0; j < h.length && i < q.length; j++) if (h[j] === q[i]) i++; return i === q.length; }
  function isFav(kind, id) { return !!(kind && favs[kind] && favs[kind].indexOf(String(id)) >= 0); }
  /** درجة المطابقة (0 = لا تطابق) */
  function score(item, q) {
    if (!item._n) { item._n = norm(item.label); item._h = norm([item.label, item.sub, item.extra].join(' ')); item._w = words(item._h); }
    var toks = words(norm(q)); var total = 0;
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i]; var best = 0;
      for (var k = 0; k < item._w.length; k++) {
        var w = item._w[k];
        if (w === t) { best = 60; break; }
        if (w.indexOf(t) === 0) best = Math.max(best, 45);
        else if (/^\d+$/.test(t) && t.length >= 3 && w.slice(-t.length) === t) best = Math.max(best, 40); // آخر أرقام الحساب
        else if (w.indexOf(t) > 0) best = Math.max(best, 20);
      }
      if (!best && item._h.replace(/ /g, '').indexOf(t) >= 0) best = 15;
      if (!best) return 0;
      total += best;
    }
    if (item._n.indexOf(norm(q)) === 0) total += 40;
    return total;
  }
  function fuzzy(item, q) { var c = norm(q).replace(/ /g, ''); return c.length >= 3 && subseq(c, item._h.replace(/ /g, '')) ? 5 : 0; }

  function picker(f, hidden) {
    var kind = f.kind || null; var items = f.items || [];
    var listId = 'agp-list-' + f.name; var active = -1; var shown = []; var tab = 'all';
    var search = el('input', { class: 'input ag-pick-q', id: 'agf-' + f.name, type: 'search', autocomplete: 'off', enterkeyhint: 'search',
      role: 'combobox', 'aria-expanded': 'true', 'aria-controls': listId, 'aria-autocomplete': 'list', placeholder: f.placeholder || 'ابحث بالاسم أو الرقم…' });
    var list = el('div', { class: 'ag-pick-list', id: listId, role: 'listbox', 'aria-label': f.label });
    var count = el('span', { class: 'ag-pick-count', 'aria-live': 'polite' });
    var favTab = kind ? el('button', { type: 'button', class: 'ag-pick-tab', 'aria-pressed': 'false', onclick: function () { setTab(tab === 'fav' ? 'all' : 'fav'); } }, [icon('star', 14), el('span', { text: ' المفضلة' })]) : null;
    var tools = el('div', { class: 'ag-pick-tools' }, [favTab, count]);
    var sel = el('div', { class: 'ag-pick-sel', hidden: true });
    var box = el('div', { class: 'ag-pick' }, [el('div', { class: 'ag-pick-search' }, [icon('search', 16, 'ag-pick-ic'), search]), tools, list, sel]);
    hidden.focus = function () { if (!sel.hidden) change(); search.focus(); };
    function byId(id) { for (var i = 0; i < items.length; i++) if (String(items[i].id) === String(id)) return items[i]; return null; }
    function setTab(t) { tab = t; if (favTab) { favTab.setAttribute('aria-pressed', t === 'fav' ? 'true' : 'false'); favTab.classList.toggle('on', t === 'fav'); } render(); }
    function star(it) {
      if (!kind) return null;
      var on = isFav(kind, it.id);
      return el('button', { type: 'button', class: 'ag-pick-star' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false',
        'aria-label': (on ? 'إزالة ' : 'إضافة ') + it.label + (on ? ' من المفضلة' : ' إلى المفضلة'),
        onclick: function (e) { e.stopPropagation(); toggleFav(it); } }, [icon('star', 18)]);
    }
    function toggleFav(it) {
      var on = !isFav(kind, it.id); var prev = favs[kind].slice();
      favs[kind] = on ? favs[kind].concat([String(it.id)]) : favs[kind].filter(function (x) { return x !== String(it.id); });
      render(); if (!sel.hidden) showSel(it);
      P.api('/agent/favorites', { method: 'POST', body: { kind: kind, id: it.id, on: on } }).then(function (r) {
        if (r && r.favorites) favs = r.favorites;
        UI.toast(on ? 'أُضيف إلى المفضلة.' : 'أُزيل من المفضلة.', 'success');
      }).catch(function (e) { favs[kind] = prev; render(); if (!sel.hidden) showSel(it); UI.toast(e.message, 'error'); });
    }
    function row(it, i) {
      return el('div', { class: 'ag-pick-opt' + (i === active ? ' active' : ''), role: 'option', id: listId + '-' + i, 'aria-selected': i === active ? 'true' : 'false',
        onclick: function () { choose(it); } }, [
        el('div', { class: 'ag-pick-txt' }, [el('strong', { text: it.label }), it.sub ? el('span', { text: it.sub }) : null]),
        star(it),
      ]);
    }
    function head(t) { return el('div', { class: 'ag-pick-head', role: 'presentation', text: t }); }
    function render() {
      var q = search.value.trim(); list.textContent = ''; shown = [];
      var pool = tab === 'fav' ? items.filter(function (it) { return isFav(kind, it.id); }) : items;
      if (favTab) favTab.lastChild.textContent = ' المفضلة' + (favs[kind].length ? ' (' + items.filter(function (it) { return isFav(kind, it.id); }).length + ')' : '');
      if (q) {
        var scored = pool.map(function (it) { var s = score(it, q); return { it: it, s: s ? s + (isFav(kind, it.id) ? 15 : 0) + Math.min(it.uses || 0, 10) : 0 }; })
          .filter(function (x) { return x.s > 0; });
        var fuzzyHit = false;
        if (!scored.length) { scored = pool.map(function (it) { return { it: it, s: fuzzy(it, q) }; }).filter(function (x) { return x.s > 0; }); fuzzyHit = scored.length > 0; }
        scored.sort(function (a, b) { return b.s - a.s || a.it.label.localeCompare(b.it.label, 'ar'); });
        shown = scored.slice(0, 40).map(function (x) { return x.it; });
        if (fuzzyHit) list.appendChild(head('لا تطابق تام — أقرب النتائج'));
        shown.forEach(function (it, i) { list.appendChild(row(it, i)); });
        count.textContent = scored.length ? scored.length + ' نتيجة' : '';
        if (!scored.length) list.appendChild(el('div', { class: 'ag-pick-empty', text: 'لا توجد نتيجة لـ «' + q + '». جرّب جزءاً من الاسم أو آخر أرقام الحساب.' }));
      } else {
        var fav = kind ? pool.filter(function (it) { return isFav(kind, it.id); }) : [];
        var freq = tab === 'fav' ? [] : pool.filter(function (it) { return (it.uses || 0) > 0 && !isFav(kind, it.id); }).slice(0, 5);
        var seen = {}; fav.concat(freq).forEach(function (it) { seen[it.id] = 1; });
        var rest = tab === 'fav' ? [] : pool.filter(function (it) { return !seen[it.id]; });
        var add = function (title, arr) { if (!arr.length) return; if (title) list.appendChild(head(title)); arr.forEach(function (it) { list.appendChild(row(it, shown.length)); shown.push(it); }); };
        add(fav.length && (freq.length || rest.length) ? 'المفضلة' : null, fav);
        add('الأكثر استخداماً', freq);
        add(fav.length || freq.length ? 'الكل' : null, rest.slice(0, 60));
        count.textContent = items.length > 8 ? items.length + ' عنصر' : '';
        if (tab === 'fav' && !fav.length) list.appendChild(el('div', { class: 'ag-pick-empty', text: 'لا توجد عناصر مفضلة بعد. اضغط النجمة بجانب أي عنصر لإضافته.' }));
        if (rest.length > 60) list.appendChild(el('div', { class: 'ag-pick-empty', text: 'اكتب للبحث في بقية العناصر (' + (rest.length - 60) + ').' }));
      }
      if (active >= shown.length) active = shown.length - 1;
      search.setAttribute('aria-activedescendant', active >= 0 ? listId + '-' + active : '');
    }
    function showSel(it) {
      sel.textContent = '';
      sel.appendChild(el('div', { class: 'ag-pick-txt' }, [el('strong', { text: it.label }), it.sub ? el('span', { text: it.sub }) : null]));
      sel.appendChild(star(it));
      sel.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'تغيير', onclick: change }));
    }
    function choose(it) {
      hidden.value = it.id; active = -1;
      showSel(it); sel.hidden = false;
      box.querySelector('.ag-pick-search').hidden = true; tools.hidden = true; list.hidden = true; search.setAttribute('aria-expanded', 'false');
      hidden.dispatchEvent(new Event('change'));
    }
    function change() {
      hidden.value = ''; sel.hidden = true;
      box.querySelector('.ag-pick-search').hidden = false; tools.hidden = false; list.hidden = false; search.setAttribute('aria-expanded', 'true');
      search.value = ''; render(); hidden.dispatchEvent(new Event('change'));
      window.setTimeout(function () { search.focus(); }, 0);
    }
    search.addEventListener('input', function () { active = shown.length && search.value.trim() ? 0 : -1; render(); });
    search.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!shown.length) return;
        active = e.key === 'ArrowDown' ? Math.min(shown.length - 1, active + 1) : Math.max(0, active - 1); render();
        var a = document.getElementById(listId + '-' + active); if (a && a.scrollIntoView) a.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault(); if (active >= 0 && shown[active]) choose(shown[active]); else if (shown.length === 1) choose(shown[0]);
      } else if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; render(); }
    });
    render();
    var pre = f.value != null && f.value !== '' ? byId(f.value) : (items.length === 1 ? items[0] : null);
    if (pre) window.setTimeout(function () { choose(pre); }, 0);
    return box;
  }
  function pickItems(kind, list) {
    return list.map(function (x) {
      if (kind === 'company') return { id: x.id, label: x.name, sub: '', uses: x.uses || 0 };
      if (kind === 'bank') return { id: x.id, label: x.name, sub: x.account_number ? 'رقم الحساب ' + x.account_number : '', extra: x.account_number || '', uses: x.uses || 0 };
      if (kind === 'debtor') return { id: x.id, label: x.name, sub: 'المتبقي ' + money(x.debt) + (x.region ? ' · ' + x.region : ''), extra: x.region || '', uses: 0 };
      return { id: x.id, label: x.name, sub: '', uses: x.uses || 0 };
    });
  }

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
      var pick = null;
      if (f.type === 'pick') {
        input = el('input', { type: 'hidden', id: id + '-v', name: f.name });
        pick = picker(f, input);
      } else if (f.type === 'select') {
        input = el('select', { class: 'select', id: id, name: f.name }, [el('option', { value: '', text: f.placeholder || '— اختر —' })].concat((f.options || []).map(function (o) {
          return el('option', { value: o.value, text: o.label });
        })));
      } else if (f.type === 'textarea') {
        input = el('textarea', { class: 'textarea', id: id, name: f.name, rows: 2, maxlength: 300 });
      } else {
        input = el('input', { class: 'input', id: id, name: f.name, type: f.type === 'number' ? 'text' : f.type || 'text', inputmode: f.type === 'number' ? 'decimal' : null,
          dir: f.dir || (f.type === 'number' || f.type === 'date' || f.type === 'time' ? 'ltr' : null), maxlength: f.max || 120, autocomplete: 'off' });
      }
      if (f.value != null && !pick) input.value = f.value;
      inputs[f.name] = input;
      var hint = f.hint ? el('span', { class: 'hint', text: typeof f.hint === 'function' ? '' : f.hint }) : null;
      wraps[f.name] = el('div', { class: 'field' + (pick ? ' field-pick' : '') }, [el('label', { class: 'label', for: id }, [f.label, f.required ? el('span', { class: 'req', text: ' *' }) : null]), pick ? input : null, pick || input, hint]);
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
          if (f.required && !v[f.name]) { err.textContent = f.type === 'pick' ? 'اختر من «' + f.label + '».' : 'أكمل حقل «' + f.label + '».'; err.hidden = false; inputs[f.name].focus(); return false; }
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
          if (submit.receipt) { try { shareNext = submit.receipt(v, r || {}); if (shareNext) { shareNext.duplicate = !!(r && r.duplicate); shareNext.at = new Date(); lastReceipt.share = shareNext; } } catch (x) { shareNext = null; } }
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
  var shareNext = null;
  function done(msg, r) {
    var s = shareNext; shareNext = null;
    if (!lastReceipt && !s) { // الإيصال داخل الصفحة يغني عن التنبيه
      if (r && r.duplicate) UI.toast('هذه العملية مسجّلة مسبقاً.', 'info');
      else UI.toast(msg, 'success');
    }
    var w = r && r.result && r.result.ceiling_warning;
    if (w) UI.toast('تنبيه: تجاوزت إيداعات اليوم سقف هذا الحساب البنكي بمقدار ' + money(w.over_by) + '.', 'error');
    var pr = page();
    // بعد تحديث البيانات: نافذة «تمت العملية» مع نص جاهز للنسخ والمشاركة (رصيد العهدة بعد العملية)
    if (s) (pr || Promise.resolve()).then(function () { receiptDialog(s); });
  }

  // ───────── إيصال العملية ونصّ المشاركة (واتساب / نسخ / مشاركة الجهاز) ─────────
  function byId(list, id) { return (list || []).filter(function (x) { return x.id === id; })[0] || null; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function hhmm(d) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  /** الإيصال: { kind, title, rows: [[رمز, عنوان, قيمة]], status, after(data) → صفوف تُحسب بعد التحديث } */
  function receiptText(s) {
    var d = s.at || new Date();
    var L = [(s.duplicate ? 'ℹ️ العملية مسجّلة مسبقاً' : s.pending ? '📨 ' + s.title : '✅ تمت العملية بنجاح'), ''];
    L.push('📌 نوع العملية: ' + s.kind);
    s.rows.forEach(function (x) { if (x && x[2] != null && x[2] !== '') L.push(x[0] + ' ' + x[1] + ': ' + x[2]); });
    if (s.voucher) L.push('🧾 رقم السند: ' + s.voucher);
    L.push('📅 التاريخ: ' + ymd(d));
    L.push('⏰ الوقت: ' + hhmm(d));
    L.push('🧑‍💼 المندوب: ' + (data && data.agent ? data.agent.name : ''));
    var after = s.after && data ? s.after(data).filter(function (x) { return x && x[2] != null && x[2] !== ''; }) : [];
    if (after.length || s.status) {
      L.push('───────────────');
      after.forEach(function (x) { L.push(x[0] + ' ' + x[1] + ': ' + x[2]); });
      if (s.status) L.push('⏳ الحالة: ' + s.status);
    }
    L.push('');
    L.push('أبو حذيفة للصرافة والتحويلات');
    return L.join('\n');
  }
  function copyText(text, box) {
    var ok = function () { UI.toast('نُسخ النص.', 'success'); };
    var fallback = function () { if (box) { box.focus(); box.select(); } try { document.execCommand('copy'); ok(); } catch (e) { UI.toast('انسخ النص يدوياً.', 'info'); } };
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
  }
  function shareActions(text, box) {
    var wa = el('a', { class: 'btn btn-primary ag-share-wa', href: 'https://wa.me/?text=' + encodeURIComponent(text), target: '_blank', rel: 'noopener', 'data-share-wa': '1' },
      [icon('whatsapp', 16), el('span', { text: 'واتساب' })]);
    var copy = el('button', { type: 'button', class: 'btn btn-secondary', 'data-share-copy': '1', onclick: function () { copyText(text, box); } }, [icon('copy', 16), el('span', { text: 'نسخ' })]);
    var native = navigator.share ? el('button', { type: 'button', class: 'btn btn-secondary', onclick: function () {
      navigator.share({ text: text }).catch(function () {});
    } }, [icon('share', 16), el('span', { text: 'مشاركة' })]) : null;
    return el('div', { class: 'ag-share-actions' }, [wa, copy, native]);
  }
  function shareDialog(title, text) {
    var box = el('textarea', { class: 'textarea ag-share-text', rows: Math.min(16, text.split('\n').length + 1), readonly: true, 'aria-label': 'نص المشاركة', dir: 'rtl' });
    box.value = text;
    return UI.modal({ title: title, body: el('div', { class: 'emp-form' }, [box, shareActions(text, box)]),
      actions: [{ label: 'إغلاق', class: 'btn-ghost', value: null }] });
  }
  function receiptDialog(s) {
    var text = receiptText(s);
    var box = el('textarea', { class: 'textarea ag-share-text', rows: Math.min(18, text.split('\n').length + 1), readonly: true, 'aria-label': 'نص الإيصال', dir: 'rtl' });
    box.value = text;
    var head = el('div', { class: 'ag-receipt-head' + (s.duplicate ? ' is-dup' : '') }, [
      el('span', { class: 'ag-receipt-ic', 'aria-hidden': 'true' }, icon(s.pending ? 'inbox' : 'check', 20)),
      el('span', null, [el('strong', { text: s.duplicate ? 'العملية مسجّلة مسبقاً' : s.pending ? s.title : 'تمت العملية بنجاح' }), el('span', { class: 'subtle', text: s.kind + ' · ' + money(s.amount) })]),
    ]);
    return UI.modal({ title: 'إيصال العملية', body: el('div', { class: 'emp-form ag-receipt-dlg' }, [head, box, shareActions(text, box),
      el('p', { class: 'subtle', text: 'أرسله للعميل أو في مجموعة الواتساب، أو انسخه والصقه حيث تريد.' })]),
      actions: [{ label: 'إغلاق', class: 'btn-ghost', value: null }] });
  }
  /** مشاركة عملية سابقة من «عمليات اليوم» */
  function shareOp(o) {
    var st = OP_STATUS[o.status];
    var L = ['🧾 ' + o.label, '', '💰 المبلغ: ' + money(o.amount)];
    if (o.target) L.push('📍 الجهة: ' + o.target);
    if (o.details && o.details !== o.target) L.push('📝 ملاحظات: ' + o.details);
    L.push('📅 التاريخ: ' + (data ? data.date : ymd(new Date())));
    if (o.time) L.push('⏰ الوقت: ' + o.time);
    L.push('🧑‍💼 المندوب: ' + (data && data.agent ? data.agent.name : ''));
    if (st) L.push('⏳ الحالة: ' + st[0]);
    L.push('', 'أبو حذيفة للصرافة والتحويلات');
    shareDialog('مشاركة العملية', L.join('\n'));
  }
  var BAL = function (d) { return ['💵', 'رصيد عهدتك بعد العملية', signed(d.balance)]; };
  var V = function (r) { return r && r.result ? r.result.voucher || null : null; };
  function post(path, body) { return P.api(path, { method: 'POST', body: body }); }
  function txSend(type, build) { return function (v, key) { var b = build(v); b.type = type; b.key = key; return post('/agent/tx', b); }; }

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
        { name: 'company_id', label: 'الشركة', type: 'pick', kind: 'company', items: pickItems('company', comps), placeholder: 'ابحث عن الشركة…', required: true, show: function (v) { return v.kind === 'company'; } },
        { name: 'customer_name', label: 'اسم العميل', show: function (v) { return v.kind === 'company'; } },
        { name: 'debtor_id', label: 'العميل المدين', type: 'pick', kind: 'debtor', items: pickItems('debtor', debs), placeholder: 'ابحث باسم العميل أو المنطقة…', value: pre, required: true, show: function (v) { return v.kind === 'debtor'; } },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], {
        warn: function (v) { var d = v.kind === 'debtor' ? debtOf(v.debtor_id) : null; return d != null && v.amount > d ? 'المبلغ (' + money(v.amount) + ') أكبر من دين العميل (' + money(d) + ').' : null; },
        receipt: function (v, r) {
          var c = byId(comps, v.company_id), dbt = byId(debs, v.debtor_id);
          return { kind: v.kind === 'company' ? 'تحصيل لصالح شركة' : 'تحصيل من عميل مدين', amount: v.amount, voucher: V(r),
            rows: [['💰', 'المبلغ', money(v.amount)], c && v.kind === 'company' ? ['🏢', 'الشركة', c.name] : null, v.kind === 'company' ? ['👤', 'العميل', v.customer_name] : null,
              dbt && v.kind === 'debtor' ? ['👤', 'العميل', dbt.name + (dbt.region ? ' (' + dbt.region + ')' : '')] : null, ['📝', 'ملاحظات', v.details]],
            after: function (d) { var n = v.kind === 'debtor' ? byId(d.debtors, v.debtor_id) : null; return [n ? ['💳', 'الدين المتبقي على العميل', money(n.debt)] : null, BAL(d)]; } };
        },
        send: txSend('collection', function (v) { return v.kind === 'company' ? { company_id: v.company_id, customer_name: v.customer_name, amount: v.amount, details: v.details } : { debtor_id: v.debtor_id, amount: v.amount, details: v.details }; }),
      }).then(function (r) { if (r) done('سُجّل التحصيل.', r); });
    } },
    { id: 'deposit', label: 'إيداع بنكي', ic: 'building', sub: 'إيداع نقد من عهدتك في حساب بنكي', run: function () {
      var banks = data.banks.filter(function (b) { return b.has_company; });
      if (!banks.length) return UI.toast('لا توجد حسابات بنكية متاحة لك.', 'error');
      var bankOf = function (id) { return banks.filter(function (b) { return b.id === id; })[0]; };
      formDialog('تسجيل إيداع بنكي', 'يُخصم المبلغ من عهدتك.', [
        { name: 'bank_account_id', label: 'الحساب البنكي', type: 'pick', kind: 'bank', items: pickItems('bank', banks), placeholder: 'ابحث باسم البنك أو آخر أرقام الحساب…', required: true,
          hint: function (v) { var b = bankOf(v.bank_account_id); return b && b.ceiling > 0 ? 'سقف اليوم ' + money(b.ceiling) + ' · المُودَع اليوم ' + money(b.used_today) + ' · المتبقي ' + money(Math.max(0, b.ceiling - b.used_today)) : ''; } },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], {
        warn: function (v) { var b = bankOf(v.bank_account_id); return b && b.ceiling > 0 && b.used_today + v.amount > b.ceiling ? 'هذا الإيداع يتجاوز السقف اليومي للحساب بمقدار ' + money(b.used_today + v.amount - b.ceiling) + '.' : null; },
        receipt: function (v, r) {
          var b = bankOf(v.bank_account_id);
          return { kind: 'إيداع بنكي', amount: v.amount, voucher: V(r),
            rows: [['💰', 'المبلغ', money(v.amount)], b ? ['🏦', 'الحساب البنكي', b.name + (b.account_number ? ' — ' + b.account_number : '')] : null, ['📝', 'ملاحظات', v.details]],
            after: function (d) { var n = byId(d.banks, v.bank_account_id); return [n && n.ceiling > 0 ? ['📊', 'المتبقي من سقف اليوم', money(Math.max(0, n.ceiling - n.used_today))] : null, BAL(d)]; } };
        },
        send: txSend('deposit', function (v) { return { bank_account_id: v.bank_account_id, amount: v.amount, details: v.details }; }),
      }).then(function (r) { if (r) done('سُجّل الإيداع.', r); });
    } },
    { id: 'bank_withdrawal', label: 'سحب بنكي', ic: 'upload', sub: 'نقد استلمته من البنك يُضاف لعهدتك', run: function () {
      var banks = data.banks.filter(function (b) { return b.has_company; });
      if (!banks.length) return UI.toast('لا توجد حسابات بنكية متاحة لك.', 'error');
      formDialog('تسجيل سحب بنكي', 'يُضاف المبلغ إلى عهدتك.', [
        { name: 'bank_account_id', label: 'الحساب البنكي', type: 'pick', kind: 'bank', items: pickItems('bank', banks), placeholder: 'ابحث باسم البنك أو آخر أرقام الحساب…', required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], { receipt: function (v, r) {
          var b = byId(banks, v.bank_account_id);
          return { kind: 'سحب بنكي', amount: v.amount, voucher: V(r), after: function (d) { return [BAL(d)]; },
            rows: [['💰', 'المبلغ', money(v.amount)], b ? ['🏦', 'الحساب البنكي', b.name + (b.account_number ? ' — ' + b.account_number : '')] : null, ['📝', 'ملاحظات', v.details]] };
        }, send: txSend('bank_withdrawal', function (v) { return { bank_account_id: v.bank_account_id, amount: v.amount, details: v.details }; }) })
        .then(function (r) { if (r) done('سُجّل السحب.', r); });
    } },
    { id: 'expense', label: 'مصروف', ic: 'wallet', sub: 'مصروف دفعته من عهدتك', run: function () {
      var types = Object.keys(data.expense_types).map(function (k) { return { value: k, label: data.expense_types[k] }; }).concat([{ value: 'OTHER', label: 'أخرى (اكتب النوع)' }]);
      formDialog('تسجيل مصروف', 'يُخصم المبلغ من عهدتك.', [
        { name: 'expense_type', label: 'نوع المصروف', type: 'select', options: types, required: true },
        { name: 'other', label: 'اكتب نوع المصروف', required: true, max: 40, show: function (v) { return v.expense_type === 'OTHER'; } },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'التفاصيل', type: 'textarea' },
      ], { receipt: function (v, r) {
          var t = v.expense_type === 'OTHER' ? v.other : (data.expense_types[v.expense_type] || v.expense_type);
          return { kind: 'مصروف', amount: v.amount, voucher: V(r), after: function (d) { return [BAL(d)]; },
            rows: [['💰', 'المبلغ', money(v.amount)], ['🗂️', 'نوع المصروف', t], ['📝', 'التفاصيل', v.details]] };
        }, send: txSend('expense', function (v) { return { expense_type: v.expense_type === 'OTHER' ? v.other : v.expense_type, amount: v.amount, details: v.details }; }) })
        .then(function (r) { if (r) done('سُجّل المصروف.', r); });
    } },
    { id: 'delivery', label: 'تسليم لزميل', ic: 'users', sub: 'تسليم عهدة مباشرة لمستخدم آخر', run: function () {
      if (!data.users.length) return UI.toast('لا يوجد مستخدمون متاحون للتسليم.', 'error');
      formDialog('تسليم عهدة لزميل', 'يُخصم المبلغ من عهدتك ويُضاف لعهدة المستلم فوراً، ويصله إشعار.', [
        { name: 'to_user_id', label: 'المستلم', type: 'pick', items: pickItems('user', data.users), placeholder: 'ابحث باسم الزميل…', required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'details', label: 'ملاحظات', type: 'textarea' },
      ], { receipt: function (v, r) {
          var u = byId(data.users, v.to_user_id);
          return { kind: 'تسليم عهدة لزميل', amount: v.amount, voucher: V(r), after: function (d) { return [BAL(d)]; },
            rows: [['💰', 'المبلغ', money(v.amount)], ['🤝', 'المستلم', u ? u.name : null], ['📝', 'ملاحظات', v.details]] };
        }, send: txSend('delivery', function (v) { return { to_user_id: v.to_user_id, amount: v.amount, details: v.details }; }) })
        .then(function (r) { if (r) done('تم التسليم.', r); });
    } },
    { id: 'request', label: 'طلب عهدة', ic: 'inbox', sub: 'اطلب مبلغاً من زميل (يقبله أو يرفضه)', run: function () {
      if (!data.users.length) return UI.toast('لا يوجد مستخدمون متاحون.', 'error');
      formDialog('طلب عهدة من زميل', 'يصل الطلب إلى الزميل، وعند قبوله يُحوَّل المبلغ من عهدته إلى عهدتك.', [
        { name: 'to_user_id', label: 'المطلوب منه', type: 'pick', items: pickItems('user', data.users), placeholder: 'ابحث باسم الزميل…', required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'reason', label: 'السبب', type: 'textarea' },
      ], { noRetry: true, receipt: function (v) {
          var u = byId(data.users, v.to_user_id);
          return { kind: 'طلب عهدة', title: 'أُرسل طلب العهدة', pending: true, amount: v.amount, status: 'بانتظار رد ' + (u ? u.name : 'الزميل'),
            rows: [['💰', 'المبلغ المطلوب', money(v.amount)], ['🙋', 'المطلوب منه', u ? u.name : null], ['📝', 'السبب', v.reason]] };
        }, send: function (v) { return post('/agent/requests', { to_user_id: v.to_user_id, amount: v.amount, reason: v.reason }); } })
        .then(function (r) { if (r) done('أُرسل الطلب.', null); });
    } },
    { id: 'external_handover', label: 'تسليم خارجي', ic: 'share', sub: 'تسليم عهدة لحساب تسوية العملاء أو الصندوق', run: function () {
      formDialog('تسليم عهدة خارجي', 'يُخصم المبلغ من عهدتك ويُقيَّد على الجهة المختارة.', [
        { name: 'destination', label: 'الجهة', type: 'select', options: [{ value: 'debtor_settlement', label: 'حساب تسوية العملاء' }, { value: 'general_fund', label: 'الصندوق الرئيسي' }], value: 'debtor_settlement', required: true },
        { name: 'party', label: 'اسم الشخص/الجهة المستلمة', required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
      ], { receipt: function (v, r) {
          return { kind: 'تسليم عهدة خارجي', amount: v.amount, voucher: V(r), after: function (d) { return [BAL(d)]; },
            rows: [['💰', 'المبلغ', money(v.amount)], ['🏛️', 'الجهة', v.destination === 'general_fund' ? 'الصندوق الرئيسي' : 'حساب تسوية العملاء'], ['👤', 'المستلم', v.party]] };
        }, send: txSend('external_handover', function (v) { return { destination: v.destination, party: v.party, amount: v.amount }; }) })
        .then(function (r) { if (r) done('سُجّل التسليم.', r); });
    } },
    { id: 'failed', label: 'إيداع فاشل', ic: 'alert', sub: 'بلّغ عن إيداع لم يصل للحساب', run: function () {
      if (!data.banks.length) return UI.toast('لا توجد حسابات بنكية متاحة لك.', 'error');
      formDialog('بلاغ إيداع فاشل', 'يصل البلاغ إلى الإدارة لمتابعته مع البنك. لا يتغير رصيدك حتى يُسترد المبلغ.', [
        { name: 'bank_account_id', label: 'الحساب البنكي', type: 'pick', kind: 'bank', items: pickItems('bank', data.banks), placeholder: 'ابحث باسم البنك أو آخر أرقام الحساب…', required: true },
        { name: 'amount', label: 'المبلغ', type: 'number', required: true },
        { name: 'date', label: 'تاريخ الإيداع', type: 'date', value: data.date, required: true },
        { name: 'time', label: 'الوقت', type: 'time' },
        { name: 'branch_name', label: 'اسم الفرع/الجهاز', max: 80 },
        { name: 'region', label: 'المنطقة', max: 80 },
      ], { noRetry: true, receipt: function (v) {
          var b = byId(data.banks, v.bank_account_id);
          return { kind: 'بلاغ إيداع فاشل', title: 'أُرسل البلاغ للإدارة', pending: true, amount: v.amount, status: 'قيد المتابعة مع البنك',
            rows: [['💰', 'المبلغ', money(v.amount)], b ? ['🏦', 'الحساب البنكي', b.name + (b.account_number ? ' — ' + b.account_number : '')] : null,
              ['📅', 'تاريخ الإيداع', v.date + (v.time ? ' ' + v.time : '')], ['🏧', 'الفرع/الجهاز', v.branch_name], ['📍', 'المنطقة', v.region]] };
        }, send: function (v) { return post('/agent/failed', v); } })
        .then(function (r) { if (r) done('أُرسل البلاغ.', null); });
    } },
  ];

  function respond(t, accept, btn) {
    var go = function (reason) {
      UI.setBusy(btn, true);
      return post('/agent/requests/' + encodeURIComponent(t.id) + '/respond', { accept: accept, reason: reason || null })
        .then(function (res) {
          if (!accept) { UI.toast('رُفض الطلب.', 'success'); page(); return; }
          shareNext = { kind: 'قبول طلب عهدة', amount: t.amount, voucher: V(res), at: new Date(), after: function (d) { return [BAL(d)]; },
            rows: [['💰', 'المبلغ المحوَّل', money(t.amount)], ['🤝', 'إلى', t.other], ['📝', 'السبب', t.reason]] };
          done('قبلت الطلب وحُوّل المبلغ.', res);
        })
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
        .then(function (res) {
          shareNext = { kind: 'إلغاء ' + o.label, amount: o.amount, voucher: V(res), at: new Date(), after: function (d) { return [BAL(d)]; },
            rows: [['💰', 'مبلغ العملية الملغاة', money(o.amount)], o.target ? ['📍', 'الجهة', o.target] : null, ['↩️', 'الإجراء', 'قيد عكسي يظهر في الكشف']] };
          done('أُلغيت العملية.', res);
        })
        .catch(function (e) { UI.setBusy(btn, false); UI.toast(e.message, 'error'); });
    });
  }
  function editOp(o) {
    var party = o.type === 'external_handover';
    formDialog('تعديل ' + o.label, 'تُلغى العملية الأصلية (' + money(o.amount) + ') بقيد عكسي وتُسجَّل عملية جديدة بنفس الأطراف والقيم الجديدة.', [
      { name: 'amount', label: 'المبلغ الجديد', type: 'number', value: String(o.amount), required: true },
      { name: 'details', label: party ? 'اسم الشخص/الجهة المستلمة' : 'ملاحظات', type: party ? 'text' : 'textarea', value: party ? o.target || '' : o.details || '', required: party },
    ], { receipt: function (v, r) {
        return { kind: 'تعديل ' + o.label, amount: v.amount, voucher: V(r), after: function (d) { return [BAL(d)]; },
          rows: [['💰', 'المبلغ الجديد', money(v.amount)], ['↩️', 'المبلغ السابق', money(o.amount)], o.target ? ['📍', 'الجهة', o.target] : null, party ? null : ['📝', 'ملاحظات', v.details]] };
      }, send: function (v, key) { return post('/agent/tx/' + encodeURIComponent(o.id) + '/edit', { amount: v.amount, details: v.details, key: key }); } })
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
        el('b', { class: 'num', text: money(o.amount) }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm ag-op-share', 'data-op-share': o.id, 'aria-label': 'مشاركة العملية', title: 'مشاركة', onclick: function () { shareOp(o); } }, icon('share', 15)),
        acts,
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
  function share(r) { shareDialog('مشاركة ملخص اليوم', summaryText(r)); }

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
      x.share ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-receipt-share': '1', 'aria-label': 'مشاركة الإيصال', onclick: function () { receiptDialog(x.share); } }, icon('share', 16))
        : el('a', { class: 'btn btn-ghost btn-sm', href: 'https://wa.me/?text=' + encodeURIComponent(text), target: '_blank', rel: 'noopener', 'aria-label': 'مشاركة عبر واتساب' }, icon('whatsapp', 16)),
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

  // ───────── الرصيد الافتتاحي الملزم ─────────
  // يُدخل المندوب رصيد عهدته كما في آخر رسالة في صندوقه على الواتساب، مرة واحدة، قبل أي عملية.
  // لا تُفعَّل أزرار العمليات قبل ذلك، والخادم يرفض أي عملية أيضاً.
  var noticeShown = false;
  function openingInput(n, id) {
    return el('input', { class: 'input num ag-opening-input', id: id, type: 'text', inputmode: 'decimal', autocomplete: 'off', dir: 'ltr', placeholder: '0.00', 'aria-label': n.field });
  }
  function parseAmount(v) {
    var t = String(v || '').replace(/[٠-٩]/g, function (d) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); }).replace(/٫/g, '.').replace(/[,،٬\s]/g, '');
    if (!t || !/^\d+(\.\d{1,2})?$/.test(t)) return null;
    return Number(t);
  }
  function submitOpening(n, inp, err, btn) {
    err.hidden = true;
    var amt = parseAmount(inp.value);
    if (amt == null) { err.textContent = 'أدخل المبلغ بالأرقام كما في رسالة صندوقك (مثل 2500 أو 0).'; err.hidden = false; inp.focus(); return Promise.resolve(false); }
    return UI.confirm('تأكيد الرصيد الافتتاحي', 'سيُسجَّل رصيدك الافتتاحي ' + money(amt) + ' في عهدتك. لا يمكنك تعديله بعد التسجيل إلا عن طريق الإدارة. هل المبلغ مطابق لآخر رسالة في صندوقك؟', 'نعم، سجّل').then(function (ok) {
      if (!ok) return false;
      if (btn) UI.setBusy(btn, true);
      return P.api('/agent/opening', { method: 'POST', body: { key: n.key, amount: amt } }).then(function () {
        UI.toast('تم تسجيل رصيدك الافتتاحي ' + money(amt) + '. يمكنك الآن تسجيل عملياتك.', 'success');
        page({ keep: true });
        return true;
      }).catch(function (e) {
        if (btn) UI.setBusy(btn, false);
        err.textContent = e.message; err.hidden = false;
        if (/من قبل/.test(e.message)) page({ keep: true });
        return false;
      });
    });
  }
  function openingForm(n, idp) {
    var inp = openingInput(n, idp + '-amount');
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var btn = el('button', { type: 'button', class: 'btn btn-primary', id: idp + '-save' }, [icon('check', 16), el('span', { text: n.confirm })]);
    btn.addEventListener('click', function () { submitOpening(n, inp, err, btn); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } });
    return { inp: inp, btn: btn, node: el('div', { class: 'ag-opening-form' }, [
      el('label', { class: 'label', for: inp.id, text: n.field }),
      el('div', { class: 'ag-opening-row' }, [inp, el('span', { class: 'subtle', text: 'ر.س' })]),
      err, btn,
    ]) };
  }
  function noticeDialog(n) {
    UI.modal({ title: n.title, body: el('div', { class: 'ag-notice-body' }, [
      el('span', { class: 'icon-badge ag-notice-ic' }, icon('wallet', 22)),
      el('p', { class: 'ag-notice-text', text: n.text }),
    ]), actions: [{ label: 'أدخل الرصيد', class: 'btn-primary', value: 'go' }] }).then(function () {
      var inp = document.getElementById('ag-open-amount');
      if (inp) { inp.scrollIntoView({ block: 'center' }); inp.focus(); }
    });
  }
  function noticeCard(n) {
    var f = openingForm(n, 'ag-open');
    return el('div', { class: 'card card-pad ag-notice', role: 'alert' }, [
      el('div', { class: 'ag-notice-head' }, [el('span', { class: 'icon-badge ag-notice-ic' }, icon('wallet', 20)), el('strong', { text: n.title })]),
      el('p', { class: 'ag-notice-text', text: n.text }),
      f.node,
      el('p', { class: 'subtle', text: 'تسجيل العمليات متوقف حتى تسجّل رصيدك الافتتاحي.' }),
    ]);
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
    if (r.notice) wrap.appendChild(noticeCard(r.notice));
    else if (!canWrite) wrap.appendChild(el('div', { class: 'card card-pad ag-warn', text: 'تسجيل العمليات من البوابة غير مفعّل بعد. يمكنك الاطلاع على عهدتك وكشفك فقط.' }));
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
    return P.api('/agent').then(function (r) {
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
      data = r; loadedAt = Date.now(); if (r.favorites) favs = r.favorites;
      view = { r: r, canWrite: r.mode !== 'off' && !r.notice };
      draw(!!params && params.keep);
      if (r.notice && !noticeShown) { noticeShown = true; noticeDialog(r.notice); }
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
