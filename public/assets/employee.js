/* بوابة الموظف: الدخول، تغيير كلمة المرور، الرئيسية، بوابة المندوب (employee-agent.js)، الدوام وتسجيل الحضور برمز QR، الإشعارات (داخل التطبيق + الجوال)، الطلبات، المستندات، البيانات. العقد لا يُعرض هنا. */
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
      if (e.status === 401 && path !== '/login') { state.me = null; startLogin(); }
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
    { id: 'attendance', label: 'دوامي', icon: 'clock' },
    { id: 'requests', label: 'طلباتي', icon: 'list' },
    { id: 'notifications', label: 'الإشعارات', icon: 'bell' },
    { id: 'profile', label: 'حسابي', icon: 'user' },
  ];
  var TAB_OF = { followups: '', documents: 'profile', custody: 'profile', password: 'profile', scan: 'attendance' };
  function current() { return (location.hash.replace(/^#\/?/, '') || '').split('?')[0]; }
  function section0() { return current().split('/')[0]; }
  function renderChrome() {
    clear(topActions); clear(tabsBar);
    if (!state.me || state.me.must_change) { tabsBar.hidden = true; document.body.classList.remove('has-tabs'); return; }
    topActions.appendChild(PwaInstall.button({ className: 'btn btn-ghost btn-icon', compact: true }));
    topActions.appendChild(el('span', { class: 'emp-who' }, [el('strong', { text: state.me.employee.full_name }), el('span', { class: 'num', text: state.me.employee.employee_number })]));
    topActions.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-icon', title: 'تسجيل الخروج', 'aria-label': 'تسجيل الخروج', onclick: logout }, icon('logout', 18)));
    var cur = section0(); cur = TAB_OF[cur] || cur;
    var tabs = TABS.slice();
    if (state.me.agent) tabs.splice(3, 0, { id: 'agent', label: 'المندوب', icon: 'wallet' }); // المندوب المربوط بحسابه في نظام المناديب
    tabsBar.classList.toggle('emp-tabs-6', tabs.length > 5);
    tabs.forEach(function (t) {
      var a = el('a', { href: '#/' + t.id, class: 'emp-tab' + (cur === t.id ? ' active' : ''), 'aria-current': cur === t.id ? 'page' : null }, [icon(t.icon, 20), el('span', { text: t.label })]);
      if (t.id === 'notifications' && state.me.unread) a.appendChild(el('span', { class: 'emp-dot num', text: state.me.unread > 99 ? '99+' : String(state.me.unread) }));
      tabsBar.appendChild(a);
    });
    tabsBar.hidden = false; document.body.classList.add('has-tabs');
  }
  function setUnread(n) { if (state.me) { state.me.unread = n; renderChrome(); } }

  function logout() {
    UI.api('/api/portal/logout', { method: 'POST', body: {} }).catch(function () {}).then(function () {
      state.me = null; state.csrf = null; location.hash = '#/'; startLogin();
    });
  }

  // ───────── auth ─────────
  function renderLogin() {
    state.me = null; renderChrome();
    var lastNum = ''; try { lastNum = localStorage.getItem('emp.lastNum') || ''; } catch (e0) { /* ignore */ }
    var num = el('input', { class: 'input code-input', id: 'empNum', name: 'employee_number', autocomplete: 'username', required: true, placeholder: 'EMP1001', dir: 'ltr', value: lastNum, inputmode: 'latin' });
    var pw = el('input', { class: 'input', id: 'empPw', name: 'password', type: 'password', autocomplete: 'current-password', required: true, dir: 'ltr' });
    var caps = el('span', { class: 'hint emp-caps', hidden: true, text: 'تنبيه: زر الأحرف الكبيرة (Caps Lock) مفعّل.' });
    pw.addEventListener('keyup', function (ev) { caps.hidden = !(ev.getModifierState && ev.getModifierState('CapsLock')); });
    var eye = el('button', { type: 'button', class: 'pw-eye', 'aria-label': 'إظهار كلمة المرور', 'aria-pressed': 'false', onclick: function () {
      var show = pw.type === 'password'; pw.type = show ? 'text' : 'password';
      eye.setAttribute('aria-pressed', show ? 'true' : 'false'); eye.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'); pw.focus();
    } }, icon('eye', 18));
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var btn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', text: 'دخول' });
    var form = el('form', { novalidate: true, onsubmit: function (e) {
      e.preventDefault(); err.hidden = true;
      if (!num.value.trim() || !pw.value) { showErr('أدخل الرقم الوظيفي وكلمة المرور.'); return; }
      UI.setBusy(btn, true);
      var typed = pw.value;
      api('/login', { method: 'POST', body: { employee_number: num.value.trim(), password: typed } })
        .then(function (r) {
          try { localStorage.setItem('emp.lastNum', num.value.trim()); } catch (e3) { /* ignore */ }
          return afterPasswordLogin(r, typed);
        })
        .catch(function (e2) { showErr(e2.message); })
        .then(function () { UI.setBusy(btn, false); });
    } }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'empNum', text: 'الرقم الوظيفي' }), num]),
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'empPw', text: 'كلمة المرور' }), el('div', { class: 'pw-wrap' }, [pw, eye]), caps]),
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
    (lastNum ? pw : num).focus();
  }

  /** بعد الدخول بكلمة المرور: يُعرض تفعيل الدخول السريع مرة واحدة إن لم يكن الجهاز موثوقاً */
  function afterPasswordLogin(r, typed) {
    if (r.must_change || !window.EmpAuth || !EmpAuth.shouldOffer()) return boot();
    return EmpAuth.status().then(function (st) {
      if (st.trusted && st.has_pin) return boot();
      state.csrf = r.csrf;
      EmpAuth.renderEnroll({ render: render, csrf: r.csrf, password: typed, canSkip: true, done: function () { boot(); } });
    });
  }
  function enrollFromProfile() {
    var back = /^#\/profile/.test(location.hash) ? pageProfile : pageHome;
    EmpAuth.renderEnroll({ render: render, csrf: state.csrf, canSkip: false, done: function () { renderChrome(); back(); } });
  }
  function startLogin() {
    if (!window.EmpAuth) return renderLogin();
    return EmpAuth.status().then(function (st) {
      if (!st.trusted || (!st.has_pin && !st.has_passkey)) return renderLogin();
      state.me = null; renderChrome();
      EmpAuth.renderQuick({ render: render, status: st, passwordLogin: renderLogin, onSuccess: function () { boot(); } });
    });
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
        .then(function (r) {
          state.csrf = r.csrf; UI.toast('تم تغيير كلمة المرور.', 'success');
          // بعد تغيير كلمة المرور المؤقتة (أول دخول): عرض تفعيل الدخول السريع — كان يُتخطى سابقاً فلا يراه أغلب الموظفين
          return afterPasswordLogin({ csrf: r.csrf, must_change: false }, np.value);
        })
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
      el('span', { class: 'icon-badge' + (unread ? ' turq' : '') }, icon(n.kind === 'request' ? 'list' : n.kind === 'document' ? 'file' : n.kind === 'schedule' ? 'calendar' : n.kind === 'custody' ? 'key' : n.kind === 'followup' ? 'message' : 'bell', 18)),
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

  /** بطاقة «فعّل الدخول السريع» في الرئيسية إن لم يكن الجهاز مفعّلاً (تُخفى 14 يوماً عند «لاحقاً») */
  function quickCard() {
    var slot = el('div', { class: 'emp-quick-slot' });
    if (!window.EmpAuth || !EmpAuth.shouldOffer()) return slot;
    EmpAuth.status().then(function (st) {
      if (st.trusted && (st.has_pin || st.has_passkey)) return;
      var card = el('div', { class: 'card emp-fu-cta emp-quick-cta' }, [
        el('span', { class: 'icon-badge turq' }, icon('fingerprint', 20)),
        el('span', { class: 'emp-req-body' }, [
          el('strong', { text: 'ادخل أسرع برمز سري أو ببصمتك' }),
          el('span', { class: 'subtle', text: 'فعّل الدخول السريع على جوالك الشخصي بدل كتابة كلمة المرور كل مرة.' }),
        ]),
        el('span', { class: 'emp-actions' }, [
          el('button', { type: 'button', class: 'btn btn-primary btn-sm', id: 'quick-cta-go', onclick: enrollFromProfile, text: 'تفعيل' }),
          el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: function () { EmpAuth.skip(); card.remove(); }, text: 'لاحقاً' }),
        ]),
      ]);
      slot.appendChild(card);
    });
    return slot;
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
      if (h.followups && h.followups.length) {
        var fu = h.followups[0];
        wrap.appendChild(el('a', { class: 'card emp-fu-cta', href: '#/followups/' + fu.id }, [
          el('span', { class: 'icon-badge turq' }, icon('message', 20)),
          el('span', { class: 'emp-req-body' }, [
            el('strong', { text: 'لديك أسئلة متابعة من الإدارة' }),
            el('span', { class: 'subtle', text: 'حول مشاركتك في الاستبيان · ' + qCount(fu.questions) + (h.followups.length > 1 ? ' · و' + (h.followups.length - 1) + ' متابعة أخرى' : '') }),
          ]),
          el('span', { class: 'btn btn-primary btn-sm', text: 'أجب الآن' }),
        ]));
      }
      wrap.appendChild(punchCard());
      wrap.appendChild(pushCard());
      wrap.appendChild(quickCard());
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
        el('a', { href: '#/profile', class: 'card emp-quick-item' }, [icon('user', 20), el('strong', { text: 'حسابي' }), el('span', { class: 'subtle', text: 'بياناتك وكلمة المرور' })]),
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
      // آيفون خارج التطبيق المثبّت لا يدعم الإشعارات: الحل هو التثبيت أولاً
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
      el('span', { class: 'icon-badge' }, icon('smartphone', 20)),
      el('div', null, [el('strong', { text: 'ثبّت البوابة على شاشة الجوال' }), el('p', { class: 'muted', text: 'على آيفون لا تعمل الإشعارات إلا بعد إضافة البوابة إلى الشاشة الرئيسية وفتحها من أيقونتها.' })]),
      el('button', { type: 'button', class: 'btn btn-accent', onclick: function () { PwaInstall.showModal(); } }, [icon('install', 16), el('span', { text: 'طريقة التثبيت' })]),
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

  // ───────── الدوام والحضور ─────────
  var ATT_CLASS = { present: 'badge-success', late: 'badge-warning', absent: 'badge-danger', in_progress: 'badge-info', not_in: 'badge-warning', missing_out: 'badge-warning', leave: 'badge-info', holiday: 'badge-info', off: '', upcoming: '', extra: 'badge-info', unscheduled: '' };
  var TZ = 'Asia/Aden';
  function tOf(iso) {
    if (!iso) return '—';
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)); } catch (e) { return iso.slice(11, 16); }
  }
  function attBadge(d) { return el('span', { class: 'badge badge-dot ' + (ATT_CLASS[d.status] || ''), text: d.status_label }); }
  function hm(min) { min = Math.round(min || 0); var h = Math.floor(min / 60), m = min % 60; return h ? h + ' س' + (m ? ' ' + m + ' د' : '') : m + ' د'; }
  function addDays(d, n) { var t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  var DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  // بطاقة اليوم: الوردية، الحضور والانصراف، وزر التسجيل
  function todayBody(t) {
    var d = t.today;
    var shift = d.shift && d.shift.kind === 'shift' ? d.shift.start_time + ' – ' + d.shift.end_time : null;
    var done = d.check_in && d.check_out;
    var label = !d.check_in ? 'تسجيل الحضور' : !d.check_out ? 'تسجيل الانصراف' : null;
    var rows = el('div', { class: 'emp-punch-grid' }, [
      el('div', null, [el('span', { class: 'subtle', text: 'الوردية' }), el('strong', { class: 'num', dir: 'ltr', text: shift || (d.status === 'off' ? 'راحة' : d.status === 'holiday' ? 'إجازة رسمية' : d.status === 'leave' ? 'إجازة' : 'لا يوجد') })]),
      el('div', null, [el('span', { class: 'subtle', text: 'الحضور' }), el('strong', { class: 'num', text: tOf(d.check_in) })]),
      el('div', null, [el('span', { class: 'subtle', text: 'الانصراف' }), el('strong', { class: 'num', text: tOf(d.check_out) })]),
    ]);
    var note = d.late_minutes ? el('p', { class: 'emp-punch-note warn', text: 'تأخرت ' + d.late_minutes + ' دقيقة عن بداية الوردية.' })
      : d.holiday ? el('p', { class: 'emp-punch-note', text: d.holiday }) : null;
    var act = null;
    if (label && t.kiosk_enabled) act = el('a', { class: 'btn ' + (d.check_in ? 'btn-secondary' : 'btn-primary') + ' btn-lg emp-punch-btn', href: '#/scan' }, [icon('qr', 18), el('span', { text: label })]);
    else if (label) act = el('p', { class: 'subtle', text: 'لم تُفعَّل شاشة الحضور في الفرع بعد.' });
    else if (done) act = el('p', { class: 'emp-punch-note ok', text: 'اكتمل تسجيل اليوم. عمِلت ' + hm(d.worked_minutes) + '.' });
    return el('div', null, [rows, note, act]);
  }
  function punchCard() {
    var box = el('section', { class: 'card emp-card emp-punch' }, el('div', { class: 'spinner' }));
    api('/attendance/today').then(function (t) {
      if (t.timezone) TZ = t.timezone;
      clear(box);
      box.appendChild(el('div', { class: 'emp-card-head' }, [el('h2', null, [icon('clock', 18), el('span', { text: 'دوام اليوم' })]), attBadge(t.today)]));
      box.appendChild(todayBody(t));
    }).catch(function () { box.remove(); });
    return box;
  }

  function pageAttendance() {
    loading();
    var week = null; var month = null;
    var weekBox = el('div'); var monthBox = el('div');
    function loadWeek() {
      clear(weekBox); weekBox.appendChild(el('div', { class: 'spinner' }));
      api('/attendance/schedule' + (week ? '?week=' + week : '')).then(function (w) {
        week = w.week_start; if (w.timezone) TZ = w.timezone;
        clear(weekBox);
        weekBox.appendChild(el('div', { class: 'emp-weeknav' }, [
          el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'الأسبوع السابق', onclick: function () { week = addDays(week, -7); loadWeek(); } }, icon('chevronRight', 18)),
          el('strong', { class: 'num', text: fmtDate(w.week_start) + ' — ' + fmtDate(w.week_end) }),
          el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'الأسبوع التالي', onclick: function () { week = addDays(week, 7); loadWeek(); } }, icon('chevronLeft', 18)),
        ]));
        if (!w.published) { weekBox.appendChild(emptyNote('لم يُنشر جدول هذا الأسبوع بعد. سيصلك إشعار عند نشره.')); return; }
        weekBox.appendChild(el('div', { class: 'emp-week' }, w.days.map(function (d) {
          var shift = d.shift && d.shift.kind === 'shift';
          return el('div', { class: 'emp-day' + (d.date === w.today ? ' today' : '') + (shift ? ' att-' + (d.color || 'turq') : ' rest') }, [
            el('div', { class: 'emp-day-name' }, [el('strong', { text: d.day_name }), el('span', { class: 'num subtle', text: d.date.slice(8, 10) + '/' + d.date.slice(5, 7) })]),
            el('div', { class: 'emp-day-shift' }, shift ? [el('strong', { class: 'num', dir: 'ltr', text: d.shift.start_time + ' – ' + d.shift.end_time }), d.shift_name ? el('span', { class: 'subtle', text: d.shift_name }) : null]
              : [el('strong', { text: d.status === 'holiday' ? (d.holiday || 'إجازة رسمية') : d.status === 'leave' ? 'إجازة' : d.status === 'off' ? 'راحة' : '—' })]),
            d.date <= w.today && d.status !== 'off' && d.status !== 'unscheduled' && d.status !== 'upcoming' ? attBadge(d) : null,
          ]);
        })));
      }).catch(function (e) { clear(weekBox); weekBox.appendChild(emptyNote(e.message)); });
    }
    function loadMonth() {
      clear(monthBox); monthBox.appendChild(el('div', { class: 'spinner' }));
      api('/attendance/month' + (month ? '?month=' + month : '')).then(function (m) {
        month = m.month; var s = m.summary;
        clear(monthBox);
        var y = +month.slice(0, 4), mo = +month.slice(5, 7);
        var prev = (mo === 1 ? (y - 1) + '-12' : y + '-' + String(mo - 1).padStart(2, '0'));
        var next = (mo === 12 ? (y + 1) + '-01' : y + '-' + String(mo + 1).padStart(2, '0'));
        monthBox.appendChild(el('div', { class: 'emp-weeknav' }, [
          el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'الشهر السابق', onclick: function () { month = prev; loadMonth(); } }, icon('chevronRight', 18)),
          el('strong', { text: new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z')) }),
          el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'الشهر التالي', disabled: next > m.today.slice(0, 7), onclick: function () { month = next; loadMonth(); } }, icon('chevronLeft', 18)),
        ]));
        monthBox.appendChild(el('div', { class: 'emp-att-sum' }, [
          [s.present + ' / ' + s.scheduled, 'أيام الحضور'], [s.late_minutes ? s.late_minutes + ' د' : '0', 'التأخير (' + s.late_days + ' يوم)'], [String(s.absent), 'غياب'], [hm(s.worked_minutes), 'ساعات العمل'],
        ].map(function (x) { return el('div', null, [el('strong', { class: 'num', text: x[0] }), el('span', { text: x[1] })]); })));
        var list = el('div', { class: 'emp-att-days' });
        var days = m.days.filter(function (d) { return d.status !== 'upcoming'; });
        if (!days.length) list.appendChild(emptyNote('لا توجد أيام مسجّلة في هذا الشهر.'));
        days.forEach(function (d) {
          var dw = DAYS_AR[new Date(d.date + 'T00:00:00Z').getUTCDay()];
          list.appendChild(el('div', { class: 'emp-att-day' }, [
            el('div', null, [el('strong', { text: dw }), el('span', { class: 'num subtle', text: ' ' + fmtDate(d.date) })]),
            el('div', { class: 'num subtle', dir: 'ltr', text: d.check_in ? tOf(d.check_in) + ' → ' + tOf(d.check_out) : '' }),
            el('div', null, [attBadge(d), d.late_minutes ? el('span', { class: 'subtle', text: ' ' + d.late_minutes + ' د' }) : null]),
          ]));
        });
        monthBox.appendChild(list);
        if (s.late_minutes || s.absent) monthBox.appendChild(el('p', { class: 'subtle emp-att-hint', text: 'التأخير بعد مهلة السماح والغياب دون إجازة معتمدة يُخصمان من الراتب. إن كان لديك عذر قدّم طلب استئذان أو إجازة من «طلباتي».' }));
      }).catch(function (e) { clear(monthBox); monthBox.appendChild(emptyNote(e.message)); });
    }
    render(el('div', { class: 'emp-stack' }, [
      el('div', { class: 'emp-hello' }, [el('h1', { text: 'دوامي' }), el('p', { class: 'muted', text: 'جدول دوامك الأسبوعي وسجل حضورك. سجّل حضورك وانصرافك بمسح الرمز على شاشة الفرع.' })]),
      punchCard(),
      section('جدول الأسبوع', 'calendar', weekBox),
      section('سجل الحضور', 'clock', monthBox),
    ]));
    loadWeek(); loadMonth();
  }

  // ───────── مسح رمز الحضور ─────────
  var scanStop = null;
  function stopScan() { if (scanStop) { scanStop(); scanStop = null; } }
  window.addEventListener('hashchange', stopScan);
  function loadJsQR() {
    if (window.jsQR) return Promise.resolve(window.jsQR);
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = '/vendor/jsQR.js';
      s.onload = function () { window.jsQR ? res(window.jsQR) : rej(new Error('x')); };
      s.onerror = function () { rej(new Error('تعذّر تحميل قارئ الرموز.')); };
      document.head.appendChild(s);
    });
  }
  function punch(body) {
    loading();
    return api('/attendance/punch', { method: 'POST', body: body }).then(function (r) {
      if (r.timezone) TZ = r.timezone;
      if (navigator.vibrate) navigator.vibrate(120);
      var d = r.day; var inn = r.action === 'in';
      history.replaceState(null, '', '/employee#/attendance');
      render(el('div', { class: 'emp-stack' }, [el('section', { class: 'card card-pad emp-state emp-punched' }, [
        el('span', { class: 'emp-punched-icon ' + (inn ? 'in' : 'out') }, icon('check', 34)),
        el('h1', { text: inn ? 'سُجّل حضورك' : 'سُجّل انصرافك' }),
        el('strong', { class: 'num emp-punched-time', text: r.time }),
        inn && d.late_minutes ? el('p', { class: 'emp-punch-note warn', text: 'متأخر ' + d.late_minutes + ' دقيقة عن بداية الوردية (' + d.shift.start_time + ').' })
          : inn && d.shift && d.shift.kind === 'shift' ? el('p', { class: 'muted', text: 'ورديتك اليوم ' + d.shift.start_time + ' – ' + d.shift.end_time + '.' })
          : !inn ? el('p', { class: 'muted', text: 'مدة العمل اليوم ' + hm(d.worked_minutes) + (d.early_minutes ? ' · خروج مبكر ' + d.early_minutes + ' دقيقة' : '') + '.' }) : null,
        el('a', { class: 'btn btn-primary', href: '#/attendance', text: 'تم' }),
      ])]));
    }).catch(function (e) {
      if (e.status === 401 || (e.status === 403 && /المؤقتة/.test(e.message))) return;
      history.replaceState(null, '', '/employee#/scan');
      render(el('div', { class: 'emp-stack' }, [el('section', { class: 'card card-pad emp-state' }, [
        el('span', { class: 'icon-badge' }, icon('alert', 22)),
        el('p', { text: e.message }),
        el('div', { class: 'emp-actions' }, [el('button', { type: 'button', class: 'btn btn-primary', onclick: function () { pageScan([]); } }, [icon('qr', 16), el('span', { text: 'امسح مجدداً' })]), el('a', { class: 'btn btn-ghost', href: '#/attendance', text: 'رجوع' })]),
      ])]));
    });
  }
  function pageScan(parts) {
    stopScan();
    if (parts && parts[0]) { punch({ token: parts[0] }); return; } // فُتح من رابط الرمز بكاميرا الجوال
    var video = el('video', { class: 'emp-scan-video', playsinline: true, muted: true, autoplay: true });
    video.setAttribute('playsinline', ''); video.muted = true;
    var status = el('p', { class: 'muted emp-scan-status', text: 'جارٍ تشغيل الكاميرا…' });
    var code = el('input', { class: 'input code-input emp-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '000 000', dir: 'ltr', 'aria-label': 'الرمز من 6 أرقام' });
    var send = el('button', { type: 'submit', class: 'btn btn-secondary', text: 'تسجيل' });
    var form = el('form', { class: 'emp-code-form', novalidate: true, onsubmit: function (e) {
      e.preventDefault();
      var v = code.value.replace(/\D/g, '');
      if (v.length !== 6) { UI.toast('أدخل الرمز المكوّن من 6 أرقام الظاهر على الشاشة.', 'error'); return; }
      stopScan(); punch({ code: v });
    } }, [code, send]);
    render(el('div', { class: 'emp-stack' }, [
      el('div', { class: 'emp-hello' }, [el('a', { href: '#/attendance', class: 'emp-back' }, [icon('chevronLeft', 14), 'دوامي']), el('h1', { text: 'تسجيل الحضور والانصراف' }), el('p', { class: 'muted', text: 'وجّه الكاميرا إلى رمز QR الظاهر على شاشة الفرع.' })]),
      el('div', { class: 'emp-scan' }, [video, el('span', { class: 'emp-scan-frame', 'aria-hidden': 'true' })]),
      status,
      section('أو أدخل الرمز يدوياً', 'key', form),
    ]));
    var stopped = false; var stream = null; var raf = null;
    scanStop = function () { stopped = true; if (raf) cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { status.textContent = 'الكاميرا غير متاحة في هذا المتصفح. أدخل الرمز يدوياً.'; video.hidden = true; return; }
    Promise.all([loadJsQR(), navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })]).then(function (x) {
      var jsQR = x[0]; stream = x[1];
      if (stopped) { scanStop(); return; }
      video.srcObject = stream;
      return video.play().then(function () {
        status.textContent = 'ابحث عن الرمز…';
        var canvas = document.createElement('canvas'); var ctx = canvas.getContext('2d', { willReadFrequently: true });
        var last = 0;
        (function frame(ts) {
          if (stopped) return;
          raf = requestAnimationFrame(frame);
          if (ts - last < 180 || video.readyState < 2) return;
          last = ts;
          var w = video.videoWidth, h = video.videoHeight; if (!w) return;
          var scale = Math.min(1, 720 / Math.max(w, h));
          canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (!r || !r.data) return;
          var m = /#\/scan\/([A-Za-z0-9._-]+)$/.exec(r.data);
          if (!m) { status.textContent = 'هذا ليس رمز الحضور الخاص بالشركة.'; return; }
          stopScan(); punch({ token: m[1] });
        })(0);
      });
    }).catch(function (e) {
      video.hidden = true;
      status.textContent = e && e.name === 'NotAllowedError' ? 'لم يُسمح باستخدام الكاميرا. اسمح بها من إعدادات المتصفح، أو أدخل الرمز يدوياً.' : (e && e.message && !/^x$/.test(e.message) && e.name !== 'NotFoundError' ? e.message : 'تعذّر تشغيل الكاميرا. أدخل الرمز يدوياً.');
    });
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
        el('div', { class: 'emp-hello' }, [el('a', { href: '#/profile', class: 'emp-back' }, [icon('chevronLeft', 14), 'حسابي']), el('h1', { text: 'مستنداتي' }), el('p', { class: 'muted', text: 'المستندات التي أتاحتها لك الموارد البشرية من ملفك.' })]),
        section('المستندات', 'file', list),
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageDocuments)); });
  }

  // ───────── custody ─────────
  function pageCustody() {
    loading();
    api('/custody').then(function (r) {
      var active = r.items.filter(function (c) { return c.status === 'active'; });
      var past = r.items.filter(function (c) { return c.status !== 'active'; });
      function row(c) {
        var detail = [c.kind_label];
        if (c.kind === 'cash') detail.push(new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(c.amount) + ' ' + (c.currency_label || ''));
        if (c.kind === 'item' && c.quantity > 1) detail.push('الكمية ' + c.quantity);
        if (c.asset_serial) detail.push(c.asset_serial);
        detail.push((c.status === 'active' ? 'استلمتها ' : 'من ') + fmtDate(c.issued_date) + (c.returned_date ? ' إلى ' + fmtDate(c.returned_date) : ''));
        if (c.status === 'active' && c.expected_return_date) detail.push('تُعاد في ' + fmtDate(c.expected_return_date));
        var action = null;
        if (c.status === 'active' && !c.acknowledged_at) {
          action = el('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: function (ev) {
            var b = ev.currentTarget;
            UI.confirm('إقرار باستلام العهدة', 'أقرّ بأنني استلمت «' + c.description + '» وأتعهد بالمحافظة عليها وإعادتها عند الطلب.', 'أقرّ بالاستلام').then(function (ok) {
              if (!ok) return;
              UI.setBusy(b, true);
              api('/custody/' + c.id + '/acknowledge', { method: 'POST', body: {} }).then(function () { UI.toast('شكراً، سُجّل إقرارك.', 'success'); pageCustody(); })
                .catch(function (e) { UI.setBusy(b, false); UI.toast(e.message, 'error'); });
            });
          } }, [icon('check', 15), el('span', { text: 'أقرّ بالاستلام' })]);
        }
        return el('div', { class: 'emp-row' }, [
          el('span', null, [
            el('strong', { text: c.description }),
            el('span', { class: 'subtle', text: detail.join(' · ') }),
            c.status !== 'active' ? el('span', { class: 'badge ' + (c.status === 'lost' ? 'badge-danger' : 'badge-success'), text: c.status_label })
              : c.acknowledged_at ? el('span', { class: 'badge badge-success', text: 'أقررتَ بالاستلام' }) : el('span', { class: 'badge badge-warning', text: 'بانتظار إقرارك' }),
          ]),
          action ? el('span', { class: 'emp-row-actions' }, action) : null,
        ]);
      }
      var list = el('div', { class: 'emp-list' }, active.length ? active.map(row) : emptyNote('لا توجد عهدة مسجلة باسمك حالياً.'));
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('a', { href: '#/profile', class: 'emp-back' }, [icon('chevronLeft', 14), 'حسابي']), el('h1', { text: 'عهدتي' }), el('p', { class: 'muted', text: 'ما سلّمته لك الشركة من أجهزة ومبالغ ومفاتيح. راجع كل عهدة وأقرّ باستلامها، وأبلغ الإدارة فوراً عن أي خطأ أو فقد أو تلف.' })]),
        section('العهد الحالية', 'key', list),
        past.length ? section('عهد سابقة', 'list', el('div', { class: 'emp-list' }, past.map(row))) : null,
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageCustody)); });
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
        el('div', { class: 'emp-hello' }, [el('h1', { text: 'حسابي' }), el('p', { class: 'muted', text: 'البيانات المسجّلة لدى الشركة. لتصحيح أي معلومة تواصل مع الموارد البشرية.' })]),
        section('البيانات المسجّلة', 'user', el('dl', { class: 'emp-dl' }, rows.filter(function (x) { return x[1]; }).map(function (x) {
          return el('div', null, [el('dt', { text: x[0] }), el('dd', { class: x[2] ? 'num' : null, dir: x[2] === 'ltr' ? 'ltr' : null, text: x[1] })]);
        }))),
        el('a', { href: '#/documents', class: 'card emp-quick-item emp-doc-link' }, [icon('file', 20), el('strong', { text: 'مستنداتي' }), el('span', { class: 'subtle', text: 'المستندات التي أتاحتها لك الموارد البشرية' })]),
        el('a', { href: '#/custody', class: 'card emp-quick-item emp-doc-link' }, [icon('key', 20), el('strong', { text: 'عهدتي' }), el('span', { class: 'subtle', text: 'الأجهزة والمبالغ والمفاتيح المسلّمة لك' })]),
        window.EmpAuth ? section('الدخول السريع والأجهزة', 'smartphone', EmpAuth.devicesSection({ api: api, state: state, fmtWhen: fmtWhen, enroll: enrollFromProfile })) : null,
        section('الأمان', 'lock', el('div', { class: 'emp-actions' }, [
          el('a', { href: '#/password', class: 'btn btn-secondary' }, [icon('key', 16), el('span', { text: 'تغيير كلمة المرور' })]),
          el('button', { type: 'button', class: 'btn btn-ghost', onclick: logout }, [icon('logout', 16), el('span', { text: 'تسجيل الخروج' })]),
        ])),
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, pageProfile)); });
  }

  // ───────── router ─────────
  // ───────── follow-ups (رد الإدارة وأسئلة التوضيح بعد الاستبيان) ─────────
  function qCount(n) { return n === 1 ? 'سؤال واحد' : n === 2 ? 'سؤالان' : n <= 10 ? n + ' أسئلة' : n + ' سؤالاً'; }
  var FU_CLASS = { open: 'badge-warning', answered: 'badge-success', closed: '' };
  function followupRow(f) {
    var label = f.questions ? (f.status === 'open' ? 'بانتظار إجابتك' : f.status === 'answered' ? 'تم إرسال إجاباتك' : 'مغلقة') : 'رد من الإدارة';
    return el('a', { class: 'emp-req', href: '#/followups/' + f.id }, [
      el('span', { class: 'icon-badge' + (f.status === 'open' ? ' turq' : '') }, icon('message', 18)),
      el('span', { class: 'emp-req-body' }, [
        el('span', { class: 'emp-req-top' }, [el('strong', { text: f.questions ? 'أسئلة متابعة من الإدارة' : 'رد الإدارة' }), el('span', { class: 'badge badge-dot ' + (FU_CLASS[f.status] || ''), text: label })]),
        f.message ? el('span', { class: 'emp-req-sum', text: f.message }) : null,
        el('span', { class: 'subtle' }, [f.survey_title || 'الاستبيان', ' · ', fmtWhen(f.created_at)]),
      ]),
    ]);
  }
  function pageFollowups(args) {
    args = args || [];
    if (/^\d+$/.test(args[0] || '')) return pageFollowup(Number(args[0]));
    loading();
    api('/followups').then(function (r) {
      var list = el('div', { class: 'emp-reqs' });
      if (!r.items.length) list.appendChild(emptyNote('لا توجد ردود أو أسئلة متابعة من الإدارة.'));
      r.items.forEach(function (f) { list.appendChild(followupRow(f)); });
      render(el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [el('a', { href: '#/', class: 'emp-back' }, [icon('chevronLeft', 14), 'الرئيسية']), el('h1', { text: 'ردود الإدارة على الاستبيان' }), el('p', { class: 'muted', text: 'ردود الإدارة على مشاركتك، وأسئلة لتوضيح ملاحظاتك.' })]),
        section('المتابعات', 'message', list),
      ]));
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, function () { pageFollowups(args); })); });
  }
  function pageFollowup(id) {
    loading();
    api('/followups/' + id).then(function (f) {
      var closed = f.status === 'closed';
      var wrap = el('div', { class: 'emp-stack' }, [
        el('div', { class: 'emp-hello' }, [
          el('a', { href: '#/followups', class: 'emp-back' }, [icon('chevronLeft', 14), 'ردود الإدارة']),
          el('h1', { text: f.questions ? 'أسئلة متابعة من الإدارة' : 'رد الإدارة' }),
          el('p', { class: 'muted', text: (f.survey_title || 'الاستبيان') + ' · ' + fmtDate(f.created_at) }),
        ]),
      ]);
      if (f.message) wrap.appendChild(section('رسالة الإدارة', 'message', el('p', { class: 'emp-fu-msg', text: f.message })));
      if (f.items.length) {
        var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
        var showErr = function (m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; };
        var inputs = {};
        var fields = f.items.map(function (it, i) {
          var fid = 'fu_' + it.id;
          var ta = el('textarea', { class: 'textarea', id: fid, rows: 3, maxlength: 3000, disabled: closed, placeholder: closed ? '' : 'اكتب إجابتك هنا' });
          ta.value = it.answer || '';
          inputs[it.id] = ta;
          return el('div', { class: 'field emp-fu-q' }, [el('label', { class: 'label', for: fid }, [el('span', { class: 'emp-fu-n num', text: String(i + 1) }), el('span', { text: it.question })]), ta]);
        });
        var btn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', hidden: closed, text: f.status === 'answered' ? 'تحديث الإجابات' : 'إرسال الإجابات' });
        var form = el('form', { class: 'emp-form', novalidate: true, onsubmit: function (e) {
          e.preventDefault(); err.hidden = true;
          var answers = {}; var any = false;
          Object.keys(inputs).forEach(function (k) { answers[k] = inputs[k].value.trim(); if (answers[k]) any = true; });
          if (!any) { inputs[f.items[0].id].focus(); return showErr('اكتب إجابة سؤال واحد على الأقل.'); }
          UI.setBusy(btn, true);
          api('/followups/' + f.id + '/answers', { method: 'POST', body: { answers: answers } })
            .then(function () { UI.toast('شكراً لك، وصلت إجاباتك إلى الإدارة.', 'success'); pageFollowup(f.id); })
            .catch(function (e2) { showErr(e2.message); UI.setBusy(btn, false); });
        } }, fields.concat([
          err,
          el('p', { class: 'subtle', text: closed ? 'أُغلقت هذه المتابعة.' : 'إجاباتك تصل إلى الإدارة باسمك وتُعامل بسرية، ويمكنك تعديلها لاحقاً ما دامت المتابعة مفتوحة.' }),
          el('div', { class: 'emp-actions' }, [btn]),
        ]));
        wrap.appendChild(section('أسئلة التوضيح', 'list', form));
      }
      render(wrap);
    }).catch(function (e) { if (e.status !== 401 && e.status !== 403) render(errorView(e, function () { pageFollowup(id); })); });
  }

  var ROUTES = { agent: function (p) { if (window.EmpAgent && state.me.agent) window.EmpAgent.page(p); else pageHome(); }, '': pageHome, attendance: pageAttendance, scan: pageScan, notifications: pageNotifications, requests: pageRequests, documents: pageDocuments, custody: pageCustody, followups: pageFollowups, profile: pageProfile, password: function () { renderChangePassword(false); } };
  function route() {
    if (!state.me) return;
    if (state.me.must_change) return renderChangePassword(true);
    renderChrome();
    var parts = current().split('/');
    (ROUTES[parts[0]] || pageHome)(parts.slice(1));
  }
  window.addEventListener('hashchange', route);
  // واجهة لملحق بوابة المندوب (employee-agent.js)
  window.EmpPortal = { api: api, render: render, loading: loading, errorView: errorView, section: section, emptyNote: emptyNote, fmtDate: fmtDate, fmtWhen: fmtWhen,
    state: state, route: function () { route(); }, refreshMe: function () { return api('/me').then(function (me) { state.me.agent = me.agent; renderChrome(); return me; }); } };

  function boot() {
    return api('/session').then(function (me) {
      if (!me.authenticated) return startLogin();
      state.me = me; state.csrf = me.csrf; route();
    });
  }
  if (pushSupported) getReg().catch(function () {});
  PwaInstall.init({ app: 'بوابة الموظف', key: 'emp' }).banner();
  boot().catch(function (e) { if (e.status !== 401) render(errorView(e, function () { location.reload(); })); });
})();
