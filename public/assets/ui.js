/* أدوات واجهة مشتركة: إنشاء عناصر آمن (دون innerHTML لبيانات المستخدم)، طلبات API، رسائل، نوافذ. */
(function (root) {
  'use strict';

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style') node.style.cssText = v; // CSSOM (يتوافق مع CSP دون unsafe-inline)
        else if (k === 'html') node.innerHTML = v; // للمحتوى الثابت فقط (أيقونات)
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
        else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, v);
      });
    }
    append(node, children);
    return node;
  }
  function append(node, children) {
    if (children == null) return node;
    (Array.isArray(children) ? children : [children]).forEach(function (c) {
      if (c == null || c === false) return;
      node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
    return node;
  }
  function icon(name, size, cls) {
    var wrap = document.createElement('span');
    wrap.innerHTML = root.Icons.svg(name, size, cls);
    return wrap.firstChild;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

  // ───── toasts ─────
  var toastBox;
  function toast(message, type) {
    if (!toastBox) { toastBox = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(toastBox); }
    var t = el('div', { class: 'toast ' + (type || '') }, [icon(type === 'error' ? 'alert' : type === 'success' ? 'check' : 'info', 18), el('span', { text: message })]);
    toastBox.appendChild(t);
    setTimeout(function () { t.classList.add('leaving'); setTimeout(function () { t.remove(); }, 260); }, type === 'error' ? 5200 : 3200);
  }

  // ───── modal ─────
  function modal(opts) {
    return new Promise(function (resolve) {
      var prevFocus = document.activeElement;
      var backdrop = el('div', { class: 'modal-backdrop' });
      var dialog = el('div', { class: 'modal' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title || '' });
      var close = function (value) {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        if (prevFocus && prevFocus.focus) prevFocus.focus();
        resolve(value);
      };
      var onKey = function (e) { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onKey);
      backdrop.addEventListener('mousedown', function (e) { if (e.target === backdrop) close(null); });
      var head = el('div', { class: 'modal-head' }, [el('h3', { text: opts.title || '' }),
        el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: function () { close(null); } }, icon('x', 18))]);
      var body = el('div', { class: 'modal-body' });
      if (typeof opts.body === 'string') body.appendChild(el('p', { class: 'muted', text: opts.body }));
      else if (opts.body) body.appendChild(opts.body);
      dialog.appendChild(head);
      dialog.appendChild(body);
      if (opts.actions && opts.actions.length) {
        var foot = el('div', { class: 'modal-foot' });
        opts.actions.forEach(function (a) {
          var b = el('button', { class: 'btn ' + (a.class || 'btn-secondary'), type: 'button', text: a.label });
          b.addEventListener('click', function () {
            if (a.onClick) {
              var r = a.onClick(b, close);
              if (r && r.then) {
                b.disabled = true;
                r.then(function (v) { if (v !== false) close(v === undefined ? a.value : v); else b.disabled = false; })
                  .catch(function () { b.disabled = false; });
                return;
              }
              if (r === false) return;
            }
            close(a.value);
          });
          foot.appendChild(b);
        });
        dialog.appendChild(foot);
      }
      backdrop.appendChild(dialog);
      document.body.appendChild(backdrop);
      var focusable = dialog.querySelector('input, select, textarea, .modal-foot .btn');
      if (focusable) focusable.focus();
    });
  }
  function confirmDialog(title, text, okLabel, danger) {
    return modal({ title: title, body: text, actions: [
      { label: okLabel || 'تأكيد', class: danger ? 'btn-danger' : 'btn-primary', value: true },
      { label: 'إلغاء', class: 'btn-ghost', value: false },
    ] }).then(function (v) { return v === true; });
  }

  // ───── API ─────
  function api(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/json' };
    var init = { method: opts.method || 'GET', headers: headers, credentials: 'same-origin' };
    if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    if (opts.csrf) headers['X-CSRF-Token'] = opts.csrf;
    return fetch(path, init).then(function (res) {
      var ct = res.headers.get('content-type') || '';
      var parse = ct.indexOf('application/json') !== -1 ? res.json() : Promise.resolve(null);
      return parse.then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error) || 'تعذّر إكمال الطلب (' + res.status + ')');
          err.status = res.status; err.data = data;
          throw err;
        }
        return data;
      });
    }, function () {
      var err = new Error('تعذّر الاتصال بالخادم. تحقق من اتصالك بالشبكة وحاول مرة أخرى.');
      err.status = 0; err.network = true;
      throw err;
    });
  }

  // ───── formatting ─────
  var nf = new Intl.NumberFormat('ar', { numberingSystem: 'latn', maximumFractionDigits: 2 });
  function fmtNum(x, digits) {
    if (x == null || Number.isNaN(x)) return '—';
    return digits != null ? new Intl.NumberFormat('ar', { numberingSystem: 'latn', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(x) : nf.format(x);
  }
  function fmtDate(iso, withTime) {
    if (!iso) return '—';
    var d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso);
    if (isNaN(d)) return iso;
    var o = { year: 'numeric', month: 'short', day: 'numeric', numberingSystem: 'latn' };
    if (withTime && iso.length > 10) { o.hour = '2-digit'; o.minute = '2-digit'; }
    return new Intl.DateTimeFormat('ar', o).format(d);
  }
  function debounce(fn, ms) { var t; return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); }; }

  function setBusy(btn, busy, label) {
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.busy) btn.dataset.html = btn.innerHTML; // محتوى ثابت من التطبيق (نص + أيقونة)
      btn.dataset.busy = '1';
      btn.disabled = true;
      clear(btn);
      btn.appendChild(el('span', { class: 'spinner' }));
      if (label) btn.appendChild(document.createTextNode(label));
    } else {
      btn.disabled = false;
      if (btn.dataset.busy) { btn.innerHTML = btn.dataset.html; delete btn.dataset.busy; }
    }
  }

  root.UI = { el: el, append: append, icon: icon, clear: clear, toast: toast, modal: modal, confirm: confirmDialog, api: api, fmtNum: fmtNum, fmtDate: fmtDate, debounce: debounce, setBusy: setBusy };
})(window);
