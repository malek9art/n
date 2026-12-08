/* لوحة تحكم المدير */
(function () {
  'use strict';
  var el = UI.el, icon = UI.icon, clear = UI.clear, fmt = UI.fmtNum, fmtDate = UI.fmtDate;
  var app = document.getElementById('app');

  var S = {
    me: null, csrf: null, demo: false,
    surveys: [], surveyId: null,
    analytics: {}, // by survey id
    live: null, liveTimer: null,
    route: 'overview', params: {},
  };

  var STATUS = { draft: ['مسودة', 'badge'], open: ['مفتوح', 'badge-success'], closed: ['مغلق', 'badge-warning'], archived: ['مؤرشف', 'badge'] };
  var REVIEW = { new: ['جديدة', 'badge-info'], reviewed: ['تمت المراجعة', 'badge-success'], follow_up: ['تحتاج متابعة', 'badge-warning'] };
  var PRIORITY = { high: ['عالية', 'badge-danger'], medium: ['متوسطة', 'badge-warning'], low: ['منخفضة', 'badge-info'] };

  function can(p) { return S.me && S.me.permissions.indexOf(p) !== -1; }
  function api(path, opts) {
    opts = opts || {};
    if (opts.method && opts.method !== 'GET') opts.csrf = S.csrf;
    return UI.api('/api/admin' + path, opts).catch(function (e) {
      if (e.status === 401 && S.me) { S.me = null; renderLogin('انتهت الجلسة، يرجى تسجيل الدخول مجدداً.'); }
      throw e;
    });
  }
  function currentSurvey() { return S.surveys.filter(function (s) { return s.id === S.surveyId; })[0] || null; }
  function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0); }).join(' '); }
  function levelClass(avg) { return avg == null ? '' : avg >= 3.8 ? 'good' : avg >= 3 ? 'mid' : avg >= 2.4 ? 'low' : 'bad'; }
  function levelColor(avg) { return avg == null ? 'var(--border)' : avg >= 3.8 ? 'var(--success)' : avg >= 3 ? 'var(--turq)' : avg >= 2.4 ? 'var(--warning)' : 'var(--danger)'; }

  // ───────────── common building blocks ─────────────
  function badge(map, key) { var v = map[key] || [key, 'badge']; return el('span', { class: 'badge badge-dot ' + v[1], text: v[0] }); }
  function emptyState(title, text, ic) {
    return el('div', { class: 'empty' }, [el('span', { class: 'icon-badge' }, icon(ic || 'chart', 22)), el('strong', { text: title }), text ? el('span', { text: text }) : null]);
  }
  function panel(title, sub, body, opts) {
    opts = opts || {};
    return el('section', { class: 'card panel' + (opts.span ? ' span-2' : '') }, [
      el('div', { class: 'panel-head' }, [el('div', null, [el('h3', { text: title }), sub ? el('p', { text: sub }) : null]), opts.action || null]),
      body,
    ]);
  }
  function kpi(label, ic, value, unit, sub, meterPct, meterCls) {
    return el('div', { class: 'card kpi' }, [
      el('div', { class: 'kpi-top' }, [el('span', { class: 'kpi-label', text: label }), el('span', { class: 'icon-badge' }, icon(ic, 18))]),
      el('div', { class: 'kpi-value' }, [value, unit ? el('small', { text: unit }) : null]),
      sub ? el('div', { class: 'kpi-sub', text: sub }) : null,
      meterPct != null ? el('div', { class: 'meter ' + (meterCls || '') }, el('span', { style: 'width:' + Math.max(0, Math.min(100, meterPct)) + '%' })) : null,
    ]);
  }
  function scoreCell(avg) {
    if (avg == null) return el('span', { class: 'subtle', text: '—' });
    return el('span', { class: 'score' }, [fmt(avg, 1), el('span', { class: 'bar' }, el('span', { style: 'width:' + ((avg - 1) / 4 * 100) + '%;background:' + levelColor(avg) }))]);
  }
  function chartBox(cls) { var c = el('canvas'); return { box: el('div', { class: 'chart-box ' + (cls || '') }, c), canvas: c }; }
  function clickHint() { return el('p', { class: 'chart-hint' }, [icon('info', 14), 'انقر على أي عمود لعرض الإجابات المرتبطة به.']); }
  function pageHead(title, sub, actions) {
    return el('div', { class: 'page-head' }, [el('div', null, [el('h1', { text: title }), sub ? el('p', { text: sub }) : null]), actions ? el('div', { class: 'page-actions' }, actions) : null]);
  }
  function loading() { return el('div', { class: 'empty' }, el('div', { class: 'spinner', style: 'color:var(--turq)' })); }
  function errorBox(e, retry) {
    return el('div', { class: 'card panel' }, el('div', { class: 'alert alert-danger' }, [icon('alert', 18), el('div', null, [el('div', { text: e.message }), retry ? el('button', { class: 'btn btn-secondary btn-sm', style: 'margin-top:10px', onclick: retry }, 'إعادة المحاولة') : null])]));
  }
  function download(name, text, mime) {
    var blob = new Blob(['﻿' + text], { type: mime || 'text/csv;charset=utf-8' });
    var a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function csvCell(v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }

  // ───────────── auth ─────────────
  function renderLogin(message) {
    Charts.destroyAll();
    stopLive();
    clear(app);
    var err = el('div', { class: 'alert alert-danger', role: 'alert', hidden: !message }, message ? [icon('alert', 18), el('span', { text: message })] : null);
    var user = el('input', { class: 'input', id: 'username', autocomplete: 'username', required: true, dir: 'ltr' });
    var pass = el('input', { class: 'input', id: 'password', type: 'password', autocomplete: 'current-password', required: true, dir: 'ltr' });
    var btn = el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'تسجيل الدخول');
    var form = el('form', { class: 'login-form', novalidate: true }, [
      el('img', { src: '/assets/logo.png', alt: 'شعار أبو حذيفة للصرافة والتحويلات', width: 72, height: 72 }),
      el('div', null, [el('h2', { text: 'لوحة تحكم الإدارة' }), el('p', { class: 'muted', text: 'الدخول مخصص للمخوّلين فقط. كل العمليات تُسجّل.' })]),
      err,
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'username', text: 'اسم المستخدم' }), user]),
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'password', text: 'كلمة المرور' }), pass]),
      btn,
      S.demo || (window.APP_CONFIG && APP_CONFIG.demo) ? el('div', { class: 'alert alert-warning' }, [icon('info', 18), el('span', { text: 'نسخة تجريبية: owner أو manager أو analyst — كلمة المرور Demo-Pass-2026' })]) : null,
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      err.hidden = true;
      UI.setBusy(btn, true, 'جارٍ الدخول…');
      UI.api('/api/admin/login', { method: 'POST', body: { username: user.value.trim(), password: pass.value } })
        .then(function (r) { S.csrf = r.csrf; S.me = r.user; pass.value = ''; return start(); })
        .catch(function (e2) { clear(err); err.appendChild(icon('alert', 18)); err.appendChild(el('span', { text: e2.message })); err.hidden = false; UI.setBusy(btn, false); });
    });
    app.appendChild(el('div', { class: 'login-page' }, [
      el('div', { class: 'login-form-wrap' }, form),
      el('div', { class: 'login-art' }, [
        el('div', { class: 'brand' }, [el('img', { src: '/assets/logo.png', alt: '', width: 44, height: 44 }), el('div', null, [el('strong', { text: 'أبو حذيفة للصرافة والتحويلات', style: 'display:block' }), el('span', { text: 'ABU HUDHAIFA EXCHANGE & REMITTANCES', style: 'font-size:11px;opacity:.7;letter-spacing:.06em' })])]),
        el('div', null, [
          el('h1', { text: 'استمع إلى فريقك، وقرّر بناءً على بيانات حقيقية.' }),
          el('p', { text: 'تحليلات رضا الموظفين، والتحديات، والتغذية، والترشيحات الإيجابية، وتوصيات عملية مدعومة بالأدلة.' }),
          el('div', { class: 'login-feats' }, [
            el('div', null, [icon('shield', 18), 'صلاحيات حسب الدور وسجل تدقيق لكل عملية']),
            el('div', null, [icon('chart', 18), 'تحليلات لحظية ونسب مشاركة مباشرة']),
            el('div', null, [icon('sparkles', 18), 'توصيات ذكية لا تخترع ما لم يقله الموظفون']),
          ]),
        ]),
        el('span', { style: 'font-size:12px;opacity:.6', text: 'نظام داخلي — جميع البيانات سرية' }),
      ]),
    ]));
    user.focus();
  }

  function start() {
    return api('/surveys').then(function (r) {
      S.surveys = r.items;
      var saved = Number(localStorage.getItem('hs_survey'));
      var open = S.surveys.filter(function (s) { return s.status === 'open'; })[0];
      S.surveyId = (S.surveys.some(function (s) { return s.id === saved; }) ? saved : (open || S.surveys[0] || {}).id) || null;
      renderShell();
      route();
      startLive();
    });
  }

  // ───────────── shell ─────────────
  var NAV = [
    { group: 'النتائج' },
    { id: 'overview', label: 'نظرة عامة', icon: 'home', perm: 'view_analytics' },
    { id: 'analytics', label: 'التحليلات والإحصائيات', icon: 'chart', perm: 'view_analytics' },
    { id: 'responses', label: 'إجابات الموظفين', icon: 'table', perm: 'view_responses' },
    { id: 'nominations', label: 'العلاقات الإيجابية', icon: 'heart', perm: 'view_analytics' },
    { id: 'food', label: 'تحليل التغذية', icon: 'food', perm: 'view_analytics' },
    { id: 'challenges', label: 'التحديات والملاحظات', icon: 'alert', perm: 'view_analytics' },
    { id: 'insights', label: 'التوصيات الذكية', icon: 'sparkles', perm: 'view_analytics' },
    { group: 'الإدارة' },
    { id: 'manage', label: 'إدارة الاستبيانات', icon: 'edit', perm: 'manage_survey' },
    { id: 'employees', label: 'الموظفون والأقسام', icon: 'users', perm: 'manage_employees' },
    { id: 'admins', label: 'المستخدمون والصلاحيات', icon: 'key', perm: 'manage_admins' },
    { id: 'logs', label: 'سجل العمليات', icon: 'log', perm: 'view_logs' },
    { id: 'settings', label: 'الإعدادات والنسخ الاحتياطي', icon: 'settings', perm: 'manage_settings' },
  ];

  var shell = {};
  function renderShell() {
    clear(app);
    var nav = el('nav', { class: 'sidebar', 'aria-label': 'التنقل الرئيسي' }, [
      el('div', { class: 'side-brand' }, [el('img', { src: '/assets/logo.png', alt: '', width: 44, height: 44 }), el('div', null, [el('strong', { text: 'أبو حذيفة للصرافة' }), el('span', { text: 'استبيان رضا الموظفين' })])]),
    ]);
    NAV.forEach(function (n) {
      if (n.group) { nav.appendChild(el('div', { class: 'nav-group', text: n.group })); return; }
      if (!can(n.perm)) return;
      nav.appendChild(el('a', { class: 'nav-item', href: '#/' + n.id, dataset: { route: n.id } }, [icon(n.icon, 18), el('span', { text: n.label })]));
    });
    var themeBtn = el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تبديل الوضع الداكن/الفاتح', 'aria-label': 'تبديل الوضع الداكن' }, icon(document.documentElement.getAttribute('data-theme') === 'dark' ? 'sun' : 'moon', 18));
    themeBtn.addEventListener('click', function () {
      var t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', t);
      try { localStorage.setItem('hs_theme', t); } catch (e) { /* ignore */ }
      clear(themeBtn); themeBtn.appendChild(icon(t === 'dark' ? 'sun' : 'moon', 18));
      Charts.retheme();
    });
    nav.appendChild(el('div', { class: 'side-foot' }, [
      el('span', { class: 'avatar', text: initials(S.me.full_name) }),
      el('div', { class: 'who' }, [el('strong', { text: S.me.full_name }), el('span', { text: S.me.role_label })]),
      themeBtn,
      el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تسجيل الخروج', 'aria-label': 'تسجيل الخروج', onclick: logout }, icon('logout', 18)),
    ]));

    var select = el('select', { class: 'select input-sm survey-select', 'aria-label': 'اختيار الاستبيان' });
    fillSurveySelect(select);
    select.addEventListener('change', function () { S.surveyId = Number(select.value); localStorage.setItem('hs_survey', S.surveyId); startLive(); route(); });
    var live = el('span', { class: 'live off' }, [el('span', { class: 'pulse' }), el('span', { class: 'txt num', text: '—' })]);
    var menuBtn = el('button', { class: 'btn btn-ghost btn-icon mobile-menu', 'aria-label': 'القائمة', onclick: function () { nav.classList.toggle('open'); } }, icon('menu', 20));
    var title = el('div', { class: 'page-title' });
    var top = el('header', { class: 'topbar' }, [menuBtn, title, el('span', { class: 'spacer' }), S.demo ? el('span', { class: 'badge demo-pill', text: 'بيانات تجريبية' }) : null, live, select]);
    var page = el('main', { class: 'page', id: 'page', tabindex: '-1' });
    app.appendChild(el('div', { class: 'shell' }, [nav, el('div', { class: 'content' }, [top, page])]));
    shell = { nav: nav, select: select, live: live, page: page, title: title };
  }
  function fillSurveySelect(select) {
    clear(select);
    if (!S.surveys.length) select.appendChild(el('option', { value: '', text: 'لا توجد استبيانات' }));
    S.surveys.forEach(function (s) {
      select.appendChild(el('option', { value: String(s.id), text: s.title + ' — نسخة ' + s.version + ' (' + STATUS[s.status][0] + ')' }));
    });
    if (S.surveyId) select.value = String(S.surveyId);
  }
  function refreshSurveys() {
    return api('/surveys').then(function (r) { S.surveys = r.items; if (!currentSurvey()) S.surveyId = (S.surveys[0] || {}).id || null; fillSurveySelect(shell.select); });
  }

  function logout() {
    api('/logout', { method: 'POST', body: {} }).catch(function () {}).then(function () { S.me = null; S.analytics = {}; renderLogin(); location.hash = ''; });
  }

  // ───────────── live participation ─────────────
  function stopLive() { if (S.liveTimer) clearInterval(S.liveTimer); S.liveTimer = null; }
  function startLive() {
    stopLive();
    if (!S.surveyId) return;
    var tick = function () {
      if (!S.me || !S.surveyId) return;
      api('/surveys/' + S.surveyId + '/live').then(function (l) {
        var changed = S.live && S.live.surveyId === S.surveyId && S.live.participants !== l.participants;
        S.live = Object.assign({ surveyId: S.surveyId }, l);
        shell.live.classList.toggle('off', l.status !== 'open');
        shell.live.querySelector('.txt').textContent = (l.status === 'open' ? 'مباشر · ' : '') + l.participants + ' / ' + l.employees + ' مشارك (' + fmt(l.rate, 1) + '٪)';
        if (changed) {
          delete S.analytics[S.surveyId];
          if (S.route === 'overview') { UI.toast('وصلت مشاركة جديدة — تم تحديث النتائج.', 'success'); route(); }
        }
      }).catch(function () { /* transient */ });
    };
    tick();
    S.liveTimer = setInterval(tick, 15000);
  }

  // ───────────── routing ─────────────
  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    var parts = h.split('?');
    var params = {};
    (parts[1] || '').split('&').forEach(function (kv) { if (!kv) return; var p = kv.split('='); params[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ''); });
    return { route: parts[0] || 'overview', params: params };
  }
  function go(routeName, params) {
    var q = params ? Object.keys(params).filter(function (k) { return params[k] != null && params[k] !== ''; }).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&') : '';
    var target = '#/' + routeName + (q ? '?' + q : '');
    if (location.hash === target) route(); else location.hash = target;
  }
  window.addEventListener('hashchange', function () { if (S.me) route(); });

  var PAGES = {};
  function route() {
    var p = parseHash();
    var def = NAV.filter(function (n) { return n.id === p.route; })[0];
    if (!def || !can(def.perm)) { p.route = 'overview'; def = NAV[1]; }
    S.route = p.route; S.params = p.params;
    shell.nav.classList.remove('open');
    shell.nav.querySelectorAll('.nav-item').forEach(function (a) { a.classList.toggle('active', a.dataset.route === p.route); });
    shell.title.textContent = def.label;
    document.title = def.label + ' — لوحة التحكم';
    Charts.destroyAll();
    clear(shell.page);
    shell.page.appendChild(loading());
    var needsSurvey = ['overview', 'analytics', 'responses', 'nominations', 'food', 'challenges', 'insights'].indexOf(p.route) !== -1;
    if (needsSurvey && !S.surveyId) {
      clear(shell.page);
      shell.page.appendChild(el('div', { class: 'card panel' }, emptyState('لا يوجد استبيان بعد', can('manage_survey') ? 'أنشئ الاستبيان الأول من صفحة إدارة الاستبيانات.' : 'اطلب من مدير النظام إنشاء استبيان.', 'file')));
      return;
    }
    try { PAGES[p.route](shell.page, p.params); } catch (e) { clear(shell.page); shell.page.appendChild(errorBox(e)); console.error(e); }
  }

  function getAnalytics(force) {
    var id = S.surveyId;
    if (!force && S.analytics[id]) return Promise.resolve(S.analytics[id]);
    return api('/surveys/' + id + '/analytics').then(function (a) { S.analytics[id] = a; return a; });
  }
  function withAnalytics(page, fn) {
    getAnalytics().then(function (a) {
      clear(page);
      fn(a);
    }).catch(function (e) { clear(page); page.appendChild(errorBox(e, route)); });
  }
  function noData(a) {
    return a.totals.responses === 0;
  }
  function noDataPanel() {
    return el('div', { class: 'card panel' }, emptyState('لا توجد إجابات بعد', 'ستظهر التحليلات هنا فور وصول أول مشاركة. عدد المشاركين يتحدّث لحظياً في الشريط العلوي.', 'clock'));
  }
  function exportActions() {
    var out = [];
    if (can('export')) {
      out.push(el('a', { class: 'btn btn-secondary btn-sm', href: '/api/admin/surveys/' + S.surveyId + '/export.xlsx' }, [icon('download', 16), 'تصدير Excel']));
    }
    out.push(el('a', { class: 'btn btn-secondary btn-sm', href: '/admin/report.html?survey=' + S.surveyId, target: '_blank', rel: 'noopener' }, [icon('printer', 16), 'تقرير PDF']));
    return out;
  }

  // ───────────── overview ─────────────
  PAGES.overview = function (page) {
    withAnalytics(page, function (a) {
      var s = currentSurvey();
      page.appendChild(pageHead(s.title, 'النسخة ' + s.version + ' · ' + STATUS[s.status][0] + (s.ends_at ? ' · يغلق ' + fmtDate(s.ends_at) : '') + (a.survey.identity_mode === 'anonymous' ? ' · مجهول الهوية' : ' · سري'), exportActions()));
      var c = a.cards;
      page.appendChild(el('div', { class: 'kpis' }, [
        kpi('إجمالي الموظفين', 'users', fmt(a.totals.employees), null, 'الموظفون النشطون في النظام'),
        kpi('أكملوا الاستبيان', 'check', fmt(a.totals.participants), null, 'المتبقون: ' + fmt(Math.max(0, a.totals.employees - a.totals.participants))),
        kpi('نسبة المشاركة', 'chart', fmt(a.totals.participation_rate, 1), '٪', null, a.totals.participation_rate, a.totals.participation_rate >= 60 ? 'good' : a.totals.participation_rate >= 40 ? 'mid' : 'low'),
        kpi('متوسط الرضا الوظيفي', 'smile', c.satisfaction && c.satisfaction.avg != null ? fmt(c.satisfaction.avg, 2) : '—', '/ 5', c.satisfaction && c.satisfaction.n ? 'من ' + c.satisfaction.n + ' إجابة' : 'لا توجد بيانات', c.satisfaction ? c.satisfaction.score_pct : null, levelClass(c.satisfaction && c.satisfaction.avg)),
        kpi('تقييم بيئة العمل', 'building', c.environment && c.environment.avg != null ? fmt(c.environment.avg, 2) : '—', '/ 5', 'متوسط محور بيئة العمل', c.environment ? c.environment.score_pct : null, levelClass(c.environment && c.environment.avg)),
        kpi('الرضا عن التغذية', 'food', c.food.avg != null ? fmt(c.food.avg, 2) : '—', '/ 5', 'الجودة والكمية والتوقيت والتنوع', c.food.score_pct, levelClass(c.food.avg)),
        kpi('المقترحات الواردة', 'idea', fmt(c.suggestions), null, 'إجابات مفتوحة تتضمن مقترحات'),
        kpi('المشكلات والتحديات', 'alert', fmt(c.problems), null, fmt(c.problems_detail.text_answers) + ' نصية · ' + fmt(c.problems_detail.category_selections) + ' تصنيف'),
      ]));
      if (noData(a)) { page.appendChild(noDataPanel()); return; }
      var grid = el('div', { class: 'grid grid-2' });
      page.appendChild(grid);
      var d1 = chartBox();
      grid.appendChild(panel('توزيع الرضا العام', 'سؤال: ' + (a.satisfaction_distribution ? a.satisfaction_distribution.text : ''), el('div', null, [d1.box, clickHint()])));
      var d2 = chartBox();
      grid.appendChild(panel('مقارنة محاور الاستبيان', 'متوسط كل محور من 5 (الأسئلة العكسية معكوسة)', el('div', null, [d2.box, clickHint()])));
      drawSatisfactionDist(d1.canvas, a);
      drawSections(d2.canvas, a);

      // departments
      var deps = a.departments;
      var tbl = el('table', { class: 'table' }, [el('thead', null, el('tr', null, [el('th', { text: 'القسم / الفرع' }), el('th', { text: 'الإجابات' }), el('th', { text: 'الرضا الوظيفي' }), el('th', { text: 'بيئة العمل' })]))]);
      var tb = el('tbody');
      deps.forEach(function (d) {
        tb.appendChild(el('tr', { class: 'clickable', onclick: function () { go('responses', { department: d.id }); } }, [
          el('td', null, [el('strong', { text: d.name, style: 'font-weight:500' }), el('span', { class: 'subtle', text: d.kind === 'branch' ? '  · فرع' : '  · قسم' })]),
          el('td', { class: 'num', text: String(d.n) }),
          el('td', null, d.hidden ? el('span', { class: 'subtle', text: 'مخفي (أقل من ' + a.min_group_size + ')' }) : scoreCell(d.satisfaction_avg)),
          el('td', null, d.hidden ? el('span', { class: 'subtle', text: '—' }) : scoreCell(d.environment_avg)),
        ]));
      });
      tbl.appendChild(tb);
      grid.appendChild(panel('النتائج حسب الأقسام والفروع', 'لحماية الخصوصية تُخفى متوسطات المجموعات التي تقل عن ' + a.min_group_size + ' إجابات', deps.length ? el('div', { class: 'table-wrap' }, tbl) : emptyState('لا توجد بيانات أقسام'), {}));

      var tl = chartBox('short');
      grid.appendChild(panel('المشاركات حسب اليوم', 'عدد الإجابات المستلمة يومياً', a.timeline.length ? tl.box : emptyState('لا توجد بيانات')));
      if (a.timeline.length) Charts.bar(tl.canvas, { labels: a.timeline.map(function (t) { return fmtDate(t.day); }), values: a.timeline.map(function (t) { return t.count; }), tooltip: function (ctx) { return ctx.parsed.y + ' مشاركة'; } });
    });
  };

  function drawSatisfactionDist(canvas, a) {
    var d = a.satisfaction_distribution;
    if (!d) return;
    Charts.bar(canvas, {
      labels: d.labels.map(function (l, i) { return (i + 1) + ' · ' + l; }),
      values: d.distribution,
      colorFn: function (c) { return c.diverging; },
      tooltip: function (ctx) { var n = d.n || 1; return ctx.parsed.y + ' موظف (' + fmt(ctx.parsed.y / n * 100, 1) + '٪)'; },
      onClick: function (i) { go('responses', { satisfaction: String(i + 1) }); },
    });
  }
  function drawSections(canvas, a) {
    var secs = a.sections.filter(function (s) { return s.avg != null; });
    Charts.bar(canvas, {
      horizontal: true, labels: secs.map(function (s) { return s.title; }), values: secs.map(function (s) { return s.avg; }),
      max: 5, precision: 1, stepSize: 1, tipFormat: function (v) { return fmt(v, 2); },
      tooltip: function (ctx) { return 'المتوسط ' + fmt(ctx.parsed.x, 2) + ' من 5 · ' + secs[ctx.dataIndex].n + ' إجابة'; },
      onClick: function (i) { go('analytics', { focus: secs[i].key }); },
    });
  }

  // ───────────── analytics ─────────────
  PAGES.analytics = function (page, params) {
    withAnalytics(page, function (a) {
      page.appendChild(pageHead('التحليلات والإحصائيات', 'رسوم تفاعلية — انقر على أي عمود للانتقال إلى الإجابات المرتبطة به.', exportActions()));
      if (noData(a)) { page.appendChild(noDataPanel()); return; }
      var grid = el('div', { class: 'grid grid-2' });
      page.appendChild(grid);
      function add(title, sub, draw, cls, span) {
        var cb = chartBox(cls);
        grid.appendChild(panel(title, sub, el('div', null, [cb.box, clickHint()]), { span: span }));
        draw(cb.canvas);
      }
      add('1. توزيع مستويات الرضا الوظيفي', 'عدد الموظفين في كل مستوى (سؤال الرضا العام)', function (c) { drawSatisfactionDist(c, a); });
      add('2. مقارنة تقييم محاور الاستبيان', 'متوسط كل محور من 5', function (c) { drawSections(c, a); });
      add('3. مستوى الرضا عن بيئة العمل', 'متوسط كل جانب من 5', function (c) { ratingBars(c, a.environment); }, 'tall');
      add('4. تقييم العلاقات والتعاون', 'متوسط كل عبارة من 5 (صعوبة التواصل معكوسة)', function (c) { ratingBars(c, a.relations); }, 'tall');
      add('5. توزيع خيارات التغذية المفضلة', 'عدد المؤيدين لكل بديل', function (c) {
        optionBars(c, a.food.choices, function (i) { go('responses', { qkey: a.food.choices.question.key, qvalue: a.food.choices.items[i].value }); }, true);
      });
      add('6. أكثر التحديات تكراراً', 'تصنيف المشكلات كما حدده الموظفون', function (c) {
        var cats = a.challenges.categories;
        optionBars(c, cats, function (i) { go('responses', { qkey: cats.question.key, qvalue: cats.items[i].value }); });
      });
      add('7. المجالات التدريبية المطلوبة', 'عدد الموظفين الراغبين في كل مجال', function (c) {
        var t = a.training_areas;
        optionBars(c, t, function (i) { go('responses', { qkey: t.question.key, qvalue: t.items[i].value }); });
      });
      add('8. توزيع المقترحات حسب التصنيف', 'موضوعات مستخرجة آلياً من نصوص المقترحات (عدد المشاركين)', function (c) {
        var th = a.suggestions.themes;
        if (!th.length) { c.parentNode.replaceWith(emptyState('لا توجد مقترحات مصنفة بعد')); return; }
        Charts.bar(c, { horizontal: true, labels: th.map(function (t) { return t.label; }), values: th.map(function (t) { return t.respondents; }),
          tooltip: function (ctx) { return ctx.parsed.x + ' مشارك (' + th[ctx.dataIndex].pct + '٪)'; },
          onClick: function (i) { go('responses', { theme: th[i].key }); } });
      }, 'tall');

      // per-question detail for every rated section
      a.sections.filter(function (s) { return s.questions.length; }).forEach(function (s) {
        var rows = el('tbody');
        s.questions.forEach(function (q) {
          rows.appendChild(el('tr', null, [
            el('td', null, [q.text, q.reverse_scored ? el('span', { class: 'badge', style: 'margin-inline-start:6px', text: 'عكسي' }) : null]),
            el('td', { class: 'num', text: String(q.n) }),
            el('td', null, scoreCell(q.avg)),
            el('td', { class: 'num subtle', text: q.distribution.join(' · ') }),
          ]));
        });
        var p = panel('تفاصيل: ' + s.title, 'المتوسط العام ' + fmt(s.avg, 2) + ' · التوزيع من 1 إلى 5', el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, [el('th', { text: 'السؤال' }), el('th', { text: 'العدد' }), el('th', { text: 'المتوسط' }), el('th', { text: 'التوزيع 1→5' })])), rows])), { span: true });
        p.id = 'sec_' + s.key;
        grid.appendChild(p);
      });
      if (params.focus) { var f = document.getElementById('sec_' + params.focus); if (f) setTimeout(function () { f.scrollIntoView({ behavior: 'smooth', block: 'start' }); f.style.boxShadow = 'var(--ring)'; }, 300); }
    });
  };
  function ratingBars(canvas, qs) {
    var items = qs.filter(function (q) { return q.avg != null; });
    Charts.bar(canvas, {
      horizontal: true, labels: items.map(function (q) { return q.text; }), values: items.map(function (q) { return q.avg; }), max: 5, precision: 1, stepSize: 1, labelMax: 38,
      tipFormat: function (v) { return fmt(v, 1); },
      tooltip: function (ctx) { var q = items[ctx.dataIndex]; return 'المتوسط ' + fmt(q.avg, 2) + ' · ' + q.n + ' إجابة' + (q.reverse_scored ? ' (معكوس)' : ''); },
      onClick: function (i) { go('responses', { qkey: items[i].key, qvalue: '' , rated: items[i].key }); },
    });
  }
  function optionBars(canvas, oc, onClick, highlightLeader) {
    if (!oc || !oc.question || !oc.n) { canvas.parentNode.replaceWith(emptyState('لا توجد بيانات')); return; }
    var items = oc.items;
    var max = Math.max.apply(null, items.map(function (i) { return i.count; }));
    Charts.bar(canvas, {
      horizontal: true, labels: items.map(function (i) { return i.label; }), values: items.map(function (i) { return i.count; }),
      highlight: highlightLeader ? items.findIndex(function (i) { return i.count === max && max > 0; }) : -1,
      tooltip: function (ctx) { return ctx.parsed.x + ' (' + items[ctx.dataIndex].pct + '٪ من ' + oc.n + ')'; },
      onClick: onClick,
    });
  }

  // ───────────── responses ─────────────
  PAGES.responses = function (page, params) {
    Promise.all([getAnalytics(), api('/departments')]).then(function (res) {
      var a = res[0];
      var deps = res[1].items;
      clear(page);
      page.appendChild(pageHead('إجابات الموظفين', a.survey.identity_mode === 'anonymous' ? 'الاستبيان مجهول الهوية: تُعرض الإجابات بمعرّفات عشوائية.' : (can('view_identities') ? 'الأسماء ظاهرة وفق صلاحياتك. كل اطلاع على إجابة فردية يُسجّل.' : 'الأسماء مخفية وفق صلاحياتك (محلل).'), exportActions()));
      var f = Object.assign({ page: 1 }, params);
      if (f.rated) { delete f.qkey; delete f.qvalue; }
      var search = el('input', { class: 'input', placeholder: can('view_identities') ? 'بحث بالاسم أو الرقم الوظيفي أو المعرّف…' : 'بحث بالمعرّف…', value: f.q || '' });
      var dep = el('select', { class: 'select' }, [el('option', { value: '', text: 'كل الأقسام والفروع' })].concat(deps.map(function (d) { return el('option', { value: String(d.id), text: d.name }); })));
      dep.value = f.department || '';
      var sat = el('select', { class: 'select' }, [['', 'كل مستويات الرضا'], ['high', 'راضٍ (4–5)'], ['mid', 'محايد (3)'], ['low', 'غير راضٍ (1–2)'], ['5', '5 — راضٍ جداً'], ['4', '4 — راضٍ'], ['3', '3 — محايد'], ['2', '2 — غير راضٍ'], ['1', '1 — غير راضٍ تماماً']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      sat.value = f.satisfaction || '';
      var st = el('select', { class: 'select' }, [['', 'كل حالات المراجعة'], ['new', 'جديدة'], ['reviewed', 'تمت المراجعة'], ['follow_up', 'تحتاج متابعة']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      st.value = f.status || '';
      var from = el('input', { class: 'input', type: 'date', value: f.from || '', 'aria-label': 'من تاريخ' });
      var to = el('input', { class: 'input', type: 'date', value: f.to || '', 'aria-label': 'إلى تاريخ' });
      var chips = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;width:100%' });
      var filtersBar = el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), search]), dep, sat, st, el('span', { class: 'subtle', text: 'من' }), from, el('span', { class: 'subtle', text: 'إلى' }), to, chips]);
      page.appendChild(filtersBar);
      var tableCard = el('div', { class: 'card' });
      page.appendChild(tableCard);

      function chipFor(label, keys) {
        return el('span', { class: 'filter-chip' }, [label, el('button', { 'aria-label': 'إزالة الفلتر', onclick: function () { keys.forEach(function (k) { delete f[k]; }); f.page = 1; load(); } }, icon('x', 14))]);
      }
      function load() {
        clear(chips);
        if (f.qkey && f.qvalue) chips.appendChild(chipFor('فلتر من الرسم البياني: ' + f.qvalue, ['qkey', 'qvalue']));
        if (f.theme) chips.appendChild(chipFor('موضوع: ' + f.theme, ['theme']));
        chips.hidden = !chips.childNodes.length;
        clear(tableCard); tableCard.appendChild(loading());
        var q = Object.keys(f).filter(function (k) { return f[k] !== '' && f[k] != null && k !== 'rated'; }).map(function (k) { return k + '=' + encodeURIComponent(f[k]); }).join('&');
        api('/surveys/' + S.surveyId + '/responses?' + q).then(function (r) { drawTable(r); }).catch(function (e) { clear(tableCard); tableCard.appendChild(errorBox(e, load)); });
      }
      function drawTable(r) {
        clear(tableCard);
        if (!r.items.length) { tableCard.appendChild(emptyState('لا توجد إجابات مطابقة', 'جرّب تعديل الفلاتر أو مسحها.', 'search')); return; }
        var tb = el('tbody');
        r.items.forEach(function (it) {
          tb.appendChild(el('tr', { class: 'clickable', tabindex: '0', onclick: function () { openResponse(it.id, load); }, onkeydown: function (e) { if (e.key === 'Enter') openResponse(it.id, load); } }, [
            el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar' }, it.identity_visible ? initials(it.display_name) : icon('eye', 14)), el('div', null, [el('span', { text: it.display_name }), el('small', { text: it.employee_number || ('#' + it.public_id.slice(0, 8).toUpperCase()) })])])),
            el('td', { text: it.department || '—' }),
            el('td', { class: 'num', text: fmtDate(it.submitted_at, true) }),
            el('td', null, it.overall ? scoreCell(it.overall) : el('span', { class: 'subtle', text: '—' })),
            el('td', null, scoreCell(it.environment_avg)),
            el('td', { text: it.food_choice || '—' }),
            el('td', null, badge(REVIEW, it.review_status)),
          ]));
        });
        tableCard.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الموظف', 'القسم / الفرع', 'تاريخ المشاركة', 'الرضا العام', 'بيئة العمل', 'خيار التغذية', 'حالة المراجعة'].map(function (h) { return el('th', { text: h }); }))), tb])));
        tableCard.appendChild(el('div', { class: 'pager' }, [
          el('span', { text: 'عرض ' + r.items.length + ' من ' + r.total + ' إجابة' }),
          el('div', { style: 'display:flex;gap:6px;align-items:center' }, [
            el('button', { class: 'btn btn-secondary btn-sm', disabled: r.page <= 1, onclick: function () { f.page = r.page - 1; load(); } }, [icon('chevronRight', 16), 'السابق']),
            el('span', { class: 'num', text: r.page + ' / ' + r.pages }),
            el('button', { class: 'btn btn-secondary btn-sm', disabled: r.page >= r.pages, onclick: function () { f.page = r.page + 1; load(); } }, ['التالي', icon('chevronLeft', 16)]),
          ]),
        ]));
      }
      var reload = UI.debounce(function () { f.page = 1; load(); }, 300);
      search.addEventListener('input', function () { f.q = search.value.trim(); reload(); });
      [[dep, 'department'], [sat, 'satisfaction'], [st, 'status'], [from, 'from'], [to, 'to']].forEach(function (p) { p[0].addEventListener('change', function () { f[p[1]] = p[0].value; f.page = 1; load(); }); });
      load();
    }).catch(function (e) { clear(page); page.appendChild(errorBox(e, route)); });
  };

  function openResponse(id, onChange) {
    var backdrop = el('div', { class: 'drawer-backdrop' });
    var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'تفاصيل الإجابة' }, loading());
    function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    backdrop.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);
    api('/responses/' + id).then(function (d) {
      clear(drawer);
      drawer.appendChild(el('div', { class: 'drawer-head' }, [
        el('span', { class: 'avatar' }, d.identity_visible ? initials(d.display_name) : icon('eye', 18)),
        el('div', { style: 'flex:1;min-width:0' }, [el('h3', { text: d.display_name }), el('div', { class: 'meta' }, [
          d.employee_number ? el('span', { text: d.employee_number }) : null, el('span', { text: d.department || '—' }), d.job_title ? el('span', { text: d.job_title }) : null,
          el('span', { text: fmtDate(d.submitted_at, true) }),
        ])]),
        el('a', { class: 'btn btn-ghost btn-icon btn-sm', href: '/admin/report.html?response=' + d.id, target: '_blank', rel: 'noopener', title: 'طباعة / PDF' }, icon('printer', 18)),
        el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18)),
      ]));
      var body = el('div', { class: 'drawer-body' });
      var tabs = el('div', { class: 'drawer-tabs' });
      var all = el('button', { class: 'tab active', text: 'كل المحاور' });
      tabs.appendChild(all);
      var blocks = [];
      d.sections.forEach(function (s) {
        if (!s.answers.length) return;
        var block = el('section', { class: 'card answer-section' }, [el('h4', null, [icon(s.icon || 'list', 18), s.title, s.avg != null ? el('span', { class: 'badge badge-info', text: 'المتوسط ' + fmt(s.avg, 1) }) : null])]);
        s.answers.forEach(function (a) {
          var long = a.answer.long || a.type === 'textarea';
          var val = a.type === 'rating'
            ? el('span', { class: 'rating-pill' }, [el('span', { class: 'dots' }, [1, 2, 3, 4, 5].map(function (n) { return el('i', { class: n <= a.answer.value ? 'on' : '' }); })), a.answer.display])
            : el('span', { text: a.answer.display });
          block.appendChild(el('div', { class: 'qa' + (long ? ' long' : '') }, [el('div', { class: 'q', text: a.text }), el('div', { class: 'a' }, val)]));
        });
        blocks.push({ key: s.key, node: block });
        body.appendChild(block);
        var t = el('button', { class: 'tab', text: s.title });
        t.addEventListener('click', function () { tabs.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); }); t.classList.add('active'); blocks.forEach(function (b) { b.node.hidden = b.node !== block; }); body.scrollTop = 0; });
        tabs.appendChild(t);
      });
      all.addEventListener('click', function () { tabs.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); }); all.classList.add('active'); blocks.forEach(function (b) { b.node.hidden = false; }); });
      if (can('review_responses')) {
        var sel = el('select', { class: 'select input-sm', style: 'max-width:220px' }, Object.keys(REVIEW).map(function (k) { return el('option', { value: k, text: REVIEW[k][0] }); }));
        sel.value = d.review_status;
        var note = el('textarea', { class: 'textarea', style: 'min-height:70px', placeholder: 'ملاحظة داخلية للمتابعة (اختياري)', maxlength: 2000 });
        note.value = d.review_note || '';
        var save = el('button', { class: 'btn btn-primary btn-sm' }, 'حفظ المراجعة');
        save.addEventListener('click', function () {
          UI.setBusy(save, true);
          api('/responses/' + d.id, { method: 'PATCH', body: { review_status: sel.value, review_note: note.value } })
            .then(function () { UI.toast('تم حفظ حالة المراجعة.', 'success'); if (onChange) onChange(); })
            .catch(function (e) { UI.toast(e.message, 'error'); })
            .then(function () { UI.setBusy(save, false); });
        });
        body.insertBefore(el('section', { class: 'card review-box' }, [el('strong', { text: 'حالة المراجعة' }), el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [sel, save]), note]), body.firstChild);
      }
      drawer.appendChild(tabs);
      drawer.appendChild(body);
    }).catch(function (e) { clear(drawer); drawer.appendChild(errorBox(e)); });
  }

  // ───────────── nominations ─────────────
  PAGES.nominations = function (page) {
    withAnalytics(page, function (a) {
      page.appendChild(pageHead('تحليل العلاقات الإيجابية', 'ترشيحات الزملاء الأكثر تعاوناً وتأثيراً إيجابياً.'));
      page.appendChild(el('div', { class: 'alert alert-info', style: 'margin-bottom:14px' }, [icon('heart', 18), el('span', { text: 'هذه مؤشرات إيجابية على التعاون والتقدير بين الزملاء، وليست حكماً نهائياً على أداء أي موظف، ولا يجوز استخدامها أساساً تلقائياً للمكافأة أو العقوبة. هوية من رشّح لا تظهر هنا.' })]));
      if (noData(a)) { page.appendChild(noDataPanel()); return; }
      var grid = el('div', { class: 'grid grid-2' });
      page.appendChild(grid);
      a.nominations.forEach(function (n) {
        var list = el('div', { class: 'rank-list' });
        var max = n.ranking.length ? n.ranking[0].count : 1;
        n.ranking.slice(0, 15).forEach(function (r) {
          var item = el('div', { class: 'rank-item' + (r.rank === 1 ? ' top' : '') }, [
            el('span', { class: 'rank', text: String(r.rank) }),
            el('div', { class: 'name' }, [el('strong', { text: r.name }), el('span', { text: r.department || '—' })]),
            el('div', { class: 'stats' }, [el('strong', { text: String(r.count) }), el('span', { text: fmt(r.pct_of_participants, 1) + '٪ من المشاركين' })]),
            el('div', { class: 'bar' }, el('span', { style: 'width:' + (r.count / max * 100) + '%' })),
          ]);
          if (r.reasons.length) {
            var det = el('details', { class: 'reasons' }, [el('summary', { class: 'subtle', style: 'cursor:pointer', text: 'المبررات المكتوبة (' + r.reasons.length + ')' })].concat(r.reasons.map(function (t) { return el('blockquote', { text: t }); })));
            item.appendChild(det);
          }
          list.appendChild(item);
        });
        var sub = 'عدد الترشيحات ' + n.total_nominations + ' من ' + n.participants + ' مشارك · فضّل عدم الإجابة: ' + n.prefer_not + (n.unanswered ? ' · بلا إجابة: ' + n.unanswered : '');
        grid.appendChild(panel(n.label, sub, n.ranking.length ? list : emptyState('لا توجد ترشيحات بعد', null, 'heart')));
      });
    });
  };

  // ───────────── food ─────────────
  var FOOD_ICONS = { current: 'check', restaurant: 'store', kitchen: 'chef', allowance: 'wallet', menu: 'list', other: 'idea' };
  PAGES.food = function (page) {
    withAnalytics(page, function (a) {
      var f = a.food;
      page.appendChild(pageHead('تحليل التغذية', 'مقارنة البدائل المقترحة ومستوى الرضا عن الوجبات الحالية لدعم القرار الإداري.', exportActions()));
      if (noData(a) || !f.choices.n) { page.appendChild(noDataPanel()); return; }
      var d = f.decision;
      var msg;
      if (d.leader && d.leader.value === 'current') msg = 'أغلب المشاركين يفضّلون الاستمرار على النظام الحالي (' + d.leader.pct + '٪).';
      else if (d.leader && d.margin_pts != null && d.margin_pts < 10) msg = 'لا يوجد خيار متصدر بفارق واضح: «' + d.leader.label + '» (' + d.leader.pct + '٪) و«' + d.runner_up.label + '» (' + d.runner_up.pct + '٪). يُنصح بمفاضلة إضافية تشمل التكلفة.';
      else if (d.leader) msg = 'الخيار الأكثر تفضيلاً: «' + d.leader.label + '» بنسبة ' + d.leader.pct + '٪، بفارق ' + d.margin_pts + ' نقطة عن الخيار التالي.';
      page.appendChild(el('div', { class: 'card decision', style: 'margin-bottom:14px' }, [el('span', { class: 'icon-badge turq', style: 'width:44px;height:44px;border-radius:13px;display:grid;place-items:center;background:var(--turq);color:#fff' }, icon('sparkles', 20)), el('div', null, [
        el('strong', { text: 'خلاصة للقرار' }),
        el('p', { class: 'muted', style: 'margin-top:4px', text: msg + ' يرغب ' + d.want_change_pct + '٪ من المشاركين في تغيير النظام الحالي، مقابل ' + d.keep_current_pct + '٪ يؤيدون استمراره. متوسط الرضا عن الوجبات الحالية ' + fmt(f.avg, 2) + ' من 5.' }),
      ])]));
      var opts = el('div', { class: 'food-options', style: 'margin-bottom:14px' });
      f.choices.items.forEach(function (it) {
        var bc = f.by_choice.filter(function (b) { return b.value === it.value; })[0];
        var isLeader = d.leader && d.leader.value === it.value;
        opts.appendChild(el('button', { class: 'card food-opt' + (isLeader ? ' leader' : ''), style: 'text-align:right;cursor:pointer;font:inherit;color:inherit', onclick: function () { go('responses', { qkey: f.choices.question.key, qvalue: it.value }); } }, [
          isLeader ? el('span', { class: 'badge badge-info leader-tag', text: 'الأكثر تفضيلاً' }) : null,
          el('div', { class: 'top' }, [el('span', { class: 'icon-badge' }, icon(FOOD_ICONS[it.value] || 'list', 18)), el('h4', { text: it.label })]),
          el('div', { class: 'big' }, [fmt(it.pct, 1), el('small', { text: '٪' })]),
          el('div', { class: 'sub', text: it.count + ' مؤيد' + (bc && bc.quality_avg != null ? ' · رضاهم عن الجودة الحالية ' + fmt(bc.quality_avg, 1) : '') }),
          el('div', { class: 'meter' }, el('span', { style: 'width:' + it.pct + '%' })),
        ]));
      });
      page.appendChild(opts);
      var grid = el('div', { class: 'grid grid-2' });
      page.appendChild(grid);
      var c1 = chartBox();
      grid.appendChild(panel('الرضا عن الوجبات الحالية', 'متوسط كل جانب من 5', c1.box));
      ratingBars(c1.canvas, f.ratings);
      var c2 = chartBox();
      grid.appendChild(panel('عدد الوجبات المفضّل', f.meals_count.question ? f.meals_count.question.text : '', f.meals_count.n ? c2.box : emptyState('لا توجد بيانات')));
      if (f.meals_count.n) optionBars(c2.canvas, f.meals_count, function (i) { go('responses', { qkey: f.meals_count.question.key, qvalue: f.meals_count.items[i].value }); });

      var filter = el('select', { class: 'select input-sm', style: 'width:auto' }, [el('option', { value: '', text: 'كل الخيارات' })].concat(f.choices.items.map(function (i) { return el('option', { value: i.value, text: i.label }); })));
      var list = el('div', { class: 'quote-list scroll-list' });
      function drawNotes() {
        clear(list);
        var notes = f.notes.filter(function (n) { return !filter.value || n.choice === filter.value; });
        if (!notes.length) { list.appendChild(emptyState('لا توجد ملاحظات', null, 'message')); return; }
        notes.forEach(function (n) { list.appendChild(el('div', { class: 'quote' }, [n.text, el('small', { text: n.question + (n.choice_label ? ' · يفضّل: ' + n.choice_label : '') })])); });
      }
      filter.addEventListener('change', drawNotes);
      drawNotes();
      grid.appendChild(panel('ملاحظات ومقترحات التغذية', f.notes.length + ' ملاحظة (النص الأصلي كما كتبه الموظفون)', list, { span: true, action: filter }));
    });
  };

  // ───────────── challenges ─────────────
  PAGES.challenges = function (page) {
    withAnalytics(page, function (a) {
      var ch = a.challenges;
      page.appendChild(pageHead('التحديات والملاحظات', 'تصنيف تلقائي للمشكلات المتكررة من الإجابات المفتوحة مع الاحتفاظ بالنص الأصلي.', exportActions()));
      if (noData(a)) { page.appendChild(noDataPanel()); return; }
      var grid = el('div', { class: 'grid grid-2' });
      page.appendChild(grid);
      var c = chartBox();
      grid.appendChild(panel('تصنيف المشكلات (اختيار الموظفين)', 'عدد من اختار كل تصنيف', el('div', null, [c.box, clickHint()])));
      optionBars(c.canvas, ch.categories, function (i) { go('responses', { qkey: ch.categories.question.key, qvalue: ch.categories.items[i].value }); });
      grid.appendChild(panel('ملخص التحليل النصي', 'طريقة التصنيف: قاموس كلمات مفتاحية عربية بعد توحيد الكتابة', el('dl', { class: 'kv' }, [
        el('dt', { text: 'إجابات نصية ذات محتوى' }), el('dd', { class: 'num', text: String(ch.text_answers) }),
        el('dt', { text: 'موضوعات مكتشفة' }), el('dd', { class: 'num', text: String(ch.themes.length) }),
        el('dt', { text: 'إجابات غير مصنفة' }), el('dd', { class: 'num', text: String(ch.unclassified) + ' (تظهر كاملة في صفحة الإجابات)' }),
        el('dt', { text: 'الأولوية' }), el('dd', { text: 'عالية: ≥30٪ من المشاركين، أو ≥15٪ مع تقييم مرتبط أقل من 3. متوسطة: ≥10٪.' }),
      ])));
      var themesCard = el('section', { class: 'card span-2' }, [el('div', { class: 'panel-head', style: 'padding:20px 20px 6px' }, [el('div', null, [el('h3', { text: 'المشكلات المتكررة' }), el('p', { text: 'مرتبة حسب نسبة انتشارها بين المشاركين' })])])]);
      if (!ch.themes.length) themesCard.appendChild(emptyState('لم تُرصد موضوعات متكررة', 'قد تكون الإجابات قليلة أو غير مصنفة.', 'check'));
      ch.themes.forEach(function (t) {
        themesCard.appendChild(el('div', { class: 'theme-row' }, [
          el('div', null, [
            el('h4', null, [t.label, badge(PRIORITY, t.priority)]),
            el('div', { class: 'theme-meta' }, [el('span', { text: 'المحور المرتبط: ' + t.linked_section_title }), el('span', { text: 'عدد مرات الذكر: ' + t.mentions }),
              t.related_rating_avg != null ? el('span', { text: 'متوسط التقييمات المرتبطة: ' + fmt(t.related_rating_avg, 2) + ' / 5' }) : null]),
          ]),
          el('div', { class: 'theme-stat' }, [el('strong', { text: fmt(t.pct, 1) + '٪' }), el('span', { text: t.respondents + ' مشارك' })]),
          el('details', null, [el('summary', { text: 'أمثلة من تعليقات الموظفين (' + t.examples.length + ')' }), el('div', { class: 'quote-list' }, t.examples.map(function (e) { return el('div', { class: 'quote', text: e.text }); })),
            can('view_responses') ? el('button', { class: 'btn btn-ghost btn-sm', style: 'margin-top:8px', onclick: function () { go('responses', { theme: t.key }); } }, [icon('table', 15), 'عرض الإجابات المرتبطة']) : null]),
        ]));
      });
      grid.appendChild(themesCard);
    });
  };

  // ───────────── insights ─────────────
  PAGES.insights = function (page) {
    function load() {
      api('/surveys/' + S.surveyId + '/insights').then(function (r) { draw(r); }).catch(function (e) { clear(page); page.appendChild(errorBox(e, load)); });
    }
    function generate(source, btn) {
      UI.setBusy(btn, true, source === 'llm' ? 'جارٍ التحليل عبر الخدمة الخارجية…' : 'جارٍ التحليل…');
      api('/surveys/' + S.surveyId + '/insights', { method: 'POST', body: { source: source } })
        .then(function () { UI.toast('تم إنشاء التحليل.', 'success'); load(); })
        .catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(btn, false); });
    }
    function draw(r) {
      clear(page);
      var sel = r.llm && S.params.source === 'llm' ? 'llm' : 'rules';
      var actions = [];
      if (can('insights')) {
        var b1 = el('button', { class: 'btn btn-primary btn-sm' }, [icon('refresh', 16), 'تحديث التحليل المحلي']);
        b1.addEventListener('click', function () { generate('rules', b1); });
        actions.push(b1);
      }
      if (r.external.allowed) {
        var b2 = el('button', { class: 'btn btn-secondary btn-sm', disabled: !(r.external.enabled && r.external.configured), title: !r.external.configured ? 'لم يُضبط مفتاح الخدمة على الخادم' : !r.external.enabled ? 'غير مفعّل من الإعدادات' : '' }, [icon('sparkles', 16), 'تحليل معمّق (Claude)']);
        b2.addEventListener('click', function () {
          UI.confirm('إرسال بيانات مجمّعة لخدمة خارجية', 'سيتم إرسال الإحصائيات المجمّعة ونصوص الإجابات المفتوحة بعد حذف أسماء الموظفين إلى خدمة Anthropic. لن تُرسل الأسماء أو الأرقام الوظيفية أو الأقسام أو الترشيحات. متابعة؟', 'متابعة').then(function (ok) { if (ok) generate('llm', b2); });
        });
        actions.push(b2);
      }
      actions = actions.concat(exportActions());
      page.appendChild(pageHead('التوصيات الذكية', 'ملخص تنفيذي ونقاط قوة وضعف وتوصيات مرتبة حسب الأولوية — كل استنتاج مرفق بأدلته.', actions));
      if (r.llm) {
        var tabs = el('div', { style: 'display:flex;gap:6px;margin-bottom:14px' }, [
          el('button', { class: 'tab' + (sel === 'rules' ? ' active' : ''), onclick: function () { S.params.source = 'rules'; draw(r); } }, [icon('chart', 14), 'التحليل المحلي']),
          el('button', { class: 'tab' + (sel === 'llm' ? ' active' : ''), onclick: function () { S.params.source = 'llm'; draw(r); } }, [icon('sparkles', 14), 'التحليل المعمّق']),
        ]);
        page.appendChild(tabs);
      }
      var ins = r[sel];
      if (!ins) {
        page.appendChild(el('div', { class: 'card panel' }, emptyState('لم يُنشأ تحليل بعد', can('insights') ? 'اضغط «تحديث التحليل المحلي» لإنشاء التوصيات من الإجابات الحالية.' : 'اطلب من المدير إنشاء التحليل.', 'sparkles')));
        return;
      }
      renderInsights(page, ins, r);
    }
    load();
  };

  function renderInsights(page, ins, r) {
    var suff = ins.data_sufficiency || {};
    var stale = S.live && S.live.surveyId === S.surveyId && ins.response_count !== S.live.participants;
    if (suff.level && suff.level !== 'adequate') page.appendChild(el('div', { class: 'alert alert-warning', style: 'margin-bottom:12px' }, [icon('alert', 18), el('span', { text: suff.message })]));
    if (stale) page.appendChild(el('div', { class: 'alert alert-info', style: 'margin-bottom:12px' }, [icon('info', 18), el('span', { text: 'وصلت إجابات جديدة منذ إنشاء هذا التحليل (' + ins.response_count + ' إجابة وقت الإنشاء). حدّث التحليل لتضمينها.' })]));
    page.appendChild(el('section', { class: 'card ins-summary', style: 'margin-bottom:14px' }, [
      el('h3', null, [icon('sparkles', 20), 'الملخص التنفيذي']),
      el('ul', null, ins.executive_summary.map(function (t) { return el('li', { text: t }); })),
      el('div', { class: 'source', text: (ins.source === 'llm' ? 'تحليل معمّق بالذكاء الاصطناعي' + (ins.model ? ' (' + ins.model + ')' : '') : 'تحليل محلي مبني على القواعد') + ' · ' + fmtDate(ins.created_at || ins.generated_at, true) + (ins.created_by_name ? ' · ' + ins.created_by_name : '') + ' · ' + ins.response_count + ' إجابة' }),
    ]));
    var grid = el('div', { class: 'grid grid-2', style: 'margin-bottom:14px' });
    page.appendChild(grid);
    function list(items, cls, emptyText) {
      if (!items || !items.length) return el('p', { class: 'subtle', text: emptyText || 'لا توجد بيانات كافية.' });
      return el('div', { class: 'ins-list' }, items.map(function (i) { return el('div', { class: 'ins-item ' + (cls || '') }, [el('strong', { text: i.title }), el('span', { text: i.evidence || i.indicator || (i.pct != null ? i.pct + '٪' : '') })]); }));
    }
    grid.appendChild(panel('أهم نقاط القوة', 'متوسط 3.8 فأعلى', list(ins.strengths, 'pos', 'لا توجد مؤشرات تتجاوز 3.8 بعد.')));
    grid.appendChild(panel('أبرز نقاط الضعف', 'متوسط أقل من 3', list(ins.weaknesses, 'neg', 'لا توجد مؤشرات أقل من 3.')));
    grid.appendChild(panel('أكثر المشكلات تكراراً', 'من الإجابات المفتوحة', list(ins.top_problems, '', 'لم تُرصد مشكلات متكررة.')));
    grid.appendChild(panel('أكثر المقترحات وروداً', 'من الإجابات المفتوحة', list(ins.top_suggestions, '', 'لم تُرصد مقترحات متكررة.')));
    grid.appendChild(panel('مجالات تحتاج تدخلاً إدارياً', 'توصيات بأولوية عالية أو متوسطة', list(ins.intervention_areas, '', 'لا توجد مجالات حرجة.')));
    grid.appendChild(panel('فرص تحسين بيئة العمل', null, list(ins.opportunities, '', 'لا توجد فرص محددة.')));
    if (ins.data_limitations && ins.data_limitations.length) grid.appendChild(panel('حدود البيانات', 'ما لا يمكن استنتاجه من الإجابات الحالية', el('ul', null, ins.data_limitations.map(function (t) { return el('li', { text: t }); })), { span: true }));

    page.appendChild(el('h2', { style: 'font-size:18px;margin:22px 0 12px;color:var(--primary)', text: 'التوصيات العملية حسب الأولوية' }));
    if (!ins.recommendations.length) page.appendChild(el('div', { class: 'card panel' }, emptyState('لا توجد توصيات', suff.level === 'insufficient' ? 'البيانات غير كافية لإصدار توصيات موثوقة.' : 'لم تُرصد مؤشرات تستدعي تدخلاً.', 'check')));
    var recs = el('div', { class: 'grid', style: 'margin-bottom:18px' });
    ins.recommendations.forEach(function (rc) {
      recs.appendChild(el('article', { class: 'card rec ' + rc.priority }, [
        el('span', { class: 'num', text: String(rc.id) }),
        el('div', null, [
          el('h4', null, [rc.title, badge(PRIORITY, rc.priority), el('span', { class: 'badge', text: rc.horizon_label })]),
          el('div', { class: 'indicator', text: 'المؤشر: ' + rc.indicator }),
          el('dl', null, [
            el('dt', { text: 'الأدلة' }), el('dd', null, el('ul', null, (rc.evidence || []).map(function (e) { return el('li', { text: e }); }))),
            el('dt', { text: 'الإجراء المقترح' }), el('dd', { text: rc.action }),
            el('dt', { text: 'النتيجة المتوقعة' }), el('dd', { text: rc.expected_outcome }),
            el('dt', { text: 'قياس النجاح' }), el('dd', { text: rc.kpi }),
          ]),
        ]),
      ]));
    });
    page.appendChild(recs);
    var plan = el('div', { class: 'plan' });
    [['short', 'قصير المدى (خلال شهر)', 'clock'], ['medium', 'متوسط المدى (1–3 أشهر)', 'growth'], ['long', 'طويل المدى (3–12 شهراً)', 'star']].forEach(function (h) {
      var items = (ins.plan && ins.plan[h[0]]) || [];
      plan.appendChild(el('div', { class: 'card plan-col' }, [el('h4', null, [icon(h[2], 16), h[1]]), items.length ? el('ol', null, items.map(function (i) { return el('li', { text: i.title + ' (' + i.priority_label + ')' }); })) : el('p', { class: 'subtle', text: 'لا يوجد' })]));
    });
    page.appendChild(el('h2', { style: 'font-size:18px;margin:8px 0 12px;color:var(--primary)', text: 'خطة التنفيذ' }));
    page.appendChild(plan);
    page.appendChild(el('p', { class: 'subtle', style: 'margin-top:14px', text: ins.method_note }));
  }

  // ───────────── manage surveys ─────────────
  PAGES.manage = function (page) {
    function load() {
      refreshSurveys().then(function () {
        clear(page);
        var newBtn = el('button', { class: 'btn btn-primary btn-sm' }, [icon('plus', 16), 'استبيان جديد من القالب']);
        newBtn.addEventListener('click', function () {
          UI.setBusy(newBtn, true);
          api('/surveys', { method: 'POST', body: {} }).then(function (s) { S.surveyId = s.id; localStorage.setItem('hs_survey', s.id); UI.toast('تم إنشاء الاستبيان كمسودة.', 'success'); load(); }).catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(newBtn, false); });
        });
        page.appendChild(pageHead('إدارة الاستبيانات', 'فتح وإغلاق الاستبيان، الجدولة، الأسئلة والمحاور، والنسخ.', [newBtn]));
        if (!S.surveys.length) { page.appendChild(el('div', { class: 'card panel' }, emptyState('لا توجد استبيانات', 'أنشئ الاستبيان الأول من القالب الجاهز.', 'file'))); return; }
        // versions table
        var tb = el('tbody');
        S.surveys.forEach(function (s) {
          var clone = el('button', { class: 'btn btn-ghost btn-sm', title: 'نسخة جديدة بنفس الأسئلة مع الاحتفاظ بنتائج هذه النسخة' }, [icon('copy', 15), 'نسخة جديدة']);
          clone.addEventListener('click', function (e) {
            e.stopPropagation();
            UI.confirm('إنشاء نسخة جديدة', 'ستُنشأ مسودة جديدة بنفس المحاور والأسئلة والإعدادات. نتائج «' + s.title + '» تبقى محفوظة كما هي.', 'إنشاء').then(function (ok) {
              if (!ok) return;
              api('/surveys', { method: 'POST', body: { clone_from: s.id } }).then(function (n) { S.surveyId = n.id; localStorage.setItem('hs_survey', n.id); UI.toast('تم إنشاء النسخة ' + n.version + '.', 'success'); load(); }).catch(function (er) { UI.toast(er.message, 'error'); });
            });
          });
          tb.appendChild(el('tr', { class: 'clickable' + (s.id === S.surveyId ? ' selected' : ''), onclick: function () { S.surveyId = s.id; localStorage.setItem('hs_survey', s.id); shell.select.value = String(s.id); startLive(); load(); } }, [
            el('td', null, [el('strong', { text: s.title, style: 'font-weight:' + (s.id === S.surveyId ? 600 : 400) }), s.id === S.surveyId ? el('span', { class: 'badge badge-navy', style: 'margin-inline-start:8px', text: 'المحدد' }) : null]),
            el('td', { class: 'num', text: String(s.version) }), el('td', null, badge(STATUS, s.status)),
            el('td', { class: 'num', text: s.participants + ' / ' + s.responses }), el('td', { text: fmtDate(s.created_at) }), el('td', null, clone),
          ]));
        });
        page.appendChild(panel('النسخ', 'انقر على نسخة لتحديدها وإدارتها', el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['العنوان', 'النسخة', 'الحالة', 'المشاركون', 'تاريخ الإنشاء', ''].map(function (h) { return el('th', { text: h }); }))), tb]))));
        var s = currentSurvey();
        if (s) { page.appendChild(el('div', { style: 'height:14px' })); surveySettings(page, s, load); structureEditor(page, s); }
      }).catch(function (e) { clear(page); page.appendChild(errorBox(e, load)); });
    }
    load();
  };

  function toLocalInput(iso) { if (!iso) return ''; var d = new Date(iso); var p = function (n) { return String(n).padStart(2, '0'); }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); }

  function surveySettings(page, s, reload) {
    var st = s.settings;
    var title = el('input', { class: 'input', value: s.title, maxlength: 200 });
    var desc = el('textarea', { class: 'textarea', style: 'min-height:70px', maxlength: 2000 }); desc.value = s.description || '';
    var welcome = el('textarea', { class: 'textarea', style: 'min-height:70px', maxlength: 600 }); welcome.value = st.welcome_text || '';
    var startsAt = el('input', { class: 'input', type: 'datetime-local', value: toLocalInput(s.starts_at) });
    var endsAt = el('input', { class: 'input', type: 'datetime-local', value: toLocalInput(s.ends_at) });
    var identity = el('select', { class: 'select', disabled: s.responses > 0 }, [el('option', { value: 'confidential', text: 'سري — الإجابات مرتبطة بالاسم (يطّلع عليها المخوّلون فقط)' }), el('option', { value: 'anonymous', text: 'مجهول الهوية — لا تُحفظ الإجابات مرتبطة بالاسم' })]);
    identity.value = s.identity_mode;
    var verification = el('select', { class: 'select' }, [el('option', { value: 'code', text: 'الرقم الوظيفي + رمز الدخول (موصى به)' }), el('option', { value: 'number', text: 'الرقم الوظيفي فقط (أقل أماناً)' })]);
    verification.value = st.verification_mode;
    var minutes = el('input', { class: 'input', type: 'number', min: 1, max: 120, value: st.estimated_minutes });
    var minGroup = el('input', { class: 'input', type: 'number', min: 1, max: 20, value: st.min_group_size });
    var save = el('button', { class: 'btn btn-primary' }, [icon('check', 16), 'حفظ الإعدادات']);
    save.addEventListener('click', function () {
      UI.setBusy(save, true);
      var body = { title: title.value, description: desc.value, starts_at: startsAt.value ? new Date(startsAt.value).toISOString() : null, ends_at: endsAt.value ? new Date(endsAt.value).toISOString() : null,
        settings: { verification_mode: verification.value, estimated_minutes: Number(minutes.value), min_group_size: Number(minGroup.value), welcome_text: welcome.value } };
      if (!s.responses) body.identity_mode = identity.value;
      api('/surveys/' + s.id, { method: 'PATCH', body: body }).then(function () { UI.toast('تم حفظ الإعدادات.', 'success'); reload(); }).catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(save, false); });
    });
    function statusBtn(target, label, cls, ic, confirmText) {
      var b = el('button', { class: 'btn btn-sm ' + cls }, [icon(ic, 16), label]);
      b.addEventListener('click', function () {
        UI.confirm(label, confirmText, label, target === 'closed').then(function (ok) {
          if (!ok) return;
          api('/surveys/' + s.id, { method: 'PATCH', body: { status: target } }).then(function () { UI.toast('تم تحديث حالة الاستبيان.', 'success'); startLive(); reload(); }).catch(function (e) { UI.toast(e.message, 'error'); });
        });
      });
      return b;
    }
    var statusActions = [];
    if (s.status !== 'open') statusActions.push(statusBtn('open', 'فتح الاستبيان', 'btn-accent', 'play', 'سيصبح الاستبيان متاحاً للموظفين فوراً (أو في موعد البداية إن حُدد). سيُغلق أي استبيان آخر مفتوح.'));
    if (s.status === 'open') statusActions.push(statusBtn('closed', 'إغلاق الاستبيان', 'btn-danger', 'pause', 'لن يتمكن الموظفون من إرسال إجابات جديدة. تبقى النتائج محفوظة.'));
    if (s.status === 'closed') statusActions.push(statusBtn('archived', 'أرشفة', 'btn-secondary', 'database', 'ستُنقل النسخة إلى الأرشيف مع الاحتفاظ بكل نتائجها.'));
    if (!s.responses) {
      var del = el('button', { class: 'btn btn-sm btn-danger-ghost' }, [icon('trash', 16), 'حذف']);
      del.addEventListener('click', function () { UI.confirm('حذف الاستبيان', 'سيُحذف الاستبيان وأسئلته نهائياً (لا يحتوي على إجابات).', 'حذف', true).then(function (ok) { if (ok) api('/surveys/' + s.id, { method: 'DELETE' }).then(function () { S.surveyId = null; reload(); }).catch(function (e) { UI.toast(e.message, 'error'); }); }); });
      statusActions.push(del);
    }
    var link = location.origin + '/';
    page.appendChild(panel('إعدادات «' + s.title + '»', 'الحالة الحالية: ' + STATUS[s.status][0] + ' · رابط الموظفين: ' + link, el('div', null, [
      el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px' }, statusActions),
      s.responses ? el('div', { class: 'alert alert-info', style: 'margin-bottom:14px' }, [icon('info', 18), el('span', { text: 'وصلت إجابات لهذه النسخة: لا يمكن تغيير سياسة الهوية أو نوع الأسئلة أو حذف الخيارات، وتُخفى الأسئلة المحذوفة بدلاً من حذفها حفاظاً على النتائج. لتغييرات جوهرية أنشئ نسخة جديدة.' })]) : null,
      el('div', { class: 'form-grid' }, [
        el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'عنوان الاستبيان' }), title]),
        el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'الوصف الداخلي' }), desc]),
        el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'العبارة الترحيبية للموظفين' }), welcome]),
        el('div', { class: 'field' }, [el('label', { class: 'label', text: 'موعد البداية (اختياري)' }), startsAt]),
        el('div', { class: 'field' }, [el('label', { class: 'label', text: 'موعد النهاية (اختياري)' }), endsAt, el('span', { class: 'hint', text: 'بعد هذا الموعد يُرفض أي إرسال تلقائياً.' })]),
        el('div', { class: 'field' }, [el('label', { class: 'label', text: 'سياسة الهوية' }), identity]),
        el('div', { class: 'field' }, [el('label', { class: 'label', text: 'طريقة تحقق الموظف' }), verification]),
        el('div', { class: 'field' }, [el('label', { class: 'label', text: 'المدة التقديرية (دقائق)' }), minutes]),
        el('div', { class: 'field' }, [el('label', { class: 'label', text: 'أقل عدد إجابات لعرض نتائج قسم' }), minGroup, el('span', { class: 'hint', text: 'يحمي من كشف هوية المشاركين في الأقسام الصغيرة.' })]),
      ]),
      el('div', { style: 'margin-top:16px' }, save),
    ])));
  }

  var TYPE_LABEL = { rating: 'تقييم 1–5', single: 'اختيار واحد', multi: 'اختيار متعدد', text: 'نص قصير', textarea: 'نص طويل', employee: 'اختيار زميل', profile: 'بيانات وظيفية' };
  var SCALE_LABEL = { satisfaction: 'الرضا', agreement: 'الموافقة', quality: 'الجودة', frequency: 'التكرار', likelihood: 'الاحتمال' };

  function structureEditor(page, s) {
    var wrap = el('div', { style: 'margin-top:14px' });
    page.appendChild(wrap);
    function load() {
      api('/surveys/' + s.id + '/structure').then(function (st) { draw(st); }).catch(function (e) { clear(wrap); wrap.appendChild(errorBox(e, load)); });
    }
    function draw(st) {
      clear(wrap);
      var addSec = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('plus', 16), 'محور جديد']);
      addSec.addEventListener('click', function () { sectionDialog(null, function (body) { return api('/surveys/' + s.id + '/sections', { method: 'POST', body: body }).then(load); }); });
      wrap.appendChild(el('div', { class: 'page-head', style: 'margin:10px 0 12px' }, [el('div', null, [el('h1', { style: 'font-size:19px', text: 'المحاور والأسئلة' }), el('p', { text: 'رتّب المحاور، وأضف الأسئلة أو عدّلها، وحدد الإلزامي منها.' })]), el('div', { class: 'page-actions' }, addSec)]));
      var ids = st.sections.map(function (x) { return x.id; });
      st.sections.forEach(function (sec, si) {
        var block = el('section', { class: 'card sec-block' + (sec.is_active ? '' : ' inactive') });
        var move = function (dir) { var n = ids.slice(); var j = si + dir; if (j < 0 || j >= n.length) return; var t = n[si]; n[si] = n[j]; n[j] = t; api('/surveys/' + s.id + '/sections/reorder', { method: 'POST', body: { ids: n } }).then(load).catch(function (e) { UI.toast(e.message, 'error'); }); };
        block.appendChild(el('div', { class: 'sec-block-head' }, [
          el('span', { class: 'badge badge-navy', text: String(si + 1) }),
          el('h3', null, [sec.title, sec.is_active ? null : el('span', { class: 'badge', style: 'margin-inline-start:8px', text: 'مخفي' })]),
          el('div', { class: 'tools' }, [
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تحريك لأعلى', disabled: si === 0, onclick: function () { move(-1); } }, icon('arrowUp', 16)),
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تحريك لأسفل', disabled: si === ids.length - 1, onclick: function () { move(1); } }, icon('arrowDown', 16)),
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل المحور', onclick: function () { sectionDialog(sec, function (body) { return api('/sections/' + sec.id, { method: 'PATCH', body: body }).then(load); }); } }, icon('edit', 16)),
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'إضافة سؤال', onclick: function () { questionDialog(null, st, function (body) { return api('/sections/' + sec.id + '/questions', { method: 'POST', body: body }).then(load); }); } }, icon('plus', 16)),
            el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: 'حذف المحور', onclick: function () { UI.confirm('حذف المحور', st.has_responses ? 'سيُخفى المحور مع الاحتفاظ بإجاباته السابقة.' : 'سيُحذف المحور وجميع أسئلته.', 'حذف', true).then(function (ok) { if (ok) api('/sections/' + sec.id, { method: 'DELETE' }).then(function (r) { if (r.message) UI.toast(r.message); load(); }).catch(function (e) { UI.toast(e.message, 'error'); }); }); } }, icon('trash', 16)),
          ]),
        ]));
        var qids = sec.questions.map(function (q) { return q.id; });
        sec.questions.forEach(function (q, qi) {
          var moveQ = function (dir) { var n = qids.slice(); var j = qi + dir; if (j < 0 || j >= n.length) return; var t = n[qi]; n[qi] = n[j]; n[j] = t; api('/sections/' + sec.id + '/questions/reorder', { method: 'POST', body: { ids: n } }).then(load).catch(function (e) { UI.toast(e.message, 'error'); }); };
          var req = el('label', { class: 'switch', title: 'إلزامي' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), el('span', { class: 'subtle', text: 'إلزامي' })]);
          var reqInput = req.querySelector('input');
          reqInput.checked = q.is_required;
          reqInput.addEventListener('change', function () { api('/questions/' + q.id, { method: 'PATCH', body: { is_required: reqInput.checked } }).then(function () { UI.toast(reqInput.checked ? 'أصبح السؤال إلزامياً.' : 'أصبح السؤال اختيارياً.', 'success'); }).catch(function (e) { reqInput.checked = !reqInput.checked; UI.toast(e.message, 'error'); }); });
          block.appendChild(el('div', { class: 'q-row' + (q.is_active ? '' : ' inactive') }, [
            el('div', { class: 'q-text' }, [q.text, el('small', { text: TYPE_LABEL[q.type] + (q.scale ? ' · مقياس ' + SCALE_LABEL[q.scale] : '') + (q.reverse_scored ? ' · عكسي' : '') + (q.show_if ? ' · يظهر بشرط' : '') + (q.options.length ? ' · ' + q.options.length + ' خيارات' : '') + (q.is_active ? '' : ' · مخفي') })]),
            q.type === 'profile' ? null : req,
            el('div', { class: 'tools' }, [
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'لأعلى', disabled: qi === 0, onclick: function () { moveQ(-1); } }, icon('arrowUp', 15)),
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'لأسفل', disabled: qi === qids.length - 1, onclick: function () { moveQ(1); } }, icon('arrowDown', 15)),
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل', onclick: function () { questionDialog(q, st, function (body) { return api('/questions/' + q.id, { method: 'PATCH', body: body }).then(load); }); } }, icon('edit', 15)),
              q.type === 'profile' ? null : el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: q.is_active ? 'حذف' : 'إظهار', onclick: function () {
                if (!q.is_active) { api('/questions/' + q.id, { method: 'PATCH', body: { is_active: true } }).then(load); return; }
                UI.confirm('حذف السؤال', st.has_responses ? 'سيُخفى السؤال مع الاحتفاظ بإجاباته السابقة.' : 'سيُحذف السؤال نهائياً.', 'حذف', true).then(function (ok) { if (ok) api('/questions/' + q.id, { method: 'DELETE' }).then(function (r) { if (r.message) UI.toast(r.message); load(); }).catch(function (e) { UI.toast(e.message, 'error'); }); });
              } }, icon(q.is_active ? 'trash' : 'eye', 15)),
            ]),
          ]));
        });
        if (!sec.questions.length) block.appendChild(el('div', { class: 'q-row subtle', text: 'لا توجد أسئلة في هذا المحور.' }));
        wrap.appendChild(block);
      });
    }
    load();
  }

  function sectionDialog(sec, submit) {
    var title = el('input', { class: 'input', value: sec ? sec.title : '', maxlength: 200 });
    var desc = el('textarea', { class: 'textarea', style: 'min-height:80px', maxlength: 1000 }); desc.value = sec ? sec.description || '' : '';
    var active = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'المحور ظاهر للموظفين']);
    active.querySelector('input').checked = sec ? sec.is_active : true;
    UI.modal({ title: sec ? 'تعديل المحور' : 'محور جديد', body: el('div', { style: 'display:flex;flex-direction:column;gap:14px' }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'العنوان' }), title]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الوصف' }), desc]), sec ? active : null]),
      actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
        var body = { title: title.value, description: desc.value };
        if (sec) body.is_active = active.querySelector('input').checked;
        return submit(body).then(function () { UI.toast('تم الحفظ.', 'success'); }).catch(function (e) { UI.toast(e.message, 'error'); return false; });
      } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  function questionDialog(q, st, submit) {
    var locked = st.has_responses;
    var text = el('textarea', { class: 'textarea', style: 'min-height:70px', maxlength: 500 }); text.value = q ? q.text : '';
    var help = el('input', { class: 'input', maxlength: 500, value: q ? q.help_text || '' : '' });
    var type = el('select', { class: 'select', disabled: !!q && (locked || q.type === 'profile') }, Object.keys(TYPE_LABEL).filter(function (k) { return k !== 'profile' || (q && q.type === 'profile'); }).map(function (k) { return el('option', { value: k, text: TYPE_LABEL[k] }); }));
    type.value = q ? q.type : 'rating';
    var scale = el('select', { class: 'select', disabled: !!q && locked }, Object.keys(st.scales).map(function (k) { return el('option', { value: k, text: SCALE_LABEL[k] + ' — ' + st.scales[k][0] + ' … ' + st.scales[k][4] }); }));
    scale.value = q && q.scale ? q.scale : 'satisfaction';
    var reverse = el('label', { class: 'checkbox' }, [el('input', { type: 'checkbox', disabled: !!q && locked }), 'سؤال عكسي (القيمة الأعلى تعني وضعاً أسوأ)']);
    reverse.querySelector('input').checked = q ? q.reverse_scored : false;
    var required = el('label', { class: 'checkbox' }, [el('input', { type: 'checkbox' }), 'سؤال إلزامي']);
    required.querySelector('input').checked = q ? q.is_required : false;
    var category = el('select', { class: 'select' }, [['', 'بدون تصنيف'], ['suggestion', 'مقترح'], ['problem', 'مشكلة/تحدٍّ'], ['comment', 'ملاحظة عامة'], ['strength', 'نقطة قوة']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    var catField = el('div', { class: 'field' }, [el('label', { class: 'label', text: 'تصنيف الإجابة النصية (للتحليل)' }), category]);
    var opts = el('div', { class: 'opt-editor' });
    var existing = q ? q.options.map(function (o) { return { value: o.value, label: o.label, description: o.description, exclusive: o.exclusive, locked: locked }; }) : [{ label: '' }, { label: '' }];
    function drawOpts() {
      clear(opts);
      existing.forEach(function (o, i) {
        var inp = el('input', { class: 'input', value: o.label || '', maxlength: 200, placeholder: 'نص الخيار ' + (i + 1) });
        inp.addEventListener('input', function () { o.label = inp.value; });
        opts.appendChild(el('div', { class: 'row' }, [inp, o.locked ? el('span', { class: 'subtle', title: 'لا يمكن حذف خيار بعد استلام إجابات', text: '🔒' }) : el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', title: 'حذف الخيار', onclick: function () { existing.splice(i, 1); drawOpts(); } }, icon('x', 15))]));
      });
      opts.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', style: 'align-self:flex-start', onclick: function () { existing.push({ label: '' }); drawOpts(); } }, [icon('plus', 15), 'إضافة خيار']));
    }
    drawOpts();
    var scaleField = el('div', { class: 'field' }, [el('label', { class: 'label', text: 'المقياس' }), scale, reverse]);
    var optField = el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'الخيارات' }), opts]);
    function sync() {
      scaleField.hidden = type.value !== 'rating';
      optField.hidden = ['single', 'multi'].indexOf(type.value) === -1;
      catField.hidden = !q ? ['text', 'textarea'].indexOf(type.value) === -1 : true;
    }
    type.addEventListener('change', sync);
    sync();
    var body = el('div', { class: 'form-grid' }, [
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'نص السؤال' }), text]),
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'نص مساعد (اختياري)' }), help]),
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'نوع السؤال' }), type]),
      scaleField, catField,
      el('div', { class: 'field full' }, required),
      optField,
      q && q.show_if ? el('div', { class: 'alert alert-info full' }, [icon('info', 18), el('span', { text: 'هذا السؤال يظهر بشرط مرتبط بإجابة سؤال آخر.' })]) : null,
      locked && q ? el('div', { class: 'alert alert-warning full' }, [icon('lock', 18), el('span', { text: 'وصلت إجابات لهذه النسخة: يمكن تعديل النصوص وإضافة خيارات فقط.' })]) : null,
    ]);
    UI.modal({ title: q ? 'تعديل السؤال' : 'سؤال جديد', wide: true, body: body, actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
      var payload = { text: text.value, help_text: help.value, is_required: required.querySelector('input').checked };
      if (!q || !locked) { payload.type = type.value; if (type.value === 'rating') { payload.scale = scale.value; payload.reverse_scored = reverse.querySelector('input').checked; } }
      if (['single', 'multi'].indexOf(type.value) !== -1) payload.options = existing.filter(function (o) { return (o.label || '').trim(); }).map(function (o) { return { value: o.value, label: o.label, description: o.description, exclusive: o.exclusive }; });
      if (!q && category.value) payload.category = category.value;
      if (q && q.type === 'profile') { delete payload.type; }
      return submit(payload).then(function () { UI.toast('تم حفظ السؤال.', 'success'); }).catch(function (e) { UI.toast(e.message, 'error'); return false; });
    } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  // ───────────── employees & departments ─────────────
  PAGES.employees = function (page) {
    function load() {
      Promise.all([api('/employees' + (S.surveyId ? '?survey=' + S.surveyId : '')), api('/departments')]).then(function (r) { draw(r[0].items, r[1].items); }).catch(function (e) { clear(page); page.appendChild(errorBox(e, load)); });
    }
    function codesDialog(items, title) {
      if (!items.length) { UI.toast('لا يوجد موظفون لإنشاء رموز لهم.'); return; }
      var rows = items.map(function (i) { return [i.employee_number, i.full_name, i.department || '', i.access_code]; });
      var csv = 'الرقم الوظيفي,الاسم,القسم,رمز الدخول\n' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\n');
      var tb = el('tbody', null, rows.slice(0, 200).map(function (r) { return el('tr', null, [el('td', { text: r[0] }), el('td', { text: r[1] }), el('td', { text: r[2] }), el('td', { class: 'code-list', text: r[3] })]); }));
      UI.modal({ title: title, wide: true, body: el('div', null, [
        el('div', { class: 'alert alert-warning', style: 'margin-bottom:12px' }, [icon('lock', 18), el('span', { text: 'هذه الرموز تُعرض مرة واحدة فقط ولا تُحفظ في النظام إلا كبصمة مشفّرة. نزّلها الآن ووزّعها على الموظفين بشكل فردي، ثم احذف الملف.' })]),
        el('div', { class: 'table-wrap', style: 'max-height:50vh' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الرقم', 'الاسم', 'القسم', 'رمز الدخول'].map(function (h) { return el('th', { text: h }); }))), tb])),
      ]), actions: [{ label: 'تنزيل CSV', class: 'btn-primary', onClick: function () { download('access-codes-' + new Date().toISOString().slice(0, 10) + '.csv', csv); return false; } }, { label: 'إغلاق', class: 'btn-ghost' }] });
    }
    function draw(emps, deps) {
      clear(page);
      var addBtn = el('button', { class: 'btn btn-primary btn-sm' }, [icon('plus', 16), 'إضافة موظف']);
      addBtn.addEventListener('click', function () { employeeDialog(null, deps, load, codesDialog); });
      var importBtn = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('upload', 16), 'استيراد CSV']);
      importBtn.addEventListener('click', function () { importDialog(load, codesDialog); });
      var codesBtn = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('key', 16), 'رموز الدخول']);
      codesBtn.addEventListener('click', function () {
        UI.modal({ title: 'إنشاء رموز الدخول', body: 'اختر: إنشاء رموز للموظفين الذين ليس لديهم رمز فقط، أو إعادة إنشاء رموز جميع الموظفين النشطين (تُلغى الرموز القديمة).', actions: [
          { label: 'لمن ليس لديهم رمز', class: 'btn-primary', value: 'missing' }, { label: 'إعادة إنشاء للجميع', class: 'btn-danger', value: 'all' }, { label: 'إلغاء', class: 'btn-ghost' }] }).then(function (v) {
          if (!v) return;
          api('/employees/access-codes', { method: 'POST', body: { only_missing: v === 'missing' } }).then(function (r) { codesDialog(r.items, 'رموز الدخول (' + r.items.length + ')'); load(); }).catch(function (e) { UI.toast(e.message, 'error'); });
        });
      });
      var participated = emps.filter(function (e) { return e.participated; }).length;
      var active = emps.filter(function (e) { return e.is_active; }).length;
      page.appendChild(pageHead('الموظفون والأقسام', active + ' موظف نشط · ' + participated + ' شاركوا في الاستبيان المحدد · ' + deps.length + ' قسم/فرع', [addBtn, importBtn, codesBtn]));
      var search = el('input', { class: 'input', placeholder: 'بحث بالاسم أو الرقم الوظيفي…' });
      var depF = el('select', { class: 'select' }, [el('option', { value: '', text: 'كل الأقسام' })].concat(deps.map(function (d) { return el('option', { value: String(d.id), text: d.name }); })));
      var partF = el('select', { class: 'select' }, [['', 'الكل'], ['yes', 'شارك'], ['no', 'لم يشارك']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      page.appendChild(el('div', { class: 'card filters' }, [el('div', { class: 'search' }, [icon('search', 16), search]), depF, partF]));
      var card = el('div', { class: 'card' });
      page.appendChild(card);
      function fill() {
        clear(card);
        var term = search.value.trim().toLowerCase();
        var rows = emps.filter(function (e) {
          return (!term || (e.full_name + ' ' + e.employee_number).toLowerCase().indexOf(term) !== -1) && (!depF.value || String(e.department_id) === depF.value) &&
            (!partF.value || (partF.value === 'yes' ? e.participated : !e.participated));
        });
        if (!rows.length) { card.appendChild(emptyState('لا يوجد موظفون', emps.length ? 'لا توجد نتائج مطابقة.' : 'أضف الموظفين يدوياً أو استوردهم من ملف CSV.', 'users')); return; }
        var tb = el('tbody');
        rows.forEach(function (e) {
          tb.appendChild(el('tr', null, [
            el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: initials(e.full_name) }), el('div', null, [el('span', { text: e.full_name }), el('small', { text: e.employee_number })])])),
            el('td', { text: e.job_title || '—' }), el('td', { text: e.department_name || '—' }),
            el('td', null, e.is_active ? badge({ a: ['نشط', 'badge-success'] }, 'a') : badge({ a: ['موقوف', 'badge'] }, 'a')),
            el('td', null, e.has_code ? el('span', { class: 'subtle', text: 'محدد' }) : el('span', { class: 'badge badge-warning', text: 'بلا رمز' })),
            el('td', null, e.participated ? badge({ a: ['شارك', 'badge-info'] }, 'a') : el('span', { class: 'subtle', text: '—' })),
            el('td', null, el('div', { style: 'display:flex;gap:2px' }, [
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل', onclick: function () { employeeDialog(e, deps, load, codesDialog); } }, icon('edit', 15)),
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'رمز دخول جديد', onclick: function () { api('/employees/access-codes', { method: 'POST', body: { ids: [e.id] } }).then(function (r) { codesDialog(r.items, 'رمز دخول جديد'); load(); }).catch(function (er) { UI.toast(er.message, 'error'); }); } }, icon('key', 15)),
              el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: 'حذف', onclick: function () { UI.confirm('حذف الموظف', 'إذا كان مرتبطاً بمشاركات أو ترشيحات سابقة فسيتم إيقافه بدلاً من حذفه.', 'حذف', true).then(function (ok) { if (ok) api('/employees/' + e.id, { method: 'DELETE' }).then(function (r) { UI.toast(r.message || 'تم الحذف.', 'success'); load(); }).catch(function (er) { UI.toast(er.message, 'error'); }); }); } }, icon('trash', 15)),
            ])),
          ]));
        });
        card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الموظف', 'المسمى', 'القسم/الفرع', 'الحالة', 'رمز الدخول', 'المشاركة', ''].map(function (h) { return el('th', { text: h }); }))), tb])));
      }
      search.addEventListener('input', UI.debounce(fill, 150));
      depF.addEventListener('change', fill); partF.addEventListener('change', fill);
      fill();

      // departments
      var addDep = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('plus', 16), 'قسم/فرع جديد']);
      addDep.addEventListener('click', function () { departmentDialog(null, load); });
      var dtb = el('tbody', null, deps.map(function (d) {
        return el('tr', null, [el('td', { text: d.name }), el('td', { text: d.kind === 'branch' ? 'فرع' : 'قسم' }), el('td', { class: 'num', text: String(d.employees) }),
          el('td', null, d.is_active ? badge({ a: ['نشط', 'badge-success'] }, 'a') : badge({ a: ['موقوف', 'badge'] }, 'a')),
          el('td', null, el('div', { style: 'display:flex;gap:2px' }, [
            el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل', onclick: function () { departmentDialog(d, load); } }, icon('edit', 15)),
            el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: 'حذف', onclick: function () { UI.confirm('حذف القسم', 'إذا كان مرتبطاً بموظفين أو إجابات فسيتم إيقافه بدلاً من حذفه.', 'حذف', true).then(function (ok) { if (ok) api('/departments/' + d.id, { method: 'DELETE' }).then(function (r) { UI.toast(r.message || 'تم الحذف.', 'success'); load(); }).catch(function (er) { UI.toast(er.message, 'error'); }); }); } }, icon('trash', 15)),
          ]))]);
      }));
      page.appendChild(el('div', { style: 'height:14px' }));
      page.appendChild(panel('الأقسام والفروع', null, deps.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الاسم', 'النوع', 'الموظفون', 'الحالة', ''].map(function (h) { return el('th', { text: h }); }))), dtb])) : emptyState('لا توجد أقسام'), { action: addDep }));
    }
    load();
  };

  function employeeDialog(e, deps, reload, codesDialog) {
    var num = el('input', { class: 'input', value: e ? e.employee_number : '', maxlength: 40, dir: 'ltr' });
    var name = el('input', { class: 'input', value: e ? e.full_name : '', maxlength: 120 });
    var title = el('input', { class: 'input', value: e ? e.job_title || '' : '', maxlength: 120 });
    var dep = el('select', { class: 'select' }, [el('option', { value: '', text: '—' })].concat(deps.map(function (d) { return el('option', { value: String(d.id), text: d.name }); })));
    dep.value = e && e.department_id ? String(e.department_id) : '';
    var active = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'نشط']);
    active.querySelector('input').checked = e ? e.is_active : true;
    UI.modal({ title: e ? 'تعديل بيانات الموظف' : 'إضافة موظف', body: el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الرقم الوظيفي' }), num]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الاسم الكامل' }), name]),
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'المسمى الوظيفي' }), title]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'القسم/الفرع' }), dep]),
      e ? el('div', { class: 'field full' }, active) : null,
    ]), actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
      var body = { employee_number: num.value, full_name: name.value, job_title: title.value, department_id: dep.value ? Number(dep.value) : null };
      if (e) body.is_active = active.querySelector('input').checked;
      return api(e ? '/employees/' + e.id : '/employees', { method: e ? 'PATCH' : 'POST', body: body }).then(function (r) {
        UI.toast('تم الحفظ.', 'success');
        reload();
        if (!e && r.access_code) setTimeout(function () { codesDialog([{ employee_number: body.employee_number, full_name: body.full_name, department: (deps.filter(function (d) { return d.id === body.department_id; })[0] || {}).name, access_code: r.access_code }], 'رمز دخول الموظف الجديد'); }, 50);
      }).catch(function (er) { UI.toast(er.message, 'error'); return false; });
    } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  function departmentDialog(d, reload) {
    var name = el('input', { class: 'input', value: d ? d.name : '', maxlength: 120 });
    var kind = el('select', { class: 'select' }, [el('option', { value: 'department', text: 'قسم' }), el('option', { value: 'branch', text: 'فرع' })]);
    kind.value = d ? d.kind : 'department';
    var active = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'نشط']);
    active.querySelector('input').checked = d ? d.is_active : true;
    UI.modal({ title: d ? 'تعديل القسم/الفرع' : 'قسم/فرع جديد', body: el('div', { class: 'form-grid' }, [el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الاسم' }), name]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'النوع' }), kind]), d ? el('div', { class: 'field full' }, active) : null]),
      actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
        var body = { name: name.value, kind: kind.value };
        if (d) body.is_active = active.querySelector('input').checked;
        return api(d ? '/departments/' + d.id : '/departments', { method: d ? 'PATCH' : 'POST', body: body }).then(function () { UI.toast('تم الحفظ.', 'success'); reload(); }).catch(function (er) { UI.toast(er.message, 'error'); return false; });
      } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  function importDialog(reload, codesDialog) {
    var file = el('input', { type: 'file', accept: '.csv,text/csv', class: 'input', style: 'padding-top:8px' });
    var text = el('textarea', { class: 'textarea code-list', style: 'min-height:140px', placeholder: 'employee_number,full_name,job_title,department\nEMP2001,اسم الموظف,صراف,الفرع الرئيسي' });
    file.addEventListener('change', function () { var f = file.files[0]; if (!f) return; var r = new FileReader(); r.onload = function () { text.value = String(r.result); }; r.readAsText(f, 'utf-8'); });
    UI.modal({ title: 'استيراد الموظفين من CSV', wide: true, body: el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
      el('div', { class: 'alert alert-info' }, [icon('info', 18), el('span', { text: 'الأعمدة بالترتيب: الرقم الوظيفي، الاسم الكامل، المسمى الوظيفي، القسم أو الفرع. يُحدَّث الموظف إذا كان رقمه موجوداً، وتُنشأ الأقسام الجديدة تلقائياً، وتُولَّد رموز دخول للموظفين الجدد.' })]),
      file, text,
    ]), actions: [{ label: 'استيراد', class: 'btn-primary', onClick: function () {
      return api('/employees/import', { method: 'POST', body: { csv: text.value } }).then(function (r) {
        UI.toast('أضيف ' + r.created + ' وحُدّث ' + r.updated + (r.errors.length ? ' · أخطاء: ' + r.errors.length : ''), r.errors.length ? 'error' : 'success');
        reload();
        if (r.new_codes.length) setTimeout(function () { codesDialog(r.new_codes, 'رموز دخول الموظفين الجدد (' + r.new_codes.length + ')'); }, 50);
      }).catch(function (er) { UI.toast(er.message, 'error'); return false; });
    } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  // ───────────── admins ─────────────
  PAGES.admins = function (page) {
    function load() {
      api('/admins').then(function (r) {
        clear(page);
        var add = el('button', { class: 'btn btn-primary btn-sm' }, [icon('plus', 16), 'مستخدم جديد']);
        add.addEventListener('click', function () { adminDialog(null, load); });
        page.appendChild(pageHead('المستخدمون والصلاحيات', 'الصلاحيات مطبقة على الخادم لكل طلب، وليست مجرد إخفاء لعناصر الواجهة.', [add]));
        page.appendChild(el('div', { class: 'grid grid-3', style: 'margin-bottom:14px' }, [
          panel('مالك النظام', null, el('p', { class: 'muted', text: 'كل الصلاحيات: المستخدمون، الإعدادات، النسخ الاحتياطي، التحليل الخارجي.' })),
          panel('مدير', null, el('p', { class: 'muted', text: 'التحليلات، الإجابات الفردية بالأسماء، المراجعة، التصدير، إدارة الاستبيان والموظفين، السجل.' })),
          panel('محلل', null, el('p', { class: 'muted', text: 'التحليلات المجمّعة والإجابات دون أسماء، وإنشاء التوصيات المحلية. لا تصدير ولا تعديل.' })),
        ]));
        var tb = el('tbody', null, r.items.map(function (u) {
          return el('tr', null, [
            el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: initials(u.full_name) }), el('div', null, [el('span', { text: u.full_name }), el('small', { text: u.username, dir: 'ltr' })])])),
            el('td', null, el('span', { class: 'badge badge-navy', text: u.role_label })),
            el('td', null, u.is_active ? badge({ a: ['نشط', 'badge-success'] }, 'a') : badge({ a: ['موقوف', 'badge'] }, 'a')),
            el('td', { class: 'num', text: u.last_login_at ? fmtDate(u.last_login_at, true) : '—' }),
            el('td', null, el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل', onclick: function () { adminDialog(u, load); } }, icon('edit', 15))),
          ]);
        }));
        page.appendChild(el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['المستخدم', 'الدور', 'الحالة', 'آخر دخول', ''].map(function (h) { return el('th', { text: h }); }))), tb]))));
      }).catch(function (e) { clear(page); page.appendChild(errorBox(e, load)); });
    }
    load();
  };

  function adminDialog(u, reload) {
    var username = el('input', { class: 'input', dir: 'ltr', value: u ? u.username : '', disabled: !!u, maxlength: 60 });
    var name = el('input', { class: 'input', value: u ? u.full_name : '', maxlength: 120 });
    var role = el('select', { class: 'select' }, [['owner', 'مالك النظام'], ['manager', 'مدير'], ['analyst', 'محلل']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    role.value = u ? u.role : 'manager';
    var pass = el('input', { class: 'input', type: 'password', dir: 'ltr', autocomplete: 'new-password', placeholder: u ? 'اتركه فارغاً للإبقاء على كلمة المرور' : '' });
    var active = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'الحساب نشط']);
    active.querySelector('input').checked = u ? u.is_active : true;
    UI.modal({ title: u ? 'تعديل المستخدم' : 'مستخدم جديد', body: el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'اسم المستخدم' }), username]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الاسم الكامل' }), name]),
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الدور' }), role]),
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'كلمة المرور' }), pass, el('span', { class: 'hint', text: '10 أحرف على الأقل، تتضمن أحرفاً وأرقاماً.' })]),
      u ? el('div', { class: 'field full' }, active) : null,
    ]), actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
      var body = { full_name: name.value, role: role.value };
      if (pass.value) body.password = pass.value;
      if (!u) body.username = username.value;
      else body.is_active = active.querySelector('input').checked;
      return api(u ? '/admins/' + u.id : '/admins', { method: u ? 'PATCH' : 'POST', body: body }).then(function () { UI.toast('تم الحفظ.', 'success'); reload(); }).catch(function (e) { UI.toast(e.message, 'error'); return false; });
    } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  // ───────────── logs ─────────────
  var ACTION_LABEL = {
    login: 'تسجيل دخول', logout: 'تسجيل خروج', login_failed: 'محاولة دخول فاشلة', login_locked: 'محاولة دخول لحساب مقفل', password_changed: 'تغيير كلمة المرور',
    survey_created: 'إنشاء استبيان', survey_cloned: 'نسخ استبيان', survey_updated: 'تعديل إعدادات استبيان', survey_open: 'فتح استبيان', survey_closed: 'إغلاق استبيان', survey_archived: 'أرشفة استبيان', survey_draft: 'إرجاع استبيان لمسودة', survey_auto_closed: 'إغلاق تلقائي لاستبيان', survey_deleted: 'حذف استبيان',
    section_created: 'إضافة محور', section_updated: 'تعديل محور', section_deleted: 'حذف محور', section_deactivated: 'إخفاء محور', sections_reordered: 'ترتيب المحاور',
    question_created: 'إضافة سؤال', question_updated: 'تعديل سؤال', question_deleted: 'حذف سؤال', question_deactivated: 'إخفاء سؤال', questions_reordered: 'ترتيب الأسئلة',
    response_viewed: 'الاطلاع على إجابة فردية', response_reviewed: 'مراجعة إجابة', export_excel: 'تصدير Excel', export_pdf_report: 'تقرير PDF',
    insights_generated: 'إنشاء توصيات محلية', insights_external_generated: 'تحليل عبر خدمة خارجية', insights_external_failed: 'فشل التحليل الخارجي',
    employee_created: 'إضافة موظف', employee_updated: 'تعديل موظف', employee_deleted: 'حذف موظف', employee_deactivated: 'إيقاف موظف', employees_imported: 'استيراد موظفين', access_codes_generated: 'إنشاء رموز دخول',
    department_created: 'إضافة قسم', department_updated: 'تعديل قسم', department_deleted: 'حذف قسم', department_deactivated: 'إيقاف قسم',
    admin_created: 'إنشاء مستخدم', admin_created_cli: 'إنشاء مستخدم (سطر الأوامر)', admin_updated: 'تعديل مستخدم', ai_external_enabled: 'تفعيل التحليل الخارجي', ai_external_disabled: 'إيقاف التحليل الخارجي', backup_created: 'نسخة احتياطية',
  };
  PAGES.logs = function (page, params) {
    var p = Number(params.page) || 1;
    api('/logs?page=' + p + (params.action ? '&action=' + encodeURIComponent(params.action) : '')).then(function (r) {
      clear(page);
      page.appendChild(pageHead('سجل العمليات', 'سجل تدقيق لجميع العمليات الإدارية المهمة (' + r.total + ' عملية).'));
      var sel = el('select', { class: 'select', style: 'max-width:280px' }, [el('option', { value: '', text: 'كل العمليات' })].concat(r.actions.map(function (a) { return el('option', { value: a, text: ACTION_LABEL[a] || a }); })));
      sel.value = params.action || '';
      sel.addEventListener('change', function () { go('logs', { action: sel.value }); });
      page.appendChild(el('div', { class: 'card filters' }, [sel]));
      var tb = el('tbody', null, r.items.map(function (l) {
        var details = l.details ? l.details : '';
        return el('tr', null, [el('td', { class: 'num', text: fmtDate(l.created_at, true) }), el('td', { text: l.username || '—' }), el('td', null, el('span', { class: 'badge' + (/failed|locked/.test(l.action) ? ' badge-danger' : ''), text: ACTION_LABEL[l.action] || l.action })),
          el('td', { text: l.entity_type ? l.entity_type + (l.entity_id ? ' #' + l.entity_id : '') : '—' }), el('td', null, el('code', { text: details.slice(0, 120) })), el('td', null, el('code', { text: l.ip || '' }))]);
      }));
      var card = el('div', { class: 'card logs' }, [el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الوقت', 'المستخدم', 'العملية', 'العنصر', 'تفاصيل', 'IP'].map(function (h) { return el('th', { text: h }); }))), tb]))]);
      card.appendChild(el('div', { class: 'pager' }, [el('span', { text: 'صفحة ' + r.page + ' من ' + r.pages }), el('div', { style: 'display:flex;gap:6px' }, [
        el('button', { class: 'btn btn-secondary btn-sm', disabled: r.page <= 1, onclick: function () { go('logs', { action: params.action, page: r.page - 1 }); } }, 'السابق'),
        el('button', { class: 'btn btn-secondary btn-sm', disabled: r.page >= r.pages, onclick: function () { go('logs', { action: params.action, page: r.page + 1 }); } }, 'التالي'),
      ])]));
      page.appendChild(card);
    }).catch(function (e) { clear(page); page.appendChild(errorBox(e, route)); });
  };

  // ───────────── settings ─────────────
  PAGES.settings = function (page) {
    function load() {
      api('/settings').then(function (r) {
        clear(page);
        page.appendChild(pageHead('الإعدادات والنسخ الاحتياطي'));
        var grid = el('div', { class: 'settings-grid' });
        page.appendChild(grid);
        var sw = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'السماح بالتحليل المعمّق عبر Claude']);
        var input = sw.querySelector('input');
        input.checked = r.settings.ai_external_enabled === '1';
        input.addEventListener('change', function () {
          if (input.checked) {
            UI.modal({ title: 'موافقة إدارية على إرسال البيانات', body: el('div', null, [
              el('p', { class: 'muted', text: 'بتفعيل هذا الخيار، ستُرسل عند الطلب فقط البيانات التالية إلى خدمة Anthropic (Claude) لتحليلها:' }),
              el('ul', { class: 'muted' }, [el('li', { text: 'الإحصائيات المجمّعة (متوسطات ونسب).' }), el('li', { text: 'نصوص الإجابات المفتوحة بعد استبدال أسماء الموظفين بـ [زميل].' })]),
              el('p', { class: 'muted', text: 'لا تُرسل: الأسماء، الأرقام الوظيفية، الأقسام، الترشيحات، أو أي ربط بين الإجابة وصاحبها. تُسجَّل الموافقة باسمك في سجل العمليات.' }),
            ]), actions: [{ label: 'أوافق وأفعّل', class: 'btn-primary', value: true }, { label: 'إلغاء', class: 'btn-ghost', value: false }] }).then(function (ok) {
              if (!ok) { input.checked = false; return; }
              api('/settings', { method: 'PATCH', body: { ai_external_enabled: true, consent: true } }).then(function () { UI.toast('تم التفعيل.', 'success'); load(); }).catch(function (e) { input.checked = false; UI.toast(e.message, 'error'); });
            });
          } else {
            api('/settings', { method: 'PATCH', body: { ai_external_enabled: false } }).then(function () { UI.toast('تم الإيقاف.', 'success'); load(); }).catch(function (e) { UI.toast(e.message, 'error'); });
          }
        });
        grid.appendChild(panel('التحليل بالذكاء الاصطناعي (اختياري)', 'التحليل المحلي يعمل دائماً دون إرسال أي بيانات.', el('div', { style: 'display:flex;flex-direction:column;gap:12px' }, [
          sw,
          el('dl', { class: 'kv' }, [
            el('dt', { text: 'مفتاح الخدمة على الخادم' }), el('dd', null, r.llm.configured ? badge({ a: ['مضبوط', 'badge-success'] }, 'a') : badge({ a: ['غير مضبوط (ANTHROPIC_API_KEY)', 'badge-warning'] }, 'a')),
            el('dt', { text: 'النموذج' }), el('dd', { text: r.llm.model, dir: 'ltr', style: 'text-align:right' }),
            r.settings.ai_external_consent_by ? el('dt', { text: 'الموافقة' }) : null, r.settings.ai_external_consent_by ? el('dd', { text: r.settings.ai_external_consent_by + ' · ' + fmtDate(r.settings.ai_external_consent_at, true) }) : null,
          ]),
        ])));
        var bk = el('button', { class: 'btn btn-primary btn-sm' }, [icon('database', 16), 'إنشاء نسخة احتياطية الآن']);
        bk.addEventListener('click', function () { UI.setBusy(bk, true); api('/backups', { method: 'POST', body: {} }).then(function (x) { UI.toast('تم إنشاء النسخة: ' + x.name, 'success'); load(); }).catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(bk, false); }); });
        grid.appendChild(panel('النسخ الاحتياطي', 'نسخة تلقائية يومية (آخر 30 نسخة) في مجلد backups بجانب قاعدة البيانات.', el('div', null, [
          r.backups.length ? el('div', { class: 'table-wrap', style: 'max-height:260px;margin-bottom:12px' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, [el('th', { text: 'الملف' }), el('th', { text: 'الحجم' })])), el('tbody', null, r.backups.map(function (b) { return el('tr', null, [el('td', null, el('code', { text: b.name, style: 'font-size:12px' })), el('td', { class: 'num', text: Math.round(b.size / 1024) + ' KB' })]); }))])) : el('p', { class: 'subtle', style: 'margin-bottom:12px', text: 'لا توجد نسخ بعد.' }),
          bk,
        ])));
        grid.appendChild(passwordPanel());
      }).catch(function (e) { clear(page); page.appendChild(errorBox(e, load)); });
    }
    load();
  };
  function passwordPanel() {
    var cur = el('input', { class: 'input', type: 'password', autocomplete: 'current-password', dir: 'ltr' });
    var nw = el('input', { class: 'input', type: 'password', autocomplete: 'new-password', dir: 'ltr' });
    var b = el('button', { class: 'btn btn-secondary btn-sm' }, 'تغيير كلمة المرور');
    b.addEventListener('click', function () { api('/me/password', { method: 'POST', body: { current_password: cur.value, new_password: nw.value } }).then(function () { UI.toast('تم تغيير كلمة المرور.', 'success'); cur.value = nw.value = ''; }).catch(function (e) { UI.toast(e.message, 'error'); }); });
    return panel('كلمة المرور', 'تُنهى جلساتك الأخرى بعد التغيير.', el('div', { style: 'display:flex;flex-direction:column;gap:10px' }, [el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الحالية' }), cur]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الجديدة' }), nw]), b]));
  }

  // ───────────── boot ─────────────
  UI.api('/api/admin/me').then(function (r) {
    S.csrf = r.csrf; S.me = r.user; S.demo = r.demo;
    return start();
  }).catch(function (e) {
    if (e.status === 401) renderLogin();
    else { clear(app); app.appendChild(el('div', { class: 'page' }, errorBox(e, function () { location.reload(); }))); }
  });
})();
