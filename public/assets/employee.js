/* بوابة الموظف: الدخول، تغيير كلمة المرور، الرئيسية، الإشعارات (داخل التطبيق + الجوال)، العقد، المستندات، البيانات. */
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
    { id: 'contract', label: 'عقدي', icon: 'signature' },
    { id: 'documents', label: 'مستنداتي', icon: 'file' },
    { id: 'profile', label: 'بياناتي', icon: 'user' },
  ];
  function current() { return (location.hash.replace(/^#\/?/, '') || '').split('?')[0]; }
  function renderChrome() {
    clear(topActions); clear(tabsBar);
    if (!state.me || state.me.must_change) { tabsBar.hidden = true; document.body.classList.remove('has-tabs'); return; }
    topActions.appendChild(el('span', { class: 'emp-who' }, [el('strong', { text: state.me.employee.full_name }), el('span', { class: 'num', text: state.me.employee.employee_number })]));
    topActions.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-icon', title: 'تسجيل الخروج', 'aria-label': 'تسجيل الخروج', onclick: logout }, icon('logout', 18)));
    var cur = current();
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
  function contractSummary(c) {
    if (!c) return emptyNote('لا يوجد عقد ساري حالياً. ستصلك رسالة عند إصدار عقدك.');
    var rows = [
      ['رقم العقد', c.reference, true],
      ['النوع', c.kind_label],
      ['المسمى الوظيفي', c.job_title || '—'],
      ['تاريخ البداية', fmtDate(c.start_date), true],
      ['تاريخ النهاية', c.end_date ? fmtDate(c.end_date) : 'غير محدد المدة', !!c.end_date],
    ];
    if (c.probation_end) rows.push(['نهاية فترة التجربة', fmtDate(c.probation_end), true]);
    if (c.total_salary != null) rows.push(['إجمالي الراتب الشهري', UI.fmtNum(c.total_salary) + ' ' + (c.currency_label || ''), true]);
    return el('div', null, [
      el('dl', { class: 'emp-dl' }, rows.map(function (r) { return el('div', null, [el('dt', { text: r[0] }), el('dd', { class: r[2] ? 'num' : null, text: r[1] })]); })),
      el('div', { class: 'emp-actions' }, [
        el('a', { class: 'btn btn-primary', href: '/contract.html?id=' + c.id + '&src=portal' }, [icon('eye', 16), el('span', { text: 'عرض العقد' })]),
        el('a', { class: 'btn btn-secondary', href: '/contract.html?id=' + c.id + '&src=portal&download=1' }, [icon('download', 16), el('span', { text: 'تنزيل PDF' })]),
      ]),
    ]);
  }
  function notifItem(n, onOpen) {
    var unread = !n.read_at;
    return el('button', { type: 'button', class: 'emp-notif' + (unread ? ' unread' : ''), onclick: function () { onOpen(n); } }, [
      el('span', { class: 'icon-badge' + (unread ? ' turq' : '') }, icon(n.kind === 'contract' ? 'signature' : n.kind === 'document' ? 'file' : 'bell', 18)),
      el('span', { class: 'emp-notif-body' }, [
        el('strong', { text: n.title }),
        n.body ? el('span', { class: 'emp-notif-text', text: n.body }) : null,
        el('span', { class: 'subtle', text: fmtWhen(n.created_at) }),
      ]),
      unread ? el('span', { class: 'emp-unread-dot', 'aria-label': 'غير مقروء' }) : null,
    ]);
  }
  function openNotif(n) {
    var go = function () { if (n.link && /^#\/[a-z]*$/.test(n.link)) location.hash = n.link; else location.hash = '#/notifications'; };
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
      wrap.appendChild(section('عقدي الحالي', 'signature', contractSummary(h.contract)));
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
        el('span', { text: 'قريباً في البوابة: جدول الدوام، تسجيل الحضور، وطلبات الإجازات والسلف.' }),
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
        el('div', null, [el('strong', { text: 'فعّل إشعارات الجوال' }), el('p', { class: 'muted', text: 'لتصلك التعاميم وتحديثات العقد والمستندات فوراً حتى والبوابة مغلقة.' })]),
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
        n.link && /^#\/[a-z]+$/.test(n.link) ? { label: 'فتح', class: 'btn-primary', onClick: function () { location.hash = n.link; } } : null,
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

  // ───────── contract ─────────
  function pageContract() {
    loading();
    api('/contracts').then(function (r) {
      var wrap = el('div', { class: 'emp-stack' }, [el('div', { class: 'emp-hello' }, [el('h1', { text: 'عقد العمل' }), el('p', { class: 'muted', text: 'عقدك الحالي والعقود السابقة.' })])]);
      if (!r.items.length) wrap.appendChild(el('div', { class: 'card card-pad' }, emptyNote('لم يصدر لك عقد بعد. ستصلك رسالة عند إصداره.')));
      var active = r.items.filter(function (c) { return c.status === 'active'; })[0];
      if (active) wrap.appendChild(section('العقد الساري', 'signature', contractSummary(active), el('span', { class: 'badge badge-success badge-dot', text: active.status_label })));
      var past = r.items.filter(function (c) { return c !== active; });
      if (past.length) {
        wrap.appendChild(section('عقود سابقة', 'clock', el('div', { class: 'emp-list' }, past.map(function (c) {
          return el('a', { class: 'emp-row', href: '/contract.html?id=' + c.id + '&src=portal' }, [
            el('span', null, [el('strong', { class: 'num', text: c.reference }), el('span', { class: 'subtle', text: c.kind_label + ' · ' + fmtDate(c.start_date) + (c.end_date || c.ended_at ? ' — ' + fmtDate(c.end_date || c.ended_at) : '') })]),
            el('span', { class: 'badge', text: c.status_label }),
          ]);
        }))));
      }
      render(wrap);
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageContract)); });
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
  var ROUTES = { '': pageHome, notifications: pageNotifications, contract: pageContract, documents: pageDocuments, profile: pageProfile, password: function () { renderChangePassword(false); } };
  function route() {
    if (!state.me) return;
    if (state.me.must_change) return renderChangePassword(true);
    renderChrome();
    (ROUTES[current()] || pageHome)();
  }
  window.addEventListener('hashchange', route);

  function boot() {
    return api('/me').then(function (me) { state.me = me; state.csrf = me.csrf; route(); });
  }
  if (pushSupported) getReg().catch(function () {});
  boot().catch(function (e) { if (e.status !== 401) render(errorView(e, function () { location.reload(); })); });
})();
