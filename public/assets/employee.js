/* بوابة الموظف: الدخول، تغيير كلمة المرور، الرئيسية، الإشعارات (داخل التطبيق + الجوال)، الطلبات، المستندات، البيانات. العقد لا يُعرض هنا. */
(function () {
  'use strict';
  var el = UI.el, icon = UI.icon, clear = UI.clear;
  var main = document.getElementById('main');
  var tabsBar = document.getElementById('empTabs');
  var topActions = document.getElementById('topbarActions');
  var state = { csrf: null, me: null };

  if (window.APP_CONFIG && APP_CONFIG.demo) {
    document.body.insertBefore(el('div', { class: 'demo-banner', text: 'نسخة تجريبية — البيانات المعروضة وهمية' }), document.body.firstChild);
  }

  function api(path, opts) {
    opts = opts || {};
    if (opts.method && opts.method !== 'GET') opts.csrf = state.csrf;
    return UI.api('/api/portal' + path, opts).catch(function (e) {
      if (e.status === 401 && path !== '/login') { state.me = null; renderLogin(); }
      else if (e.status === 403 && e.data && /المؤقتة/.test(e.data.error || '')) { renderChangePassword(true); }
      throw e;
    });
  }
  function fmtDate(iso) { return iso ? UI.fmtDate(iso) : '—'; }
  function fmtWhen(iso) {
    if (!iso) return '';
    var d = new Date(iso); var diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return 'الآن';
    if (diff < 3600) return 'قبل ' + Math.floor(diff / 60) + ' دقيقة';
    if (diff < 86400) return 'قبل ' + Math.floor(diff / 3600) + ' ساعة';
    if (diff < 7 * 86400) return 'قبل ' + Math.floor(diff / 86400) + ' يوم';
    return UI.fmtDate(iso);
  }
  function render(node) { clear(main); main.appendChild(node); main.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  function loading() { render(el('div', { class: 'loading-screen' }, el('div', { class: 'spinner' }))); }
  function errorView(e, retry) {
    return el('div', { class: 'card card-pad emp-state' }, [
      el('span', { class: 'icon-badge' }, icon('alert', 20)),
      el('p', { text: e.message || 'حدث خطأ.' }),
      retry ? el('button', { type: 'button', class: 'btn btn-secondary', onclick: retry, text: 'إعادة المحاولة' }) : null,
    ]);
  }
  function section(title, ic, body, extra) {
    return el('section', { class: 'card emp-card' }, [
      el('div', { class: 'emp-card-head' }, [el('h2', null, [icon(ic, 18), el('span', { text: title })]), extra || null]),
      body,
    ]);
  }
  function emptyNote(text) { return el('p', { class: 'subtle emp-empty', text: text }); }

  // ───────── topbar + tabs ─────────
  var TABS = [
    { id: '', label: 'الرئيسية', icon: 'home' },
    { id: 'notifications', label: 'الإشعارات', icon: 'bell' },
    { id: 'requests', label: 'طلباتي', icon: 'list' },
    { id: 'documents', label: 'مستنداتي', icon: 'file' },
    { id: 'profile', label: 'بياناتي', icon: 'user' },
  ];
  function current() { return (location.hash.replace(/^#\/?/, '') || '').split('?')[0]; }
  function section0() { return current().split('/')[0]; }
  function renderChrome() {
    clear(topActions); clear(tabsBar);
    if (!state.me || state.me.must_change) { tabsBar.hidden = true; document.body.classList.remove('has-tabs'); return; }
    topActions.appendChild(el('span', { class: 'emp-who' }, [el('strong', { text: state.me.employee.full_name }), el('span', { class: 'num', text: state.me.employee.employee_number })]));
    topActions.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-icon', title: 'تسجيل الخروج', 'aria-label': 'تسجيل الخروج', onclick: logout }, icon('logout', 18)));
    var cur = section0();
    TABS.forEach(function (t) {
      var a = el('a', { href: '#/' + t.id, class: 'emp-tab' + (cur === t.id ? ' active' : ''), 'aria-current': cur === t.id ? 'page' : null }, [icon(t.icon, 20), el('span', { text: t.label })]);
      if (t.id === 'notifications' && state.me.unread) a.appendChild(el('span', { class: 'emp-dot num', text: state.me.unread > 99 ? '99+' : String(state.me.unread) }));
      tabsBar.appendChild(a);
    });
    tabsBar.hidden = false; document.body.classList.add('has-tabs');
  }
  function setUnread(n) { if (state.me) { state.me.unread = n; renderChrome(); } }

  function logout() {
    UI.api('/api/portal/logout', { method: 'POST', body: {} }).catch(function () {}).then(function () {
      state.me = null; state.csrf = null; location.hash = '#/'; renderLogin();
    });
  }

  // ───────── auth ─────────
  function renderLogin() {
    state.me = null; renderChrome();
    var num = el('input', { class: 'input code-input', id: 'empNum', name: 'employee_number', autocomplete: 'username', required: true, placeholder: 'EMP1001', dir: 'ltr' });
    var pw = el('input', { class: 'input', id: 'empPw', name: 'password', type: 'password', autocomplete: 'current-password', required: true, dir: 'ltr' });
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var btn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', text: 'دخول' });
    var form = el('form', { novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      if (!num.value.trim() || !pw.value) { showErr('أدخل الرقم الوظيفي وكلمة المرور.'); return; }
      UI.setBusy(btn, true);
      api('/login', { method: 'POST', body: { employee_number: num.value.trim(), password: pw.value } })
        .then(function () { return boot(); })
        .catch(function (e2) { showErr(e2.message); })
        .then(function () { UI.setBusy(btn, false); });
    } }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'empNum', text: 'الرقم الوظيفي' }), num]),
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'empPw', text: 'كلمة المرور' }), pw]),
      err, btn,
    ]);
    function showErr(m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; }
    var demo = window.APP_CONFIG && APP_CONFIG.demo
      ? el('div', { class: 'alert alert-info emp-demo' }, [icon('info', 16), el('span', { text: 'تجريبي: EMP1001 / Demo-Pass-2026 — أو EMP1002 / TEMP2026 (كلمة مؤقتة).' })]) : null;
    render(el('div', { class: 'auth-wrap' }, [
      el('section', { class: 'auth-card card' }, [
        el('span', { class: 'icon-badge navy emp-badge-lg' }, icon('user', 22)),
        el('h2', { text: 'تسجيل الدخول إلى بوابة الموظف' }),
        el('p', { class: 'muted', text: 'عقدك ومستنداتك وإشعارات الإدارة في مكان واحد. بيانات الدخول تستلمها من الموارد البشرية.' }),
        demo, form,
      ]),
      el('p', { class: 'subtle emp-center', text: 'نسيت كلمة المرور؟ تواصل مع الموارد البشرية لإصدار كلمة مؤقتة جديدة.' }),
    ]));
    num.focus();
  }

  function renderChangePassword(forced) {
    renderChrome();
    var cur = el('input', { class: 'input', id: 'curPw', type: 'password', autocomplete: 'current-password', dir: 'ltr' });
    var np = el('input', { class: 'input', id: 'newPw', type: 'password', autocomplete: 'new-password', dir: 'ltr' });
    var np2 = el('input', { class: 'input', id: 'newPw2', type: 'password', autocomplete: 'new-password', dir: 'ltr' });
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var btn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', text: 'حفظ كلمة المرور' });
    function showErr(m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; }
    var form = el('form', { novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      if (!cur.value || !np.value) return showErr('أكمل الحقول.');
      if (np.value !== np2.value) return showErr('تأكيد كلمة المرور غير مطابق.');
      if (np.value.length < 8 || !/\d/.test(np.value) || !/[A-Za-z؀-ۿ]/.test(np.value)) return showErr('8 أحرف على الأقل وتحتوي على أحرف وأرقام.');
      UI.setBusy(btn, true);
      api('/password', { method: 'POST', body: { current_password: cur.value, new_password: np.value } })
        .then(function (r) { state.csrf = r.csrf; UI.toast('تم تغيير كلمة المرور.', 'success'); return boot(); })
        .catch(function (e2) { showErr(e2.message); })
        .then(function () { UI.setBusy(btn, false); });
    } }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'curPw', text: forced ? 'كلمة المرور المؤقتة' : 'كلمة المرور الحالية' }), cur]),
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'newPw', text: 'كلمة المرور الجديدة' }), np, el('span', { class: 'hint', text: '8 أحرف على الأقل، وتحتوي على أحرف وأرقام.' })]),
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'newPw2', text: 'تأكيد كلمة المرور الجديدة' }), np2]),
      err, btn,
      forced ? el('button', { type: 'button', class: 'btn btn-ghost', onclick: logout, text: 'تسجيل الخروج' })
        : el('a', { href: '#/profile', class: 'btn btn-ghost', text: 'إلغاء' }),
    ]);
    render(el('div', { class: 'auth-wrap' }, [
      el('section', { class: 'auth-card card' }, [
        el('span', { class: 'icon-badge navy emp-badge-lg' }, icon('key', 22)),
        el('h2', { text: forced ? 'اختر كلمة مرور خاصة بك' : 'تغيير كلمة المرور' }),
        el('p', { class: 'muted', text: forced ? 'هذه أول مرة تدخل فيها بكلمة مؤقتة. اختر كلمة مرور جديدة لا يعرفها غيرك.' : 'بعد التغيير ستُسجَّل خارج الأجهزة الأخرى.' }),
        form,
      ]),
    ]));
    cur.focus();
  }

  // ───────── home ─────────
  var LINK_RE = /^#\/[a-z]+(\/\d+)?$/;
  var ST_CLASS = { pending: 'badge-info', in_review: 'badge-warning', approved: 'badge-success', completed: 'badge-success', rejected: 'badge-danger', cancelled: '' };
  var TYPE_ICON = { leave: 'calendar', permission: 'clock', advance: 'wallet', letter: 'file', shift_swap: 'refresh', data_update: 'edit', complaint: 'alert', grievance: 'shield', suggestion: 'idea', other: 'message' };
  function statusBadge(r) { return el('span', { class: 'badge badge-dot ' + (ST_CLASS[r.status] || ''), text: r.status_label }); }
  function requestRow(r) {
    return el('a', { class: 'emp-req', href: '#/requests/' + r.id }, [
      el('span', { class: 'icon-badge' }, icon(TYPE_ICON[r.type] || 'list', 18)),
      el('span', { class: 'emp-req-body' }, [
        el('span', { class: 'emp-req-top' }, [el('strong', { text: r.type_label }), statusBadge(r)]),
        r.summary ? el('span', { class: 'emp-req-sum', text: r.summary }) : null,
        el('span', { class: 'subtle' }, [el('span', { class: 'num', text: r.reference }), ' · ', fmtWhen(r.created_at)]),
      ]),
    ]);
  }
  function notifItem(n, onOpen) {
    var unread = !n.read_at;
    return el('button', { type: 'button', class: 'emp-notif' + (unread ? ' unread' : ''), onclick: function () { onOpen(n); } }, [
      el('span', { class: 'icon-badge' + (unread ? ' turq' : '') }, icon(n.kind === 'request' ? 'list' : n.kind === 'document' ? 'file' : 'bell', 18)),
      el('span', { class: 'emp-notif-body' }, [
        el('strong', { text: n.title }),
        n.body ? el('span', { class: 'emp-notif-text', text: n.body }) : null,
        el('span', { class: 'subtle', text: fmtWhen(n.created_at) }),
      ]),
      unread ? el('span', { class: 'emp-unread-dot', 'aria-label': 'غير مقروء' }) : null,
    ]);
  }
  function openNotif(n) {
    var go = function () { if (n.link && LINK_RE.test(n.link)) location.hash = n.link; else location.hash = '#/notifications'; };
    if (!n.read_at) {
      api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }).then(function () {
        n.read_at = new Date().toISOString(); setUnread(Math.max(0, (state.me.unread || 1) - 1)); go(); route();
      }).catch(function () { go(); });
    } else go();
  }

  function pageHome() {
    loading();
    api('/home').then(function (h) {
      var e = state.me.employee;
      var hour = new Date().getHours();
      var wrap = el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [
          el('h1', { text: (hour < 12 ? 'صباح الخير' : 'مساء الخير') + '، ' + e.full_name.split(' ')[0] }),
          el('p', { class: 'muted', text: [e.job_title, e.department_name].filter(Boolean).join(' · ') + (h.hire_date ? ' · منذ ' + fmtDate(h.hire_date) : '') }),
        ]),
      ]);
      h.reminders.forEach(function (r) { wrap.appendChild(el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: r })])); });
      wrap.appendChild(pushCard());
      var rq = el('div', { class: 'emp-reqs' });
      if (!h.requests.length) rq.appendChild(emptyNote('لم تقدّم أي طلب بعد. يمكنك طلب إجازة أو استئذان أو سلفة أو خطاب، أو تقديم شكوى أو تظلّم.'));
      h.requests.forEach(function (r) { rq.appendChild(requestRow(r)); });
      wrap.appendChild(section('طلباتي', 'list', el('div', null, [
        rq,
        el('div', { class: 'emp-actions' }, [
          el('a', { class: 'btn btn-primary', href: '#/requests/new' }, [icon('plus', 16), el('span', { text: 'طلب جديد' })]),
          h.requests.length ? el('a', { class: 'btn btn-ghost', href: '#/requests', text: 'كل الطلبات' + (h.open_requests ? ' (' + h.open_requests + ' مفتوح)' : '') }) : null,
        ]),
      ])));
      var list = el('div', { class: 'emp-notifs' });
      if (!h.notifications.length) list.appendChild(emptyNote('لا توجد إشعارات بعد.'));
      h.notifications.forEach(function (n) { list.appendChild(notifItem(n, openNotif)); });
      wrap.appendChild(section('آخر الإشعارات', 'bell', list, el('a', { href: '#/notifications', class: 'btn btn-ghost btn-sm', text: 'عرض الكل' })));
      wrap.appendChild(el('div', { class: 'emp-quick' }, [
        el('a', { href: '#/documents', class: 'card emp-quick-item' }, [icon('file', 20), el('strong', { text: 'مستنداتي' }), el('span', { class: 'subtle num', text: h.documents + ' مستند' })]),
        el('a', { href: '#/profile', class: 'card emp-quick-item' }, [icon('user', 20), el('strong', { text: 'بياناتي' }), el('span', { class: 'subtle', text: 'البيانات المسجّلة لدى الشركة' })]),
      ]));
      wrap.appendChild(el('div', { class: 'card card-pad emp-soon' }, [
        icon('sparkles', 18),
        el('span', { text: 'قريباً في البوابة: جدول الدوام وتسجيل الحضور.' }),
      ]));
      render(wrap);
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageHome)); });
  }

  // ───────── push notifications ─────────
  var pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  var swReg = null;
  function getReg() {
    if (swReg) return Promise.resolve(swReg);
    return navigator.serviceWorker.register('/employee-sw.js', { scope: '/employee' }).then(function (r) { swReg = r; return r; });
  }
  function b64ToBytes(s) {
    var pad = '='.repeat((4 - s.length % 4) % 4);
    var raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function isStandalone() { return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
  function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }

  function enablePush(btn) {
    UI.setBusy(btn, true);
    Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('لم يُسمح بالإشعارات. يمكنك تفعيلها من إعدادات المتصفح.');
      return Promise.all([getReg(), api('/push/key')]);
    }).then(function (x) {
      var reg = x[0]; var key = x[1].key;
      return navigator.serviceWorker.ready.then(function () {
        return reg.pushManager.getSubscription().then(function (s) {
          return s || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
        });
      });
    }).then(function (sub) {
      return api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    }).then(function () {
      UI.toast('تم تفعيل إشعارات الجوال على هذا الجهاز.', 'success'); route();
    }).catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(btn, false); });
  }
  function disablePush(btn) {
    UI.setBusy(btn, true);
    getReg().then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
      if (!s) return null;
      var ep = s.endpoint;
      return s.unsubscribe().then(function () { return api('/push/unsubscribe', { method: 'POST', body: { endpoint: ep } }); });
    }).then(function () { UI.toast('أُوقفت إشعارات الجوال على هذا الجهاز.', 'success'); route(); })
      .catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(btn, false); });
  }
  // بطاقة تفعيل الإشعارات: تظهر فقط إن لم تكن مفعّلة على هذا الجهاز
  function pushCard() {
    var box = el('div', { class: 'emp-push-slot' });
    if (!pushSupported) {
      if (isIOS() && !isStandalone()) box.appendChild(installHint());
      return box;
    }
    getReg().then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
      if (s && Notification.permission === 'granted') return;
      if (Notification.permission === 'denied') {
        box.appendChild(el('div', { class: 'alert alert-info' }, [icon('bell', 18), el('span', { text: 'الإشعارات محظورة في هذا المتصفح. فعّلها من إعدادات الموقع لتصلك تنبيهات الإدارة.' })]));
        return;
      }
      var btn = el('button', { type: 'button', class: 'btn btn-accent', onclick: function () { enablePush(btn); } }, [icon('bell', 16), el('span', { text: 'تفعيل الإشعارات' })]);
      box.appendChild(el('div', { class: 'card card-pad emp-push' }, [
        el('span', { class: 'icon-badge turq' }, icon('bell', 20)),
        el('div', null, [el('strong', { text: 'فعّل إشعارات الجوال' }), el('p', { class: 'muted', text: 'لتصلك التعاميم وردود طلباتك فوراً حتى والبوابة مغلقة.' })]),
        btn,
      ]));
    }).catch(function () {});
    return box;
  }
  function installHint() {
    return el('div', { class: 'card card-pad emp-push' }, [
      el('span', { class: 'icon-badge' }, icon('phone', 20)),
      el('div', null, [el('strong', { text: 'ثبّت البوابة على شاشة الجوال' }), el('p', { class: 'muted', text: 'في آيفون: اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية»، وافتح البوابة من الأيقونة لتتمكن من تفعيل الإشعارات.' })]),
    ]);
  }

  // ───────── notifications ─────────
  function pageNotifications() {
    loading();
    var items = [];
    var list = el('div', { class: 'emp-notifs' });
    var moreBtn = el('button', { type: 'button', class: 'btn btn-secondary', hidden: true, text: 'عرض الأقدم', onclick: function () { load(items.length ? items[items.length - 1].id : null); } });
    function load(before) {
      UI.setBusy(moreBtn, true);
      return api('/notifications' + (before ? '?before=' + before : '')).then(function (r) {
        if (!items.length && !r.items.length) list.appendChild(emptyNote('لا توجد إشعارات بعد. ستظهر هنا رسائل الإدارة والتعاميم.'));
        r.items.forEach(function (n) { items.push(n); list.appendChild(notifItem(n, showNotif)); });
        moreBtn.hidden = !r.more; UI.setBusy(moreBtn, false);
      });
    }
    function showNotif(n) {
      var m = UI.modal({ title: n.title, body: el('div', { class: 'emp-notif-full' }, [
        n.body ? el('p', { text: n.body }) : null,
        el('p', { class: 'subtle', text: fmtWhen(n.created_at) }),
      ]), actions: [
        n.link && LINK_RE.test(n.link) ? { label: 'فتح', class: 'btn-primary', onClick: function () { location.hash = n.link; } } : null,
        { label: 'إغلاق', class: 'btn-ghost' },
      ].filter(Boolean) });
      if (!n.read_at) {
        api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }).then(function () {
          n.read_at = new Date().toISOString(); setUnread(Math.max(0, (state.me.unread || 1) - 1));
          var idx = items.indexOf(n); var node = list.children[idx];
          if (node) list.replaceChild(notifItem(n, showNotif), node);
        }).catch(function () {});
      }
      return m;
    }
    var markAll = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'تعليم الكل كمقروء', onclick: function () {
      api('/notifications/read', { method: 'POST', body: {} }).then(function () { setUnread(0); pageNotifications(); });
    } });
    load(null).then(function () {
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('h1', { text: 'الإشعارات' }), el('p', { class: 'muted', text: 'رسائل الموارد البشرية والتعاميم وتحديثات ملفك.' })]),
        pushCard(),
        section('كل الإشعارات', 'bell', el('div', null, [list, el('div', { class: 'emp-center' }, moreBtn)]), state.me.unread ? markAll : null),
        pushSupported ? pushSettings() : null,
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageNotifications)); });
  }
  function pushSettings() {
    var box = el('div');
    getReg().then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
      if (!s) return;
      var btn = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'إيقاف إشعارات الجوال على هذا الجهاز', onclick: function () { disablePush(btn); } });
      box.appendChild(el('p', { class: 'subtle emp-center' }, [icon('check', 14), ' إشعارات الجوال مفعّلة على هذا الجهاز. ', btn]));
    }).catch(function () {});
    return box;
  }

  // ───────── requests ─────────
  var reqMeta = null;
  function loadMeta() {
    return api('/requests/meta').then(function (m) { reqMeta = m; return m; });
  }
  function typeDef(key) { return (reqMeta.types.filter(function (t) { return t.key === key; })[0]) || null; }
  function pageRequests(args) {
    args = args || [];
    if (args[0] === 'new') return args[1] ? pageNewRequest(args[1]) : pageRequestTypes();
    if (/^\d+$/.test(args[0] || '')) return pageRequestDetail(Number(args[0]));
    loading();
    Promise.all([api('/requests'), loadMeta()]).then(function (x) {
      var items = x[0].items;
      var filter = 'open';
      var listBox = el('div', { class: 'emp-reqs' });
      var OPEN = { pending: 1, in_review: 1 };
      function draw() {
        clear(listBox);
        var shown = items.filter(function (r) { return filter === 'all' || (filter === 'open' ? OPEN[r.status] : !OPEN[r.status]); });
        if (!shown.length) listBox.appendChild(emptyNote(filter === 'open' ? 'لا توجد طلبات مفتوحة.' : 'لا توجد طلبات.'));
        shown.forEach(function (r) { listBox.appendChild(requestRow(r)); });
        Array.prototype.forEach.call(seg.children, function (b) { b.classList.toggle('active', b.dataset.f === filter); b.setAttribute('aria-pressed', b.dataset.f === filter); });
      }
      var seg = el('div', { class: 'emp-seg', role: 'group', 'aria-label': 'تصفية الطلبات' }, [['open', 'المفتوحة'], ['closed', 'المغلقة'], ['all', 'الكل']].map(function (f) {
        return el('button', { type: 'button', dataset: { f: f[0] }, text: f[1], onclick: function () { filter = f[0]; draw(); } });
      }));
      if (!items.some(function (r) { return OPEN[r.status]; }) && items.length) filter = 'all';
      draw();
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello emp-hello-row' }, [
          el('div', null, [el('h1', { text: 'طلباتي' }), el('p', { class: 'muted', text: 'قدّم طلبك وتابع حالته وردود الموارد البشرية.' })]),
          el('a', { class: 'btn btn-primary', href: '#/requests/new' }, [icon('plus', 16), el('span', { text: 'طلب جديد' })]),
        ]),
        leaveCard(reqMeta.leave_balance),
        section('الطلبات', 'list', el('div', null, [seg, listBox])),
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, function () { pageRequests(args); })); });
  }
  function leaveCard(b) {
    if (!b || b.entitled == null) return null;
    return el('div', { class: 'card emp-balance' }, [
      el('div', null, [el('span', { class: 'subtle', text: 'رصيد الإجازة السنوية ' + b.year }), el('strong', { class: 'num', text: String(b.remaining) }), el('span', { class: 'subtle', text: 'يوم متبقٍ' })]),
      el('div', null, [el('span', { class: 'subtle', text: 'المستحق' }), el('b', { class: 'num', text: String(b.entitled) })]),
      el('div', null, [el('span', { class: 'subtle', text: 'المعتمد' }), el('b', { class: 'num', text: String(b.used) })]),
      el('div', null, [el('span', { class: 'subtle', text: 'قيد الطلب' }), el('b', { class: 'num', text: String(b.pending) })]),
    ]);
  }

  function pageRequestTypes() {
    var go = function () {
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('a', { href: '#/requests', class: 'emp-back' }, [icon('chevronLeft', 14), 'طلباتي']), el('h1', { text: 'طلب جديد' }), el('p', { class: 'muted', text: 'اختر نوع الطلب.' })]),
        el('div', { class: 'emp-types' }, reqMeta.types.map(function (t) {
          return el('a', { class: 'card emp-type', href: '#/requests/new/' + t.key }, [
            el('span', { class: 'icon-badge' + (t.confidential ? ' navy' : '') }, icon(t.icon, 20)),
            el('strong', { text: t.label }),
            el('span', { class: 'subtle', text: t.hint }),
          ]);
        })),
        el('p', { class: 'subtle emp-center', text: 'كل طلب يُسجَّل باسمك ورقمك الوظيفي، وتطّلع عليه الموارد البشرية.' }),
      ]));
    };
    if (reqMeta) go(); else { loading(); loadMeta().then(go).catch(function (e) { render(errorView(e, pageRequestTypes)); }); }
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve({ name: file.name, data: r.result }); };
      r.onerror = function () { reject(new Error('تعذّرت قراءة الملف.')); };
      r.readAsDataURL(file);
    });
  }
  function daysText(n) { return n + ' ' + (n >= 3 && n <= 10 ? 'أيام' : 'يوماً'); }
  function dayDiff(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }

  function pageNewRequest(key) {
    if (!reqMeta) { loading(); return loadMeta().then(function () { pageNewRequest(key); }).catch(function (e) { render(errorView(e)); }); }
    var t = typeDef(key);
    if (!t) { location.hash = '#/requests/new'; return; }
    var inputs = {};
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    function showErr(m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; err.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    var fields = t.fields.map(function (f) {
      var id = 'rq_' + f.key; var input;
      if (f.type === 'select') {
        input = el('select', { class: 'select', id: id }, [el('option', { value: '', text: 'اختر…' })].concat(Object.keys(f.options).map(function (k) { return el('option', { value: k, text: f.options[k] }); })));
      } else {
        input = el('input', { class: 'input', id: id, type: f.type === 'number' ? 'text' : f.type, inputmode: f.type === 'number' ? 'numeric' : null, maxlength: f.max || null, dir: f.type === 'number' || f.type === 'time' ? 'ltr' : null });
      }
      inputs[f.key] = input;
      return el('div', { class: 'field' }, [el('label', { class: 'label', for: id }, [f.label, f.required ? el('span', { class: 'req', text: ' *' }) : el('span', { class: 'subtle', text: ' (اختياري)' })]), input]);
    });
    var details = el('textarea', { class: 'textarea', id: 'rq_details', rows: 4, maxlength: 4000 });
    var fileInput = el('input', { type: 'file', id: 'rq_file', accept: 'image/jpeg,image/png,image/webp,application/pdf', class: 'sr-only' });
    var fileName = el('span', { class: 'subtle emp-file-name', text: 'لم يُختر ملف' });
    var fileClear = el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إزالة المرفق', hidden: true, onclick: function () { fileInput.value = ''; fileInput.dispatchEvent(new Event('change')); } }, icon('x', 14));
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      fileName.textContent = f ? f.name : 'لم يُختر ملف';
      fileClear.hidden = !f;
    });
    var filePick = el('div', { class: 'emp-file' }, [el('label', { class: 'btn btn-secondary btn-sm', for: 'rq_file' }, [icon('upload', 15), el('span', { text: 'اختيار ملف' })]), fileName, fileClear, fileInput]);
    var fileNote = el('span', { class: 'hint', text: (t.attachment ? t.attachment + ' — ' : '') + 'صورة أو PDF حتى 2 ميجابايت.' });
    var leaveInfo = el('div', { class: 'alert alert-info', hidden: true });
    function updateLeave() {
      if (key !== 'leave') return;
      var a = inputs.start_date.value, b = inputs.end_date.value;
      if (!a || !b) { leaveInfo.hidden = true; return; }
      var n = dayDiff(a, b) + 1;
      clear(leaveInfo);
      leaveInfo.appendChild(icon('calendar', 16));
      var txt = n < 1 ? 'تاريخ النهاية قبل البداية.' : 'المدة: ' + daysText(n) + ' (أيام تقويمية، وقد تعدّلها الموارد البشرية عند الاعتماد).';
      var bal = reqMeta.leave_balance;
      if (n >= 1 && inputs.leave_type.value === 'annual' && bal && bal.remaining != null) txt += ' رصيدك السنوي المتبقي: ' + daysText(bal.remaining) + '.';
      leaveInfo.appendChild(el('span', { text: txt }));
      leaveInfo.hidden = false;
    }
    if (key === 'leave') ['start_date', 'end_date', 'leave_type'].forEach(function (k) { inputs[k].addEventListener('change', updateLeave); });
    var btn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', text: 'إرسال الطلب' });
    var form = el('form', { class: 'emp-form', novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      var data = {};
      for (var i = 0; i < t.fields.length; i++) {
        var f = t.fields[i]; var v = inputs[f.key].value.trim();
        if (!v && f.required) { inputs[f.key].focus(); return showErr(f.label + ': هذا الحقل مطلوب.'); }
        if (v) data[f.key] = v;
      }
      if (t.details.required && details.value.trim().length < 3) { details.focus(); return showErr(t.details.label + ': هذا الحقل مطلوب.'); }
      var file = fileInput.files && fileInput.files[0];
      if (file && file.size > reqMeta.max_attachment) return showErr('حجم المرفق يتجاوز 2 ميجابايت.');
      UI.setBusy(btn, true);
      (file ? readFile(file) : Promise.resolve(null)).then(function (att) {
        return api('/requests', { method: 'POST', body: { type: key, data: data, details: details.value.trim(), attachment: att || undefined } });
      }).then(function (r) {
        UI.toast('تم إرسال طلبك برقم ' + r.reference, 'success');
        location.hash = '#/requests/' + r.id;
      }).catch(function (e2) { showErr(e2.message); UI.setBusy(btn, false); });
    } }, fields.concat([
      leaveInfo,
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'rq_details' }, [t.details.label, t.details.required ? el('span', { class: 'req', text: ' *' }) : el('span', { class: 'subtle', text: ' (اختياري)' })]), details]),
      el('div', { class: 'field' }, [el('span', { class: 'label' }, ['مرفق', el('span', { class: 'subtle', text: ' (اختياري)' })]), filePick, fileNote]),
      t.confidential ? el('div', { class: 'alert alert-info' }, [icon('lock', 16), el('span', { text: 'يطّلع على هذا الطلب مسؤولو الموارد البشرية فقط. الطلب ليس مجهولاً: يُسجَّل باسمك لتتمكن الإدارة من متابعته والرد عليك.' })]) : null,
      err, btn,
    ]));
    render(el('div', { class: 'emp-stack' }, [
      el('div', { class: 'emp-hello' }, [el('a', { href: '#/requests/new', class: 'emp-back' }, [icon('chevronLeft', 14), 'أنواع الطلبات']), el('h1', { text: t.label }), el('p', { class: 'muted', text: t.hint })]),
      key === 'leave' ? leaveCard(reqMeta.leave_balance) : null,
      el('section', { class: 'card emp-card' }, form),
    ]));
  }

  function fieldValue(f, v) {
    if (v == null || v === '') return null;
    if (f.type === 'select') return f.options[v] || v;
    if (f.type === 'date') return fmtDate(v);
    if (f.type === 'number') return UI.fmtNum(Number(v));
    return String(v);
  }
  function pageRequestDetail(id) {
    loading();
    Promise.all([api('/requests/' + id), reqMeta ? Promise.resolve(reqMeta) : loadMeta()]).then(function (x) {
      var r = x[0].request; var events = x[0].events; var t = typeDef(r.type) || { fields: [], details: { label: 'التفاصيل' } };
      var rows = t.fields.map(function (f) { var v = fieldValue(f, r.data[f.key]); return v ? [f.label, v, f.type === 'date' || f.type === 'number' || f.type === 'time'] : null; }).filter(Boolean);
      if (r.type === 'leave' && r.data.days) rows.push(['عدد الأيام', String(r.data.days) + (r.data.requested_days ? ' (طلبت ' + r.data.requested_days + ')' : ''), true]);
      rows.unshift(['رقم الطلب', r.reference, true], ['تاريخ التقديم', fmtDate(r.created_at), true]);
      var body = el('div', null, [
        el('dl', { class: 'emp-dl' }, rows.map(function (row) { return el('div', null, [el('dt', { text: row[0] }), el('dd', { class: row[2] ? 'num' : null, text: row[1] })]); })),
        r.details ? el('div', { class: 'emp-details' }, [el('span', { class: 'subtle', text: t.details.label }), el('p', { text: r.details })]) : null,
        r.attachment ? el('div', { class: 'emp-actions' }, [el('a', { class: 'btn btn-secondary btn-sm', href: '/api/portal/requests/' + r.id + '/attachment', target: '_blank', rel: 'noopener' }, [icon('file', 15), el('span', { text: 'المرفق' })])]) : null,
      ]);
      var decision = r.decision_note && (r.status === 'approved' || r.status === 'rejected' || r.status === 'completed')
        ? el('div', { class: 'alert ' + (r.status === 'rejected' ? 'alert-danger' : 'alert-success') }, [icon(r.status === 'rejected' ? 'x' : 'check', 18), el('span', { text: 'رد الموارد البشرية: ' + r.decision_note })]) : null;

      var timeline = el('ol', { class: 'emp-timeline' }, [
        el('li', null, [el('span', { class: 'emp-tl-dot' }), el('div', null, [el('strong', { text: 'قدّمت الطلب' }), el('span', { class: 'subtle', text: fmtWhen(r.created_at) })])]),
      ].concat(events.map(function (ev) {
        var who = ev.author === 'employee' ? 'أنت' : ev.author_name;
        var title = ev.kind === 'status' ? (ev.to_status === 'cancelled' ? 'أُلغي الطلب' : 'تغيّرت الحالة إلى: ' + ev.to_status_label) : who;
        return el('li', { class: ev.author === 'employee' ? 'mine' : 'hr' }, [
          el('span', { class: 'emp-tl-dot' }),
          el('div', null, [el('strong', { text: title }), ev.body && !(ev.kind === 'status' && ev.to_status === 'cancelled') ? el('p', { text: ev.body }) : null, el('span', { class: 'subtle', text: (ev.kind === 'status' ? '' : '') + fmtWhen(ev.created_at) })]),
        ]);
      })));

      var open = r.status === 'pending' || r.status === 'in_review';
      var reply = null;
      if (open) {
        var ta = el('textarea', { class: 'textarea', rows: 2, maxlength: 2000, placeholder: 'اكتب رداً أو معلومة إضافية…', 'aria-label': 'رد' });
        var send = el('button', { type: 'submit', class: 'btn btn-secondary', text: 'إرسال' });
        reply = el('form', { class: 'emp-reply', onsubmit: function (e) {
          e.preventDefault();
          if (ta.value.trim().length < 2) { ta.focus(); return; }
          UI.setBusy(send, true);
          api('/requests/' + r.id + '/comments', { method: 'POST', body: { body: ta.value.trim() } })
            .then(function () { pageRequestDetail(id); })
            .catch(function (e2) { UI.toast(e2.message, 'error'); UI.setBusy(send, false); });
        } }, [ta, send]);
      }
      var cancel = r.status === 'pending' ? el('button', { type: 'button', class: 'btn btn-danger-ghost', onclick: function () {
        UI.confirm('إلغاء الطلب', 'هل تريد إلغاء الطلب ' + r.reference + '؟', 'إلغاء الطلب', true).then(function (ok) {
          if (!ok) return;
          api('/requests/' + r.id + '/cancel', { method: 'POST', body: {} }).then(function () { UI.toast('أُلغي الطلب.', 'success'); pageRequestDetail(id); }).catch(function (e2) { UI.toast(e2.message, 'error'); });
        });
      } }, [icon('x', 16), el('span', { text: 'إلغاء الطلب' })]) : null;

      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('a', { href: '#/requests', class: 'emp-back' }, [icon('chevronLeft', 14), 'طلباتي']), el('h1', { text: r.type_label }), el('p', { class: 'muted', text: r.summary || '' })]),
        decision,
        section('تفاصيل الطلب', TYPE_ICON[r.type] || 'list', body, statusBadge(r)),
        section('المتابعة', 'clock', el('div', null, [timeline, reply])),
        cancel ? el('div', { class: 'emp-center' }, cancel) : null,
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, function () { pageRequestDetail(id); })); });
  }

  // ───────── documents ─────────
  function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' م.ب' : Math.max(1, Math.round(b / 1024)) + ' ك.ب'; }
  function pageDocuments() {
    loading();
    api('/documents').then(function (r) {
      var t = new Date().toISOString().slice(0, 10);
      var list = el('div', { class: 'emp-list' });
      if (!r.items.length) list.appendChild(emptyNote('لا توجد مستندات متاحة لك حالياً.'));
      r.items.forEach(function (d) {
        var expired = d.expiry_date && d.expiry_date < t;
        list.appendChild(el('div', { class: 'emp-row' }, [
          el('span', null, [
            el('strong', { text: d.label || d.kind_label }),
            el('span', { class: 'subtle' }, [d.kind_label, ' · ', el('span', { class: 'num', text: fmtSize(d.size) }), d.expiry_date ? ' · ينتهي ' : '', d.expiry_date ? el('span', { class: 'num', text: fmtDate(d.expiry_date) }) : null]),
            expired ? el('span', { class: 'badge badge-danger', text: 'منتهي' }) : null,
          ]),
          el('span', { class: 'emp-row-actions' }, [
            el('a', { class: 'btn btn-ghost btn-sm', href: '/api/portal/documents/' + d.id, target: '_blank', rel: 'noopener' }, [icon('eye', 15), el('span', { text: 'عرض' })]),
            el('a', { class: 'btn btn-secondary btn-sm', href: '/api/portal/documents/' + d.id + '?download=1' }, [icon('download', 15), el('span', { text: 'تنزيل' })]),
          ]),
        ]));
      });
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('h1', { text: 'مستنداتي' }), el('p', { class: 'muted', text: 'المستندات التي أتاحتها لك الموارد البشرية من ملفك.' })]),
        section('المستندات', 'file', list),
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageDocuments)); });
  }

  // ───────── profile ─────────
  var PROFILE_ORDER = ['national_id', 'id_type', 'id_expiry', 'birth_date', 'gender', 'nationality', 'marital_status', 'phone', 'whatsapp', 'email', 'address', 'qualification', 'hire_date', 'emergency_name', 'emergency_phone', 'emergency_relation', 'bank_name', 'bank_account'];
  var VALUE_LABEL = { male: 'ذكر', female: 'أنثى', single: 'أعزب', married: 'متزوج', divorced: 'مطلق', widowed: 'أرمل', national_id: 'بطاقة شخصية', passport: 'جواز سفر', residence: 'إقامة' };
  var DATE_FIELDS = { id_expiry: 1, birth_date: 1, hire_date: 1 };
  var LTR_FIELDS = { national_id: 1, phone: 1, whatsapp: 1, email: 1, bank_account: 1, emergency_phone: 1 };
  function pageProfile() {
    loading();
    api('/profile').then(function (r) {
      var e = state.me.employee; var p = r.profile || {}; var L = r.labels || {};
      var rows = [['الاسم', e.full_name], ['الرقم الوظيفي', e.employee_number, 'ltr'], ['المسمى الوظيفي', e.job_title], ['القسم/الفرع', e.department_name], ['المدير المباشر', r.manager]];
      PROFILE_ORDER.forEach(function (k) {
        var v = p[k]; if (v == null || v === '') return;
        rows.push([L[k] || k, DATE_FIELDS[k] ? fmtDate(v) : (VALUE_LABEL[v] && (k === 'gender' || k === 'marital_status' || k === 'id_type') ? VALUE_LABEL[v] : v), LTR_FIELDS[k] ? 'ltr' : DATE_FIELDS[k] ? 'num' : null]);
      });
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('h1', { text: 'بياناتي' }), el('p', { class: 'muted', text: 'البيانات المسجّلة لدى الشركة. لتصحيح أي معلومة تواصل مع الموارد البشرية.' })]),
        section('البيانات المسجّلة', 'user', el('dl', { class: 'emp-dl' }, rows.filter(function (x) { return x[1]; }).map(function (x) {
          return el('div', null, [el('dt', { text: x[0] }), el('dd', { class: x[2] ? 'num' : null, dir: x[2] === 'ltr' ? 'ltr' : null, text: x[1] })]);
        }))),
        section('الأمان', 'lock', el('div', { class: 'emp-actions' }, [
          el('a', { href: '#/password', class: 'btn btn-secondary' }, [icon('key', 16), el('span', { text: 'تغيير كلمة المرور' })]),
          el('button', { type: 'button', class: 'btn btn-ghost', onclick: logout }, [icon('logout', 16), el('span', { text: 'تسجيل الخروج' })]),
        ])),
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageProfile)); });
  }

  // ───────── router ─────────
  var ROUTES = { '': pageHome, notifications: pageNotifications, requests: pageRequests, documents: pageDocuments, profile: pageProfile, password: function () { renderChangePassword(false); } };
  function route() {
    if (!state.me) return;
    if (state.me.must_change) return renderChangePassword(true);
    renderChrome();
    var parts = current().split('/');
    (ROUTES[parts[0]] || pageHome)(parts.slice(1));
  }
  window.addEventListener('hashchange', route);

  function boot() {
    return api('/me').then(function (me) { state.me = me; state.csrf = me.csrf; route(); });
  }
  if (pushSupported) getReg().catch(function () {});
  boot().catch(function (e) { if (e.status !== 401) render(errorView(e, function () { location.reload(); })); });
})();
