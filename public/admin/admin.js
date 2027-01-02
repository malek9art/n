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
  /**
   * حالة فارغة: أيقونة + عنوان + شرح + إجراء اختياري.
   * action: { label, icon, onClick } أو { label, icon, href } — أو مصفوفة منها (الأول أساسي).
   */
  function emptyState(title, text, ic, action) {
    var acts = action ? (Array.isArray(action) ? action : [action]).filter(Boolean) : [];
    return el('div', { class: 'empty', role: 'status' }, [
      el('span', { class: 'icon-badge empty-art' }, icon(ic || 'inbox', 24)),
      el('strong', { text: title }),
      text ? el('span', { class: 'empty-text', text: text }) : null,
      acts.length ? el('div', { class: 'empty-actions' }, acts.map(function (a, i) {
        var cls = 'btn btn-sm ' + (i === 0 ? 'btn-primary' : 'btn-secondary');
        var kids = [a.icon ? icon(a.icon, 16) : null, a.label];
        return a.href ? el('a', { class: cls, href: a.href }, kids) : el('button', { type: 'button', class: cls, onclick: a.onClick }, kids);
      })) : null,
    ]);
  }
  function panel(title, sub, body, opts) {
    opts = opts || {};
    return el('section', { class: 'card panel' + (opts.span ? ' span-2' : '') }, [
      el('div', { class: 'panel-head' }, [el('div', null, [el('h3', { text: title }), sub ? el('p', { text: sub }) : null]), opts.action || null]),
      body,
    ]);
  }
  /**
   * مؤشر أداء. opts (اختياري):
   *   tone: 'turq' | 'navy' | 'success' | 'warning' | 'danger' — لون الأيقونة
   *   trend: { pct, label, upIsGood=true } — نسبة التغير مقارنة بفترة سابقة (pct=null يعني لا بيانات للمقارنة)
   *   onClick: يجعل البطاقة قابلة للنقر (تصفية أو انتقال)
   */
  function kpi(label, ic, value, unit, sub, meterPct, meterCls, opts) {
    opts = opts || {};
    var trend = null;
    if (opts.trend) {
      var t = opts.trend, pct = t.pct;
      var dir = pct == null || Math.abs(pct) < 0.5 ? 'flat' : pct > 0 ? 'up' : 'down';
      var good = dir === 'flat' ? 'neutral' : ((dir === 'up') === (t.upIsGood !== false) ? 'good' : 'bad');
      var txt = pct == null ? 'لا بيانات سابقة' : (dir === 'flat' ? 'دون تغيير' : (pct > 0 ? '+' : '−') + fmt(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0) + '٪');
      trend = el('div', { class: 'kpi-trend is-' + good }, [
        el('span', { class: 'chip' }, [icon(dir === 'up' ? 'trendUp' : dir === 'down' ? 'trendDown' : 'minus', 14), el('span', { class: 'num', text: txt })]),
        t.label ? el('span', { class: 'kpi-trend-label', text: t.label }) : null,
      ]);
      if (t.title) trend.title = t.title;
    }
    var attrs = { class: 'card kpi' + (opts.tone ? ' tone-' + opts.tone : '') + (opts.onClick ? ' is-clickable' : '') };
    if (opts.onClick) {
      attrs.role = 'button'; attrs.tabindex = '0'; attrs.onclick = opts.onClick;
      attrs.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onClick(e); } };
    }
    return el('div', attrs, [
      el('div', { class: 'kpi-top' }, [el('span', { class: 'icon-badge' }, icon(ic, 19)), el('span', { class: 'kpi-label', text: label })]),
      el('div', { class: 'kpi-value' }, [value, unit ? el('small', { text: unit }) : null]),
      trend,
      sub ? el('div', { class: 'kpi-sub', text: sub }) : null,
      meterPct != null ? el('div', { class: 'meter ' + (meterCls || '') }, el('span', { style: 'width:' + Math.max(0, Math.min(100, meterPct)) + '%' })) : null,
    ]);
  }
  /** نسبة التغير بين قيمتين (null إن لم تكن هناك قيمة سابقة للمقارنة). */
  function pctChange(cur, prev) { return prev ? ((cur - prev) / prev) * 100 : (cur ? null : 0); }
  function scoreCell(avg) {
    if (avg == null) return el('span', { class: 'subtle', text: '—' });
    return el('span', { class: 'score' }, [fmt(avg, 1), el('span', { class: 'bar' }, el('span', { style: 'width:' + ((avg - 1) / 4 * 100) + '%;background:' + levelColor(avg) }))]);
  }
  function chartBox(cls) { var c = el('canvas'); return { box: el('div', { class: 'chart-box ' + (cls || '') }, c), canvas: c }; }
  function clickHint() { return el('p', { class: 'chart-hint' }, [icon('info', 14), 'انقر على أي عمود لعرض الإجابات المرتبطة به.']); }
  function pageHead(title, sub, actions) {
    return el('div', { class: 'page-head' }, [el('div', null, [el('h1', { text: title }), sub ? el('p', { text: sub }) : null]), actions ? el('div', { class: 'page-actions' }, actions) : null]);
  }
  /** حالة التحميل: مؤشر دوران (للتوافق مع الاختبارات) وهيكل عظمي يوحي بشكل الصفحة. */
  function loading() {
    var bones = el('div', { class: 'skeleton', 'aria-hidden': 'true' }, [
      el('div', { class: 'sk-row sk-kpis' }, [0, 1, 2, 3].map(function () { return el('div', { class: 'sk-block' }); })),
      el('div', { class: 'sk-block sk-tall' }),
    ]);
    return el('div', { class: 'empty is-loading', role: 'status', 'aria-live': 'polite' }, [
      el('div', { class: 'spinner', style: 'color:var(--turq)' }), el('span', { class: 'sr-only', text: 'جارٍ التحميل…' }), bones,
    ]);
  }
  /** حالة خطأ: رسالة واضحة + سبب محتمل + إعادة المحاولة. */
  function errorBox(e, retry) {
    var offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    var hint = offline ? 'يبدو أن الجهاز غير متصل بالإنترنت. تحقق من الاتصال ثم أعد المحاولة.'
      : e && e.status >= 500 ? 'حدث خطأ في الخادم. إن تكرر، أبلغ مسؤول النظام.'
        : e && e.status === 403 ? 'حسابك لا يملك صلاحية هذا القسم.' : null;
    return el('div', { class: 'card panel error-state', role: 'alert' }, [
      el('span', { class: 'icon-badge' }, icon(offline ? 'wifiOff' : 'alert', 24)),
      el('div', { class: 'error-body' }, [
        el('strong', { text: (e && e.message) || 'تعذّر تحميل البيانات.' }),
        hint ? el('span', { class: 'muted', text: hint }) : null,
        retry ? el('div', null, el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: retry }, [icon('refresh', 16), 'إعادة المحاولة'])) : null,
      ]),
    ]);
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
      el('img', { src: '/assets/logo-144.png', alt: 'شعار أبو حذيفة للصرافة والتحويلات', width: 72, height: 72 }),
      el('div', null, [el('h2', { text: 'لوحة تحكم الإدارة' }), el('p', { class: 'muted', text: 'الدخول مخصص للمخوّلين فقط. كل العمليات تُسجّل.' })]),
      err,
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'username', text: 'اسم المستخدم' }), user]),
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'password', text: 'كلمة المرور' }), pass]),
      btn,
      S.demo || (window.APP_CONFIG && APP_CONFIG.demo) ? el('div', { class: 'alert alert-warning' }, [icon('info', 18), el('span', { text: 'نسخة تجريبية: owner أو manager أو analyst أو clerk أو hrofficer أو custodian — كلمة المرور Demo-Pass-2026' })]) : null,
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
        el('div', { class: 'brand' }, [el('img', { src: '/assets/logo-144.png', alt: '', width: 44, height: 44 }), el('div', null, [el('strong', { text: 'أبو حذيفة للصرافة والتحويلات', style: 'display:block' }), el('span', { text: 'ABU HUDHAIFA EXCHANGE & REMITTANCES', style: 'font-size:11px;letter-spacing:.06em' })])]),
        el('div', null, [
          el('span', { class: 'login-eyebrow' }, [icon('shield', 15), 'لوحة التحكم الداخلية']),
          el('h1', { text: 'منصة واحدة لإدارة العملاء والموظفين والعهد.' }),
          el('p', { text: 'فتح حسابات العملاء ومراجعتها، وشؤون الموظفين والحضور والرواتب، والعهد والأصول، واستبيانات رضا الموظفين — بصلاحيات منفصلة لكل قسم.' }),
          el('div', { class: 'login-feats' }, [
            el('div', null, [icon('id', 18), 'سجلات العملاء ومستنداتهم وتقارير PDF']),
            el('div', null, [icon('users', 18), 'الموارد البشرية والحضور والرواتب']),
            el('div', null, [icon('shield', 18), 'صلاحيات حسب الدور وسجل تدقيق لكل عملية']),
          ]),
        ]),
        el('span', { class: 'login-foot', text: 'نظام داخلي — جميع البيانات سرية' }),
      ]),
    ]));
    user.focus();
  }

  function start() {
    // مستخدم «سجلات العملاء فقط» لا يحمّل الاستبيانات إطلاقاً
    var surveysP = can('view_analytics') ? api('/surveys') : Promise.resolve({ items: [] });
    return surveysP.then(function (r) {
      S.surveys = r.items;
      var saved = Number(localStorage.getItem('hs_survey'));
      var open = S.surveys.filter(function (s) { return s.status === 'open'; })[0];
      S.surveyId = (S.surveys.some(function (s) { return s.id === saved; }) ? saved : (open || S.surveys[0] || {}).id) || null;
      renderShell();
      route();
      if (can('view_analytics')) startLive();
      refreshCustomerBadge();
      if (window.AdminHR && window.AdminHR.refreshBadge) window.AdminHR.refreshBadge();
      if (window.PwaInstall && !S.bannerShown) { S.bannerShown = true; PwaInstall.banner({ delay: 6000 }); }
    });
  }

  // ───────────── shell ─────────────
  // مساحتا عمل منفصلتان: الاستبيانات والتحليلات | سجلات العملاء. العناصر العامة (ws: 'common') تظهر في الاثنتين.
  var WORKSPACES = [
    { id: 'surveys', label: 'الاستبيانات والتحليلات', short: 'الاستبيان', sub: 'استبيان رضا الموظفين', icon: 'chart', home: 'overview', perm: 'view_analytics' },
    { id: 'customers', label: 'سجلات العملاء', short: 'العملاء', sub: 'طلبات فتح الحساب والأرشيف', icon: 'id', home: 'customers', perm: 'view_customers' },
    { id: 'hr', label: 'الموارد البشرية', short: 'الموارد', sub: 'الموظفون والدوام والطلبات والعقود والرواتب', icon: 'briefcase', home: 'hr-home', perm: 'view_hr' },
    { id: 'assets', label: 'العهد والأصول', short: 'العهد', sub: 'الأصول الثابتة وعهد الموظفين', icon: 'store', home: 'assets-home', perm: 'view_assets' },
    { id: 'agents', label: 'إدارة المناديب', short: 'المناديب', sub: 'التحصيل والإيداع وعهد المناديب', icon: 'smartphone', home: 'agents-home', perm: 'view_agents' },
  ];
  var NAV = [
    { group: 'النتائج', ws: 'surveys' },
    { id: 'overview', label: 'نظرة عامة', icon: 'home', perm: 'view_analytics', ws: 'surveys' },
    { id: 'analytics', label: 'التحليلات والإحصائيات', icon: 'chart', perm: 'view_analytics', ws: 'surveys' },
    { id: 'responses', label: 'إجابات الموظفين', icon: 'table', perm: 'view_responses', ws: 'surveys' },
    { id: 'followups', label: 'المتابعات الشخصية', icon: 'message', perm: 'view_identities', ws: 'surveys' },
    { id: 'nominations', label: 'العلاقات الإيجابية', icon: 'heart', perm: 'view_analytics', ws: 'surveys' },
    { id: 'food', label: 'تحليل التغذية', icon: 'food', perm: 'view_analytics', ws: 'surveys' },
    { id: 'challenges', label: 'التحديات والملاحظات', icon: 'alert', perm: 'view_analytics', ws: 'surveys' },
    { id: 'insights', label: 'التوصيات الذكية', icon: 'sparkles', perm: 'view_analytics', ws: 'surveys' },
    { group: 'إدارة الاستبيان', ws: 'surveys' },
    { id: 'manage', label: 'إدارة الاستبيانات', icon: 'edit', perm: 'manage_survey', ws: 'surveys' },
    { id: 'links', label: 'رابط الاستبيان', icon: 'link', perm: 'view_analytics', ws: 'surveys' },
    { group: 'العملاء', ws: 'customers' },
    { id: 'customers', label: 'سجلات العملاء', icon: 'id', perm: 'view_customers', ws: 'customers' },
    { id: 'customer-links', label: 'رابط نموذج فتح الحساب', icon: 'link', perm: 'view_customers', ws: 'customers' },
    { group: 'الموارد البشرية', ws: 'hr' },
    { id: 'hr-home', label: 'لوحة الموارد البشرية', icon: 'home', perm: 'view_hr', ws: 'hr' },
    { id: 'hr-requests', label: 'طلبات الموظفين', icon: 'list', perm: 'view_hr', ws: 'hr' },
    { id: 'hr-notify', label: 'الإشعارات والتعاميم', icon: 'bell', perm: 'view_hr', ws: 'hr' },
    { group: 'الموظفون', ws: 'hr' },
    { id: 'hr-employees', label: 'ملفات الموظفين وحسابات البوابة', icon: 'users', perm: 'view_hr', ws: 'hr' },
    { id: 'employees', label: 'الأقسام ورموز الاستبيان', icon: 'building', perm: 'manage_employees', ws: 'hr' },
    { id: 'hr-contracts', label: 'عقود العمل', icon: 'signature', perm: 'view_hr', ws: 'hr' },
    { id: 'hr-links', label: 'رابط بوابة الموظف', icon: 'link', perm: 'view_hr', ws: 'hr' },
    { group: 'الدوام', ws: 'hr' },
    { id: 'hr-attendance', label: 'الحضور والانصراف', icon: 'clock', perm: 'view_hr', ws: 'hr' },
    { id: 'hr-schedule', label: 'جداول الدوام', icon: 'calendar', perm: 'view_hr', ws: 'hr' },
    { id: 'hr-shifts', label: 'الورديات والحضور', icon: 'qr', perm: 'view_hr', ws: 'hr' },
    { group: 'الرواتب', ws: 'hr' },
    { id: 'hr-payroll', label: 'مسيّر الرواتب', icon: 'wallet', perm: 'view_salaries', ws: 'hr' },
    { group: 'الإعدادات', ws: 'hr' },
    { id: 'hr-settings', label: 'قالب العقد والإعدادات', icon: 'settings', perm: 'view_hr', ws: 'hr' },
    { group: 'العهد والأصول', ws: 'assets' },
    { id: 'assets-home', label: 'لوحة العهد والأصول', icon: 'home', perm: 'view_assets', ws: 'assets' },
    { id: 'assets', label: 'سجل الأصول الثابتة', icon: 'database', perm: 'view_assets', ws: 'assets' },
    { id: 'custody', label: 'العهد لدى الموظفين', icon: 'key', perm: 'view_assets', ws: 'assets' },
    { group: 'المناديب', ws: 'agents' },
    { id: 'agents-home', label: 'لوحة المناديب', icon: 'home', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-list', label: 'المناديب والربط', icon: 'users', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-tx', label: 'سجل العمليات', icon: 'list', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-perf', label: 'تقرير الأداء', icon: 'chart', perm: 'view_agents', ws: 'agents' },
    { group: 'المتابعة', ws: 'agents' },
    { id: 'agents-alerts', label: 'التنبيهات', icon: 'bell', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-banks', label: 'البنوك والسقوف', icon: 'wallet', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-statements', label: 'كشوف الشركات والبنوك', icon: 'file', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-debtors', label: 'المديونون', icon: 'database', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-issues', label: 'الإيداعات الفاشلة والتحويلات', icon: 'alert', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-master', label: 'البيانات الأساسية', icon: 'database', perm: 'view_agents', ws: 'agents' },
    { id: 'agents-journal', label: 'القيود والإقفال اليومي', icon: 'file', perm: 'journal_agents', ws: 'agents' },
    { id: 'agents-operators', label: 'مشغّلو العمليات', icon: 'key', perm: 'manage_admins', ws: 'agents' },
    { id: 'agents-yearclose', label: 'الإقفال السنوي', icon: 'lock', perm: 'manage_admins', ws: 'agents' },
    { id: 'agents-archive', label: 'عارض الأرشيف', icon: 'database', perm: 'manage_admins', ws: 'agents' },
    { group: 'النظام', ws: 'common' },
    { id: 'admins', label: 'المستخدمون والصلاحيات', icon: 'key', perm: 'manage_admins', ws: 'common' },
    { id: 'logs', label: 'سجل العمليات', icon: 'log', perm: 'view_logs', ws: 'common' },
    { id: 'settings', label: 'الإعدادات والنسخ الاحتياطي', icon: 'settings', perm: 'manage_settings', ws: 'common' },
  ];
  function myWorkspaces() { return WORKSPACES.filter(function (w) { return can(w.perm); }); }
  function currentWs() {
    var mine = myWorkspaces();
    if (!S.ws || !mine.some(function (w) { return w.id === S.ws; })) {
      var saved = null; try { saved = localStorage.getItem('hs_ws'); } catch (e) { /* ignore */ }
      S.ws = (mine.filter(function (w) { return w.id === saved; })[0] || mine[0] || WORKSPACES[0]).id;
    }
    return S.ws;
  }
  function wsHome(id) { return (WORKSPACES.filter(function (w) { return w.id === id; })[0] || WORKSPACES[0]).home; }

  var shell = {};
  /**
   * الهيكل (النموذج ب): عمود أيقونات كحلي داكن لمساحات العمل + قائمة جانبية كحلية لصفحات المساحة الحالية،
   * وشريط علوي يندمج مع الشريط الكحلي في رأس الصفحة. على الجوال: شريط تنقل سفلي عائم + قائمة منزلقة.
   */
  function renderShell() {
    clear(app);
    var mine = myWorkspaces();
    var multi = mine.length > 1;
    var wsTitle = el('h2', { class: 'side-ws-title' });
    var brandSub = el('span', { class: 'side-ws-sub' });
    var nav = el('nav', { class: 'sidebar' + (multi ? ' has-rail' : ''), id: 'sidebar', 'aria-label': 'التنقل الرئيسي' });
    var wsSwitch = null;
    if (multi) {
      wsSwitch = el('div', { class: 'ws-switch', role: 'tablist', 'aria-label': 'مساحة العمل', 'aria-orientation': 'vertical' });
      mine.forEach(function (w) {
        wsSwitch.appendChild(el('button', { type: 'button', class: 'ws-tab', role: 'tab', title: w.label, 'aria-label': w.label, dataset: { ws: w.id }, onclick: function () { if (S.ws !== w.id) { setWs(w.id); go(w.home); } } }, [icon(w.icon, 20), el('span', { text: w.short || w.label, 'aria-hidden': 'true' })]));
      });
      nav.appendChild(el('div', { class: 'rail' }, [
        el('img', { class: 'rail-logo', src: '/assets/logo-144.png', alt: 'أبو حذيفة للصرافة', width: 46, height: 46 }),
        wsSwitch,
      ]));
    }
    var panel = el('div', { class: 'side-panel' });
    nav.appendChild(panel);
    panel.appendChild(multi
      ? el('div', { class: 'side-head' }, [wsTitle, brandSub])
      : el('div', { class: 'side-brand' }, [el('img', { src: '/assets/logo-144.png', alt: '', width: 44, height: 44 }), el('div', null, [el('strong', { text: 'أبو حذيفة للصرافة' }), brandSub])]));
    var navList = el('div', { class: 'nav-list' });
    panel.appendChild(navList);
    NAV.forEach(function (n) {
      if (n.group) {
        var idx = NAV.indexOf(n), any = false;
        for (var j = idx + 1; j < NAV.length && !NAV[j].group; j++) if (can(NAV[j].perm)) any = true;
        if (any) navList.appendChild(el('div', { class: 'nav-group', text: n.group, dataset: { ws: n.ws } }));
        return;
      }
      if (!can(n.perm)) return;
      navList.appendChild(el('a', { class: 'nav-item', href: '#/' + n.id, dataset: { route: n.id, ws: n.ws } }, [icon(n.icon, 18), el('span', { text: n.label }), el('span', { class: 'nav-badge', hidden: true })]));
    });
    var themeBtn = el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تبديل الوضع الداكن/الفاتح', 'aria-label': 'تبديل الوضع الداكن' }, icon(document.documentElement.getAttribute('data-theme') === 'dark' ? 'sun' : 'moon', 18));
    themeBtn.addEventListener('click', function () {
      var t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', t);
      try { localStorage.setItem('hs_theme', t); } catch (e) { /* ignore */ }
      clear(themeBtn); themeBtn.appendChild(icon(t === 'dark' ? 'sun' : 'moon', 18));
      Charts.retheme();
    });
    panel.appendChild(el('div', { class: 'side-foot' }, [
      el('span', { class: 'avatar', text: initials(S.me.full_name) }),
      el('div', { class: 'who' }, [el('strong', { text: S.me.full_name }), el('span', { text: S.me.role_label })]),
      themeBtn,
      el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تسجيل الخروج', 'aria-label': 'تسجيل الخروج', onclick: logout }, icon('logout', 18)),
    ]));

    var select = el('select', { class: 'select input-sm survey-select', 'aria-label': 'اختيار الاستبيان' });
    fillSurveySelect(select);
    select.addEventListener('change', function () { S.surveyId = Number(select.value); localStorage.setItem('hs_survey', S.surveyId); startLive(); route(); });
    var live = el('span', { class: 'live off' }, [el('span', { class: 'pulse' }), el('span', { class: 'txt num', text: '—' })]);
    var menuBtn = el('button', { type: 'button', class: 'btn btn-ghost btn-icon mobile-menu', 'aria-label': 'القائمة', 'aria-controls': 'sidebar', 'aria-expanded': 'false', onclick: function () { setNavOpen(!nav.classList.contains('open')); } }, icon('menu', 20));
    // خلفية معتمة للقائمة الجانبية على الجوال: النقر خارج القائمة يغلقها
    var backdrop = el('div', { class: 'nav-backdrop', 'aria-hidden': 'true', onclick: function () { setNavOpen(false); } });
    var crumbWs = el('span', { class: 'crumb-ws' });
    var title = el('span', { class: 'crumb-page' });
    var crumbs = el('div', { class: 'page-title' }, [el('img', { class: 'top-logo', src: '/assets/logo-144.png', alt: '', width: 34, height: 34 }), crumbWs, el('span', { class: 'crumb-sep', 'aria-hidden': 'true', text: '‹' }), title]);
    var installBtn = window.PwaInstall ? PwaInstall.button({ className: 'btn btn-ghost btn-sm install-btn', label: 'تثبيت' }) : null;
    var me = el('span', { class: 'top-avatar', title: S.me.full_name + ' — ' + S.me.role_label, 'aria-hidden': 'true', text: initials(S.me.full_name) });
    var top = el('header', { class: 'topbar' }, [menuBtn, crumbs, el('span', { class: 'spacer' }), S.demo ? el('span', { class: 'badge demo-pill', text: 'بيانات تجريبية' }) : null, live, select, installBtn, me]);
    var page = el('main', { class: 'page', id: 'page', tabindex: '-1' });
    // شريط التنقل السفلي (الجوال): مساحات العمل + زر القائمة الكاملة
    var tabbar = null;
    if (multi) {
      tabbar = el('nav', { class: 'mtabbar', 'aria-label': 'مساحات العمل' });
      mine.forEach(function (w) {
        tabbar.appendChild(el('button', { type: 'button', class: 'mtab', dataset: { ws: w.id }, onclick: function () { if (S.ws !== w.id) { setWs(w.id); go(w.home); } else go(w.home); } }, [icon(w.icon, 20), el('span', { text: w.short || w.label })]));
      });
      tabbar.appendChild(el('button', { type: 'button', class: 'mtab', 'aria-controls': 'sidebar', onclick: function () { setNavOpen(!nav.classList.contains('open')); } }, [icon('menu', 20), el('span', { text: 'القائمة' })]));
    }
    document.body.classList.toggle('admin-tabs', !!tabbar);
    app.appendChild(el('div', { class: 'shell' + (multi ? ' has-rail' : '') }, [nav, backdrop, el('div', { class: 'content' }, [top, page]), tabbar]));
    shell = { nav: nav, select: select, live: live, page: page, title: title, crumbWs: crumbWs, wsTitle: wsTitle, brandSub: brandSub, wsSwitch: wsSwitch, tabbar: tabbar, menuBtn: menuBtn, top: top };
    setWs(currentWs());
    // ارتفاع الشريط الكحلي يتبع رأس الصفحة الحالية (يلتف على الجوال)، فيبقى النص الأبيض دائماً فوقه
    var content = page.parentNode;
    var syncHero = function () {
      var head = page.firstElementChild && page.firstElementChild.classList.contains('page-head') ? page.firstElementChild : null;
      var h = head ? Math.round(head.getBoundingClientRect().bottom - content.getBoundingClientRect().top + 78) : top.offsetHeight + 120;
      if (shell.heroH !== h) { shell.heroH = h; content.style.setProperty('--hero-h', h + 'px'); }
    };
    shell.syncHero = syncHero;
    if (window.ResizeObserver) new ResizeObserver(syncHero).observe(page);
    new MutationObserver(syncHero).observe(page, { childList: true });
  }
  // الشريط العلوي شفاف فوق الشريط الكحلي، ويصبح معتماً عند التمرير
  window.addEventListener('scroll', function () { if (shell.top) shell.top.classList.toggle('scrolled', window.scrollY > 8); }, { passive: true });
  window.addEventListener('resize', function () { if (shell.syncHero) shell.syncHero(); });
  /** فتح/إغلاق القائمة الجانبية على الشاشات الصغيرة مع تحديث حالة الإتاحة وإعادة التركيز. */
  function setNavOpen(open) {
    if (!shell) return;
    var was = shell.nav.classList.contains('open');
    shell.nav.classList.toggle('open', open);
    document.body.classList.toggle('nav-open', open);
    shell.menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && !was) { var a = shell.nav.querySelector('.nav-item.active') || shell.nav.querySelector('.nav-item'); if (a) a.focus(); }
    else if (!open && was && shell.nav.contains(document.activeElement)) shell.menuBtn.focus();
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && shell && shell.nav.classList.contains('open')) setNavOpen(false); });

  /** يبدّل مساحة العمل: يُظهر عناصر التنقل الخاصة بها فقط، ويُخفي محدد الاستبيان والمؤشر المباشر في مساحة العملاء. */
  function setWs(id) {
    S.ws = id;
    try { localStorage.setItem('hs_ws', id); } catch (e) { /* ignore */ }
    var w = WORKSPACES.filter(function (x) { return x.id === id; })[0];
    shell.brandSub.textContent = w ? w.sub : '';
    shell.wsTitle.textContent = w ? w.label : '';
    shell.crumbWs.textContent = w ? w.label : '';
    if (shell.tabbar) shell.tabbar.querySelectorAll('.mtab[data-ws]').forEach(function (n) { var on = n.dataset.ws === id; n.classList.toggle('active', on); if (on) n.setAttribute('aria-current', 'true'); else n.removeAttribute('aria-current'); });
    shell.nav.querySelectorAll('[data-ws]').forEach(function (n) {
      if (n.classList.contains('ws-tab')) { n.classList.toggle('active', n.dataset.ws === id); n.setAttribute('aria-selected', n.dataset.ws === id ? 'true' : 'false'); return; }
      n.hidden = !(n.dataset.ws === id || n.dataset.ws === 'common');
    });
    var surveysWs = id === 'surveys';
    shell.select.hidden = !surveysWs || !can('view_analytics');
    shell.live.hidden = !surveysWs || !can('view_analytics');
    document.body.dataset.ws = id;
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
      if (!S.me || !S.surveyId || document.hidden) return; // لا استعلام والتبويب في الخلفية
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
    S.liveTick = tick;
  }
  // عند العودة للتبويب: تحديث فوري بدل انتظار الدورة التالية
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.liveTimer && S.liveTick) S.liveTick(); });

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
    if (!location.hash || location.hash === '#' || location.hash === '#/') p.route = wsHome(currentWs());
    var def = NAV.filter(function (n) { return n.id === p.route; })[0];
    if (!def || !can(def.perm)) { p.route = wsHome(currentWs()); def = NAV.filter(function (n) { return n.id === p.route; })[0]; }
    if (!def || !can(def.perm)) { def = NAV.filter(function (n) { return n.id && can(n.perm); })[0]; p.route = def.id; }
    if (def.ws !== 'common' && def.ws !== S.ws) setWs(def.ws);
    if (location.hash.replace(/^#\/?/, '').split('?')[0] !== p.route) { try { history.replaceState(null, '', '#/' + p.route); } catch (e) { /* ignore */ } }
    S.route = p.route; S.params = p.params;
    if (shell.nav.classList.contains('open')) setNavOpen(false);
    shell.nav.querySelectorAll('.nav-item').forEach(function (a) {
      var on = a.dataset.route === p.route;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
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
      // اتجاه المشاركة: آخر 7 أيام مقارنة بالسبعة التي قبلها (من بيانات التوزيع اليومي نفسها)
      var DAY = 86400000, nowT = Date.now(), last7 = 0, prev7 = 0;
      a.timeline.forEach(function (t) {
        var age = nowT - Date.parse(t.day + 'T12:00:00');
        if (age < 7 * DAY) last7 += t.count; else if (age < 14 * DAY) prev7 += t.count;
      });
      var partTrend = a.timeline.length ? { pct: pctChange(last7, prev7), label: fmt(last7) + ' مشاركة خلال آخر 7 أيام' } : null;
      var canResp = can('view_responses');
      page.appendChild(el('div', { class: 'kpis' }, [
        kpi('إجمالي الموظفين', 'users', fmt(a.totals.employees), null, 'الموظفون النشطون في النظام', null, null, { tone: 'navy' }),
        kpi('أكملوا الاستبيان', 'check', fmt(a.totals.participants), null, 'المتبقون: ' + fmt(Math.max(0, a.totals.employees - a.totals.participants)), null, null,
          { tone: 'success', trend: partTrend, onClick: canResp ? function () { go('responses'); } : null }),
        kpi('نسبة المشاركة', 'chart', fmt(a.totals.participation_rate, 1), '٪', null, a.totals.participation_rate, a.totals.participation_rate >= 60 ? 'good' : a.totals.participation_rate >= 40 ? 'mid' : 'low'),
        kpi('متوسط الرضا الوظيفي', 'smile', c.satisfaction && c.satisfaction.avg != null ? fmt(c.satisfaction.avg, 2) : '—', '/ 5', c.satisfaction && c.satisfaction.n ? 'من ' + c.satisfaction.n + ' إجابة' : 'لا توجد بيانات', c.satisfaction ? c.satisfaction.score_pct : null, levelClass(c.satisfaction && c.satisfaction.avg)),
        kpi('تقييم بيئة العمل', 'building', c.environment && c.environment.avg != null ? fmt(c.environment.avg, 2) : '—', '/ 5', 'متوسط محور بيئة العمل', c.environment ? c.environment.score_pct : null, levelClass(c.environment && c.environment.avg)),
        kpi('الرضا عن التغذية', 'food', c.food.avg != null ? fmt(c.food.avg, 2) : '—', '/ 5', 'الجودة والكمية والتوقيت والتنوع', c.food.score_pct, levelClass(c.food.avg)),
        kpi('المقترحات الواردة', 'idea', fmt(c.suggestions), null, 'إجابات مفتوحة تتضمن مقترحات', null, null, { onClick: function () { go('insights'); } }),
        kpi('المشكلات والتحديات', 'alert', fmt(c.problems), null, fmt(c.problems_detail.text_answers) + ' نصية · ' + fmt(c.problems_detail.category_selections) + ' تصنيف', null, null,
          { tone: c.problems ? 'warning' : null, onClick: function () { go('challenges'); } }),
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
        var openDep = function () { go('responses', { department: d.id }); };
        tb.appendChild(el('tr', { class: 'clickable', tabindex: '0', onclick: openDep, onkeydown: function (e) { if (e.key === 'Enter') openDep(); } }, [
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
    function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); window.removeEventListener('hashchange', close); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    backdrop.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', close);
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
      // المتابعة الشخصية أعلى الإجابات (بعد حالة المراجعة) لتكون في متناول المراجِع
      if (d.identity_visible && can('view_identities')) {
        var rb = body.querySelector('.review-box');
        body.insertBefore(followupBox(d, onChange), rb ? rb.nextSibling : body.firstChild);
      }
      drawer.appendChild(tabs);
      drawer.appendChild(body);
    }).catch(function (e) { clear(drawer); drawer.appendChild(errorBox(e)); });
  }

  // ───────────── المتابعة الشخصية: رد الإدارة + أسئلة توضيح يجيب عنها الموظف من البوابة ─────────────
  var FOLLOWUP = { open: ['بانتظار إجابة الموظف', 'badge-warning'], answered: ['أجاب الموظف', 'badge-success'], closed: ['مغلقة', ''] };
  function followupCard(f, onClose) {
    var card = el('div', { class: 'fu-item' }, [
      el('div', { class: 'fu-head' }, [
        badge(FOLLOWUP, f.status),
        el('span', { class: 'subtle', text: fmtDate(f.created_at, true) + (f.created_by_name ? ' · ' + f.created_by_name : '') }),
        f.answered_at && f.questions ? el('span', { class: 'subtle', text: 'أجاب ' + fmtDate(f.answered_at, true) }) : null,
      ]),
      f.message ? el('div', { class: 'fu-msg' }, [el('span', { class: 'fu-label', text: 'رد الإدارة' }), el('p', { text: f.message })]) : null,
    ]);
    f.items.forEach(function (it, i) {
      card.appendChild(el('div', { class: 'qa long' }, [
        el('div', { class: 'q', text: (i + 1) + '. ' + it.question }),
        el('div', { class: 'a' + (it.answer ? '' : ' subtle'), text: it.answer || (f.status === 'closed' ? 'لم يُجب' : 'لم يُجب بعد') }),
      ]));
    });
    if (f.status !== 'closed' && can('review_responses')) {
      var b = el('button', { class: 'btn btn-ghost btn-sm', text: 'إغلاق المتابعة' });
      b.addEventListener('click', function () {
        UI.setBusy(b, true);
        api('/followups/' + f.id + '/close', { method: 'POST', body: {} }).then(function () { UI.toast('أُغلقت المتابعة.', 'success'); onClose(); })
          .catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(b, false); });
      });
      card.appendChild(el('div', { class: 'fu-actions' }, b));
    }
    return card;
  }
  function followupBox(d, onChange) {
    var box = el('section', { class: 'card answer-section fu-box' }, [el('h4', null, [icon('message', 18), 'المتابعة الشخصية'])]);
    var content = el('div', null, loading());
    box.appendChild(content);
    function load() {
      api('/responses/' + d.id + '/followups').then(function (r) {
        clear(content);
        if (!r.eligible) { content.appendChild(el('p', { class: 'subtle', text: r.reason })); return; }
        content.appendChild(el('p', { class: 'subtle', text: 'أرسل رداً للموظف وأسئلة لتوضيح ما لم يكن واضحاً في إجاباته. تصله في بوابة الموظف مع إشعار، ويجيب عنها هناك.' }));
        if (!r.has_portal_account) content.appendChild(el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: 'ليس لهذا الموظف حساب مفعّل في بوابة الموظف؛ أنشئ له حساباً من «ملفات الموظفين وحسابات البوابة» ليتمكن من القراءة والإجابة.' })]));
        r.items.forEach(function (f) { content.appendChild(followupCard(f, function () { load(); if (onChange) onChange(); })); });
        if (can('review_responses')) content.appendChild(followupForm(d, function () { load(); if (onChange) onChange(); }));
      }).catch(function (e) { clear(content); content.appendChild(errorBox(e, load)); });
    }
    load();
    return box;
  }
  function followupForm(d, done) {
    var msg = el('textarea', { class: 'textarea', maxlength: 2000, placeholder: 'رد الإدارة على الموظف (اختياري)', 'aria-label': 'رد الإدارة' });
    var list = el('div', { class: 'fu-qs' });
    function addQ(v) {
      if (list.children.length >= 12) { UI.toast('الحد الأقصى 12 سؤالاً.', 'error'); return; }
      var inp = el('textarea', { class: 'textarea fu-q-input', maxlength: 500, rows: 2, placeholder: 'سؤال توضيحي' , 'aria-label': 'سؤال توضيحي' });
      inp.value = v || '';
      var rm = el('button', { type: 'button', class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'حذف السؤال' }, icon('x', 16));
      var row = el('div', { class: 'fu-q-row' }, [inp, rm]);
      rm.addEventListener('click', function () { row.remove(); });
      list.appendChild(row);
      return inp;
    }
    addQ('');
    var add = el('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, [icon('plus', 15), el('span', { text: 'إضافة سؤال' })]);
    add.addEventListener('click', function () { var i = addQ(''); if (i) i.focus(); });
    var send = el('button', { type: 'button', class: 'btn btn-primary btn-sm' }, [icon('message', 15), el('span', { text: 'إرسال للموظف' })]);
    send.addEventListener('click', function () {
      var qs = Array.prototype.map.call(list.querySelectorAll('.fu-q-input'), function (x) { return x.value.trim(); }).filter(Boolean);
      if (!msg.value.trim() && !qs.length) { UI.toast('اكتب الرد أو سؤالاً واحداً على الأقل.', 'error'); return; }
      UI.modal({
        title: 'إرسال المتابعة إلى ' + d.display_name,
        body: el('p', { text: 'سيصل الرد' + (qs.length ? ' و' + qs.length + ' من الأسئلة' : '') + ' إلى الموظف في بوابة الموظف مع إشعار. لا يمكن التراجع عن الإرسال، لكن يمكنك إغلاق المتابعة لاحقاً.' }),
        actions: [
          { label: 'إلغاء', class: 'btn-ghost' },
          { label: 'إرسال', class: 'btn-primary', onClick: function () {
            return api('/responses/' + d.id + '/followups', { method: 'POST', body: { message: msg.value, questions: qs } })
              .then(function (r) { UI.toast(r.has_portal_account ? 'أُرسلت المتابعة إلى الموظف.' : 'حُفظت المتابعة، لكن الموظف ليس لديه حساب مفعّل في البوابة بعد.', r.has_portal_account ? 'success' : 'error'); done(); })
              .catch(function (e) { UI.toast(e.message, 'error'); return false; });
          } },
        ],
      });
    });
    return el('div', { class: 'fu-form' }, [el('strong', { text: 'متابعة جديدة' }), msg, el('span', { class: 'fu-label', text: 'أسئلة التوضيح' }), list, el('div', { class: 'fu-actions' }, [add, send])]);
  }

  // ───────────── صفحة كل المتابعات ─────────────
  PAGES.followups = function (page) {
    getAnalytics().then(function (a) {
      var status = '';
      clear(page);
      page.appendChild(pageHead('المتابعات الشخصية', 'ردود الإدارة وأسئلة التوضيح المرسلة للموظفين بعد الاستبيان، وإجاباتهم. افتح أي إجابة من «إجابات الموظفين» لإرسال متابعة جديدة.'));
      if (a.survey.identity_mode === 'anonymous') { page.appendChild(emptyState('غير متاحة لهذا الاستبيان', 'الاستبيان مجهول الهوية؛ لا يمكن مراسلة أصحاب الإجابات.', 'eye')); return; }
      var kpis = el('div', { class: 'grid grid-3 fu-kpis' });
      var seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'تصفية المتابعات' });
      var card = el('div', { class: 'card' });
      page.appendChild(kpis);
      page.appendChild(el('div', { class: 'card filters' }, seg));
      page.appendChild(card);
      [['', 'الكل'], ['open', 'بانتظار الإجابة'], ['answered', 'أجاب الموظف'], ['closed', 'مغلقة']].forEach(function (o) {
        var b = el('button', { type: 'button', class: 'btn btn-sm ' + (o[0] === status ? 'btn-primary' : 'btn-ghost'), text: o[1] });
        b.addEventListener('click', function () { status = o[0]; Array.prototype.forEach.call(seg.children, function (x) { x.className = 'btn btn-sm btn-ghost'; }); b.className = 'btn btn-sm btn-primary'; load(); });
        seg.appendChild(b);
      });
      function load() {
        clear(card); card.appendChild(loading());
        api('/surveys/' + a.survey.id + '/followups' + (status ? '?status=' + status : '')).then(function (r) {
          clear(kpis);
          kpis.appendChild(kpi('بانتظار إجابة الموظف', 'clock', r.counts.open));
          kpis.appendChild(kpi('أجاب الموظف', 'check', r.counts.answered));
          kpis.appendChild(kpi('مغلقة', 'inbox', r.counts.closed));
          clear(card);
          if (!r.items.length) { card.appendChild(emptyState('لا توجد متابعات', 'افتح إجابة موظف من «إجابات الموظفين» واكتب له رداً وأسئلة توضيح.', 'message')); return; }
          var tb = el('tbody');
          r.items.forEach(function (f) {
            var tr = el('tr', { class: 'clickable', tabindex: '0' }, [
              el('td', { class: 'cell-main', 'data-label': 'الموظف' }, [el('strong', { text: f.employee_name }), el('div', { class: 'subtle', text: [f.employee_number, f.job_title].filter(Boolean).join(' · ') })]),
              el('td', { 'data-label': 'الحالة' }, badge(FOLLOWUP, f.status)),
              el('td', { class: 'num', 'data-label': 'الإجابات', text: f.question_count ? f.answer_count + ' / ' + f.question_count : 'رد فقط' }),
              el('td', { 'data-label': 'أُرسلت', text: fmtDate(f.created_at, true) }),
              el('td', { 'data-label': 'أجاب', text: f.answered_at && f.question_count ? fmtDate(f.answered_at, true) : '—' }),
            ]);
            var open = function () { openResponse(f.response_id, load); };
            tr.addEventListener('click', open);
            tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
            tb.appendChild(tr);
          });
          card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table table-stack' }, [
            el('thead', null, el('tr', null, ['الموظف', 'الحالة', 'الإجابات', 'أُرسلت', 'أجاب'].map(function (h) { return el('th', { text: h }); }))), tb,
          ])));
        }).catch(function (e) { clear(card); card.appendChild(errorBox(e, load)); });
      }
      load();
    }).catch(function (e) { clear(page); page.appendChild(errorBox(e)); });
  };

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
        var sub = 'عدد الترشيحات ' + n.total_nominations + ' من ' + n.participants + ' مشارك · فضّل عدم الإجابة: ' + n.prefer_not + (n.unanswered ? ' · بلا إجابة: ' + n.unanswered : '') + (n.excluded_deleted ? ' · مستبعد (موظف محذوف): ' + n.excluded_deleted : '');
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
      var csv = 'الرقم الوظيفي,الاسم,القسم,رمز الاستبيان\n' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\n');
      var tb = el('tbody', null, rows.slice(0, 200).map(function (r) { return el('tr', null, [el('td', { text: r[0] }), el('td', { text: r[1] }), el('td', { text: r[2] }), el('td', { class: 'code-list', text: r[3] })]); }));
      return UI.modal({ title: title, wide: true, body: el('div', null, [
        el('div', { class: 'alert alert-warning', style: 'margin-bottom:12px' }, [icon('lock', 18), el('span', { text: 'رموز الاستبيان تُعرض مرة واحدة فقط ولا تُحفظ في النظام إلا كبصمة مشفّرة. نزّلها الآن ووزّعها على الموظفين بشكل فردي، ثم احذف الملف. (هذه الرموز للاستبيان فقط، وليست كلمة مرور بوابة الموظف.)' })]),
        el('div', { class: 'table-wrap', style: 'max-height:50vh' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الرقم', 'الاسم', 'القسم', 'رمز الاستبيان'].map(function (h) { return el('th', { text: h }); }))), tb])),
      ]), actions: [{ label: 'تنزيل CSV', class: 'btn-primary', onClick: function () { download('access-codes-' + new Date().toISOString().slice(0, 10) + '.csv', csv); return false; } }, { label: 'إغلاق', class: 'btn-ghost' }] });
    }
    function draw(emps, deps) {
      clear(page);
      var addBtn = el('button', { class: 'btn btn-primary btn-sm' }, [icon('plus', 16), 'إضافة موظف']);
      addBtn.addEventListener('click', function () { employeeDialog(null, deps, load, codesDialog); });
      var importBtn = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('upload', 16), 'استيراد CSV']);
      importBtn.addEventListener('click', function () { importDialog(load, codesDialog); });
      var codesBtn = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('key', 16), 'رموز الاستبيان']);
      codesBtn.addEventListener('click', function () {
        UI.modal({ title: 'إنشاء رموز الاستبيان', body: 'رمز الاستبيان يُستخدم لدخول استبيان رضا الموظفين فقط. اختر: إنشاء رموز للموظفين الذين ليس لديهم رمز فقط، أو إعادة إنشاء رموز جميع الموظفين النشطين (تُلغى الرموز القديمة).', actions: [
          { label: 'لمن ليس لديهم رمز', class: 'btn-primary', value: 'missing' }, { label: 'إعادة إنشاء للجميع', class: 'btn-danger', value: 'all' }, { label: 'إلغاء', class: 'btn-ghost' }] }).then(function (v) {
          if (!v) return;
          api('/employees/access-codes', { method: 'POST', body: { only_missing: v === 'missing' } }).then(function (r) { codesDialog(r.items, 'رموز الاستبيان (' + r.items.length + ')'); load(); }).catch(function (e) { UI.toast(e.message, 'error'); });
        });
      });
      var participated = emps.filter(function (e) { return e.participated; }).length;
      var active = emps.filter(function (e) { return e.is_active; }).length;
      var noAccount = emps.filter(function (e) { return e.is_active && !e.has_account; });
      var headBtns = [addBtn, importBtn, codesBtn];
      if (can('manage_portal') && KIT.portalAccounts) {
        var accBtn = el('button', { class: 'btn btn-secondary btn-sm' }, [icon('user', 16), 'حسابات البوابة']);
        accBtn.addEventListener('click', function () { KIT.portalAccounts(null, load); });
        headBtns.push(accBtn);
      }
      page.appendChild(pageHead('الأقسام ورموز الاستبيان', active + ' موظف نشط · ' + participated + ' شاركوا في الاستبيان المحدد · ' + deps.length + ' قسم/فرع', headBtns));
      page.appendChild(el('div', { class: 'alert alert-info', style: 'margin-bottom:14px' }, [icon('info', 18), el('span', { text: 'لكل موظف وسيلتا دخول مختلفتان: «رمز الاستبيان» لدخول الاستبيان فقط، و«حساب البوابة» (الرقم الوظيفي + كلمة مرور) لدخول بوابة الموظف: الحضور والطلبات والإشعارات. ' + (noAccount.length ? noAccount.length + ' موظف نشط بلا حساب في البوابة.' : 'كل الموظفين النشطين لديهم حساب في البوابة.') })]));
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
            el('td', null, e.has_account ? el('span', { class: 'badge badge-success', text: 'لديه حساب' })
              : (e.is_active && can('manage_portal') && KIT.portalAccounts) ? el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { KIT.portalAccounts([e.id], load); } }, [icon('plus', 14), 'إنشاء حساب'])
                : el('span', { class: 'subtle', text: 'بلا حساب' })),
            el('td', null, e.participated ? badge({ a: ['شارك', 'badge-info'] }, 'a') : el('span', { class: 'subtle', text: '—' })),
            el('td', null, el('div', { style: 'display:flex;gap:2px' }, [
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل', onclick: function () { employeeDialog(e, deps, load, codesDialog); } }, icon('edit', 15)),
              el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'رمز استبيان جديد', onclick: function () { api('/employees/access-codes', { method: 'POST', body: { ids: [e.id] } }).then(function (r) { codesDialog(r.items, 'رمز استبيان جديد'); load(); }).catch(function (er) { UI.toast(er.message, 'error'); }); } }, icon('key', 15)),
              el('button', { class: 'btn btn-danger-ghost btn-icon btn-sm', title: 'حذف', onclick: function () { UI.confirm('حذف الموظف «' + e.full_name + '» نهائياً', 'سيُحذف الموظف وتُحذف معه إجاباته المرتبطة باسمه وكل الترشيحات التي حصل عليها، ولن تُحتسب في أي تحليل. لا يمكن التراجع. (للإيقاف المؤقت استخدم التعديل بدلاً من الحذف.)', 'حذف نهائي', true).then(function (ok) { if (ok) api('/employees/' + e.id, { method: 'DELETE' }).then(function (r) { var p = r.purged || {}; UI.toast('تم حذف الموظف' + ((p.responses || p.nominations) ? ' مع ' + (p.responses || 0) + ' إجابة و' + (p.nominations || 0) + ' ترشيح.' : '.'), 'success'); load(); }).catch(function (er) { UI.toast(er.message, 'error'); }); }); } }, icon('trash', 15)),
            ])),
          ]));
        });
        card.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['الموظف', 'المسمى', 'القسم/الفرع', 'الحالة', 'رمز الاستبيان', 'حساب البوابة', 'المشاركة', ''].map(function (h) { return el('th', { text: h }); }))), tb])));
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
    var portal = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'إنشاء حساب بوابة الموظف الآن (كلمة مرور مؤقتة)']);
    portal.querySelector('input').checked = true;
    var withPortal = !e && can('manage_portal');
    UI.modal({ title: e ? 'تعديل بيانات الموظف' : 'إضافة موظف', body: el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الرقم الوظيفي' }), num]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الاسم الكامل' }), name]),
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'المسمى الوظيفي' }), title]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'القسم/الفرع' }), dep]),
      e ? el('div', { class: 'field full' }, active) : null,
      withPortal ? el('div', { class: 'field full' }, portal) : null,
    ]), actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
      var body = { employee_number: num.value, full_name: name.value, job_title: title.value, department_id: dep.value ? Number(dep.value) : null };
      if (withPortal) body.create_portal = portal.querySelector('input').checked;
      if (e) body.is_active = active.querySelector('input').checked;
      return api(e ? '/employees/' + e.id : '/employees', { method: e ? 'PATCH' : 'POST', body: body }).then(function (r) {
        UI.toast('تم الحفظ.', 'success');
        reload();
        var showPortal = function () { if (r.portal && KIT.portalCredentials) KIT.portalCredentials(r.portal); };
        if (!e && r.access_code) setTimeout(function () { codesDialog([{ employee_number: body.employee_number, full_name: body.full_name, department: (deps.filter(function (d) { return d.id === body.department_id; })[0] || {}).name, access_code: r.access_code }], 'رمز استبيان الموظف الجديد').then(showPortal); }, 50);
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
      el('div', { class: 'alert alert-info' }, [icon('info', 18), el('span', { text: 'الأعمدة بالترتيب: الرقم الوظيفي، الاسم الكامل، المسمى الوظيفي، القسم أو الفرع. يُحدَّث الموظف إذا كان رقمه موجوداً، وتُنشأ الأقسام الجديدة تلقائياً، وتُولَّد رموز استبيان للموظفين الجدد. حسابات البوابة تُنشأ بعد الاستيراد من زر «حسابات البوابة».' })]),
      file, text,
    ]), actions: [{ label: 'استيراد', class: 'btn-primary', onClick: function () {
      return api('/employees/import', { method: 'POST', body: { csv: text.value } }).then(function (r) {
        UI.toast('أضيف ' + r.created + ' وحُدّث ' + r.updated + (r.errors.length ? ' · أخطاء: ' + r.errors.length : ''), r.errors.length ? 'error' : 'success');
        reload();
        if (r.new_codes.length) setTimeout(function () { codesDialog(r.new_codes, 'رموز استبيان الموظفين الجدد (' + r.new_codes.length + ')'); }, 50);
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
          panel('مالك النظام', null, el('p', { class: 'muted', text: 'كل الصلاحيات في كل المساحات: المستخدمون، الإعدادات، النسخ الاحتياطي، التحليل الخارجي، حذف سجلات العملاء، والرواتب.' })),
          panel('مدير', null, el('p', { class: 'muted', text: 'الاستبيانات: التحليلات، الإجابات بالأسماء، المراجعة، إدارة الاستبيان. العملاء: المراجعة والقبول/الرفض، التصدير. الموارد البشرية: الملفات والعقود وبوابة الموظف. الرواتب: رؤية الراتب وتعديله.' })),
          panel('محلل', null, el('p', { class: 'muted', text: 'اطلاع فقط: التحليلات المجمّعة دون أسماء، سجلات العملاء، وملفات الموارد البشرية دون الرواتب. لا تصدير ولا تعديل.' })),
        ]));
        page.appendChild(el('div', { class: 'card panel', style: 'margin-bottom:14px' }, el('p', { class: 'muted', style: 'margin:0' }, [icon('info', 14), ' نطاق الصلاحية يحدد المساحات التي يصل إليها المستخدم: الاستبيانات، سجلات العملاء، الموارد البشرية، والرواتب. من لا يملك نطاقاً لا يرى بياناته إطلاقاً، و«الرواتب» يكشف الرواتب في العقود ويتطلب نطاق الموارد البشرية. سجل العمليات متاح للمدير الذي يملك نطاقي الاستبيانات والعملاء.'])));
        var tb = el('tbody', null, r.items.map(function (u) {
          return el('tr', null, [
            el('td', null, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: initials(u.full_name) }), el('div', null, [el('span', { text: u.full_name }), el('small', { text: u.username, dir: 'ltr' })])])),
            el('td', null, el('span', { class: 'badge badge-navy', text: u.role_label })),
            el('td', null, el('div', { class: 'chips' }, (u.scope_labels || []).map(function (l) { return el('span', { class: 'badge', text: l }); }))),
            el('td', null, u.is_active ? badge({ a: ['نشط', 'badge-success'] }, 'a') : badge({ a: ['موقوف', 'badge'] }, 'a')),
            el('td', { class: 'num', text: u.last_login_at ? fmtDate(u.last_login_at, true) : '—' }),
            el('td', null, el('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'تعديل', onclick: function () { adminDialog(u, load); } }, icon('edit', 15))),
          ]);
        }));
        page.appendChild(el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [el('thead', null, el('tr', null, ['المستخدم', 'الدور', 'النطاق', 'الحالة', 'آخر دخول', ''].map(function (h) { return el('th', { text: h }); }))), tb]))));
      }).catch(function (e) { clear(page); page.appendChild(errorBox(e, load)); });
    }
    load();
  };

  function adminDialog(u, reload) {
    var username = el('input', { class: 'input', dir: 'ltr', value: u ? u.username : '', disabled: !!u, maxlength: 60 });
    var name = el('input', { class: 'input', value: u ? u.full_name : '', maxlength: 120 });
    var role = el('select', { class: 'select' }, [['owner', 'مالك النظام'], ['manager', 'مدير'], ['analyst', 'محلل']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    role.value = u ? u.role : 'manager';
    var SCOPE_OPTS = [['surveys', 'الاستبيانات والتحليلات'], ['customers', 'سجلات العملاء'], ['hr', 'الموارد البشرية'], ['payroll', 'الرواتب (يتطلب الموارد البشرية)'], ['assets', 'العهد والأصول الثابتة'], ['agents', 'إدارة المناديب'], ['agent_journal', 'القيود اليدوية والإقفال (يتطلب إدارة المناديب)']];
    var boxes = {};
    var scope = el('div', { class: 'scope-boxes' }, SCOPE_OPTS.map(function (o) {
      var cb = el('input', { type: 'checkbox', value: o[0] });
      boxes[o[0]] = cb;
      cb.checked = u ? (u.scopes || []).indexOf(o[0]) !== -1 : o[0] === 'customers';
      return el('label', { class: 'checkbox' }, [cb, el('span', { text: o[1] })]);
    }));
    function scopeValue() { return SCOPE_OPTS.map(function (o) { return o[0]; }).filter(function (k) { return boxes[k].checked; }); }
    var scopeHint = el('span', { class: 'hint' });
    function syncScope(ev) {
      var owner = role.value === 'owner';
      if (ev && ev.target === boxes.payroll && boxes.payroll.checked) boxes.hr.checked = true;
      if (ev && ev.target === boxes.hr && !boxes.hr.checked) boxes.payroll.checked = false;
      Object.keys(boxes).forEach(function (k) { if (owner) boxes[k].checked = true; boxes[k].disabled = owner; });
      var v = scopeValue();
      scopeHint.textContent = owner ? 'مالك النظام يصل إلى كل شيء دائماً.' : !v.length ? 'اختر نطاقاً واحداً على الأقل.' : 'لن يرى هذا المستخدم أي بيانات خارج النطاقات المحددة.' + (v.indexOf('hr') !== -1 && v.indexOf('payroll') === -1 ? ' الرواتب ستكون مخفية عنه.' : '');
    }
    role.addEventListener('change', syncScope); scope.addEventListener('change', syncScope); syncScope();
    var pass = el('input', { class: 'input', type: 'password', dir: 'ltr', autocomplete: 'new-password', placeholder: u ? 'اتركه فارغاً للإبقاء على كلمة المرور' : '' });
    var active = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'track' }), 'الحساب نشط']);
    active.querySelector('input').checked = u ? u.is_active : true;
    UI.modal({ title: u ? 'تعديل المستخدم' : 'مستخدم جديد', body: el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'اسم المستخدم' }), username]), el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الاسم الكامل' }), name]),
      el('div', { class: 'field' }, [el('label', { class: 'label', text: 'الدور' }), role]),
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'نطاق الصلاحية' }), scope, scopeHint]),
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'كلمة المرور' }), pass, el('span', { class: 'hint', text: '10 أحرف على الأقل، تتضمن أحرفاً وأرقاماً.' })]),
      u ? el('div', { class: 'field full' }, active) : null,
    ]), actions: [{ label: 'حفظ', class: 'btn-primary', onClick: function () {
      var body = { full_name: name.value, role: role.value, scopes: scopeValue() };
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
    employee_created: 'إضافة موظف', employee_updated: 'تعديل موظف', employee_deleted: 'حذف موظف نهائياً مع تحليلاته', employee_deactivated: 'إيقاف موظف', employees_purged_cleanup: 'تنظيف: حذف موظفين محذوفين سابقاً مع تحليلاتهم', employees_imported: 'استيراد موظفين', access_codes_generated: 'إنشاء رموز دخول',
    department_created: 'إضافة قسم', department_updated: 'تعديل قسم', department_deleted: 'حذف قسم', department_deactivated: 'إيقاف قسم',
    admin_created: 'إنشاء مستخدم', admin_created_cli: 'إنشاء مستخدم (سطر الأوامر)', admin_updated: 'تعديل مستخدم', ai_external_enabled: 'تفعيل التحليل الخارجي', ai_external_disabled: 'إيقاف التحليل الخارجي', backup_created: 'نسخة احتياطية',
    customer_viewed: 'الاطلاع على سجل عميل', customer_status_changed: 'تحديث حالة طلب فتح حساب', customer_created: 'إدخال طلب فتح حساب', customer_deleted: 'حذف سجل عميل',
    customer_document_viewed: 'الاطلاع على مستند عميل', customer_document_added: 'إرفاق مستند لعميل', customers_exported: 'تصدير سجلات العملاء',
    accounts_form_opened: 'فتح نموذج فتح الحساب', customer_whatsapp_sent: 'إرسال رسالة واتساب لعميل', customers_pdf: 'تنزيل سجلات العملاء PDF', accounts_form_closed: 'إيقاف نموذج فتح الحساب',
    hr_employee_created: 'إضافة موظف (الموارد البشرية)', hr_employee_updated: 'تعديل ملف موظف', hr_employee_viewed: 'الاطلاع على ملف موظف',
    hr_document_added: 'إرفاق مستند موظف', hr_document_updated: 'تعديل مستند موظف', hr_document_deleted: 'حذف مستند موظف', hr_document_viewed: 'الاطلاع على مستند موظف',
    hr_contract_created: 'إنشاء مسودة عقد', hr_contract_updated: 'تعديل مسودة عقد', hr_contract_deleted: 'حذف مسودة عقد', hr_contract_viewed: 'الاطلاع على عقد',
    hr_contract_activated: 'اعتماد عقد عمل', hr_contract_ended: 'إنهاء عقد عمل', hr_contract_renewed: 'تجديد عقد عمل', hr_contract_signed_uploaded: 'رفع عقد موقّع',
    portal_account_create: 'إنشاء حساب بوابة موظف', portal_account_reset: 'إعادة تعيين كلمة مرور موظف', portal_account_disable: 'إيقاف حساب بوابة موظف', portal_account_enable: 'تفعيل حساب بوابة موظف',
    hr_notification_sent: 'إرسال إشعار للموظفين', hr_request_viewed: 'الاطلاع على طلب موظف', hr_request_status: 'تغيير حالة طلب موظف', hr_request_comment: 'الرد على طلب موظف',
    hr_shift_saved: 'حفظ وردية', hr_shift_deleted: 'إيقاف/حذف وردية', hr_attendance_settings: 'تعديل قواعد الحضور', hr_holiday_added: 'إضافة إجازة رسمية', hr_holiday_deleted: 'حذف إجازة رسمية',
    hr_schedule_updated: 'تعديل جدول الدوام', hr_schedule_copied: 'نسخ جدول الدوام', hr_schedule_published: 'نشر جدول الدوام', hr_attendance_corrected: 'تصحيح حضور موظف', hr_kiosk_key_created: 'إنشاء رابط شاشة الحضور', portal_accounts_bulk: 'إنشاء حسابات بوابة الموظفين',
    payroll_run_created: 'إنشاء مسيّر رواتب', payroll_run_viewed: 'عرض مسيّر رواتب', payroll_run_recalculated: 'إعادة احتساب مسيّر رواتب', payroll_line_adjusted: 'تعديل راتب موظف في المسيّر',
    payroll_run_approved: 'اعتماد مسيّر رواتب', payroll_run_reopened: 'إعادة فتح مسيّر رواتب', payroll_run_deleted: 'حذف مسودة مسيّر رواتب', payroll_exported: 'تصدير مسيّر الرواتب للمحاسبة', hr_kiosk_key_revoked: 'إيقاف شاشة الحضور', hr_settings_updated: 'تعديل إعدادات الموارد البشرية',
    asset_created: 'إضافة أصل ثابت', asset_updated: 'تعديل أصل ثابت', asset_deleted: 'حذف أصل ثابت', assets_exported: 'تصدير سجل الأصول',
    asset_maintenance: 'إرسال أصل للصيانة', asset_repaired: 'عودة أصل من الصيانة', asset_lost: 'تسجيل أصل كمفقود', asset_disposed: 'استبعاد أصل', asset_restored: 'إعادة أصل للخدمة',
    custody_issued: 'تسليم عهدة لموظف', custody_returned: 'استلام عهدة من موظف', custody_lost: 'تسجيل عهدة كمفقودة',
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
        if (r.remote_db) {
          grid.appendChild(panel('النسخ الاحتياطي', 'قاعدة البيانات سحابية (PostgreSQL). نزّل نسخة من البيانات بصيغة JSON واحفظها في مكان آمن بشكل دوري. صور المستندات لا تُضمَّن في الملف وتبقى محفوظة في قاعدة البيانات.', el('div', null, [
            el('a', { class: 'btn btn-primary btn-sm', href: '/api/admin/backups/export.json' }, [icon('download', 16), 'تصدير نسخة البيانات']),
          ])));
        } else grid.appendChild(panel('النسخ الاحتياطي', 'نسخة تلقائية يومية (آخر 30 نسخة) في مجلد backups بجانب قاعدة البيانات.', el('div', null, [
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

  // ───────────── customers (account applications & archive) ─────────────
  var CSTATUS = { new: ['جديد', 'badge-info'], under_review: ['قيد المراجعة', 'badge-warning'], approved: ['مقبول', 'badge-success'], rejected: ['مرفوض', 'badge-danger'], archived: ['مؤرشف', 'badge'] };
  var ACCT_TYPE = { individual: 'فردي', business: 'تجاري' };
  var ID_TYPE = { national_id: 'بطاقة شخصية', passport: 'جواز سفر', residence: 'إقامة' };

  function refreshCustomerBadge() {
    if (!can('view_customers') || !shell.nav) return;
    api('/customers?status=new&page_size=5').then(function (r) {
      var b = shell.nav.querySelector('[data-route="customers"] .nav-badge');
      if (!b) return;
      b.textContent = String(r.stats.by_status.new);
      b.hidden = !r.stats.by_status.new;
    }).catch(function () { /* ignore */ });
  }

  PAGES.customers = function (page, params) {
    // فتح سجل بعينه مباشرة (#/customers?open=ID) — مثلاً بعد حفظ تعديل البيانات
    if (params && /^\d+$/.test(params.open || '')) {
      var openId = Number(params.open);
      params = Object.assign({}, params); delete params.open;
      try { history.replaceState(null, '', '#/customers'); } catch (e) { /* ignore */ }
      setTimeout(function () { openCustomer(openId, function () { load(); }); }, 0);
    }
    var f = Object.assign({ status: 'open', page: 1 }, params);
    var first = true;
    var listCard = el('div', { class: 'card' });
    var kpiWrap = el('div', { class: 'kpis kpis-5' });
    var tabs = el('div', { class: 'status-tabs', role: 'tablist', 'aria-label': 'تصفية حسب الحالة', 'data-scroll-x': '' });
    var formSwitch = null;
    var ctl = {}; // عناصر الفلاتر (لإعادة ضبطها)
    var FILTER_KEYS = ['q', 'account_type', 'branch', 'from', 'to'];
    function hasFilters() { return FILTER_KEYS.some(function (k) { return f[k]; }); }
    function query(keys) { return keys.filter(function (k) { return f[k] !== '' && f[k] != null; }).map(function (k) { return k + '=' + encodeURIComponent(f[k]); }).join('&'); }
    function clearFilters() {
      FILTER_KEYS.forEach(function (k) { f[k] = ''; if (ctl[k]) ctl[k].value = ''; });
      f.page = 1; load();
    }

    function load() {
      clear(listCard); listCard.appendChild(loading());
      api('/customers?' + query(Object.keys(f))).then(function (r) {
        if (first) { first = false; drawChrome(r); }
        drawKpis(r.stats);
        drawTabs(r.stats);
        if (formSwitch) formSwitch.checked = r.form_open;
        drawTable(r);
      }).catch(function (e) { if (first) { clear(page); page.appendChild(errorBox(e, load)); } else { clear(listCard); listCard.appendChild(errorBox(e, load)); } });
    }

    function drawChrome(r) {
      clear(page);
      var actions = [];
      if (can('manage_customers')) {
        actions.push(el('a', { class: 'btn btn-primary btn-sm', href: '/open-account?staff=1', target: '_blank', rel: 'noopener' }, [icon('plus', 16), 'إدخال طلب في الفرع']));
        formSwitch = el('input', { type: 'checkbox' });
        formSwitch.checked = r.form_open;
        formSwitch.addEventListener('change', function () {
          var want = formSwitch.checked;
          api('/customers/form-status', { method: 'POST', body: { open: want } })
            .then(function () { UI.toast(want ? 'تم فتح استقبال الطلبات عبر الرابط العام.' : 'تم إيقاف استقبال الطلبات عبر الرابط العام.', 'success'); })
            .catch(function (e) { formSwitch.checked = !want; UI.toast(e.message, 'error'); });
        });
        actions.push(el('label', { class: 'switch switch-pill' }, [formSwitch, el('span', { class: 'track' }), 'استقبال الطلبات عبر الرابط']));
      }
      if (can('export_customers')) {
        actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { pdfDialog(f); } }, [icon('file', 16), 'تنزيل PDF']));
        // التصدير يطابق ما يظهر في القائمة تماماً (الحالة + كل الفلاتر)
        actions.push(el('button', { class: 'btn btn-secondary btn-sm', onclick: function () { location.href = '/api/admin/customers/export.xlsx?' + query(['status'].concat(FILTER_KEYS)); } }, [icon('download', 16), 'تصدير Excel']));
      }
      page.appendChild(pageHead('سجلات العملاء', 'طلبات فتح الحساب الواردة من الرابط العام أو من الفروع، وأرشيف العملاء ومستنداتهم.', actions));
      page.appendChild(kpiWrap);
      page.appendChild(tabs);
      var search = el('input', { class: 'input', type: 'search', placeholder: 'بحث بالاسم أو الجوال أو رقم الهوية أو المرجع أو رقم الحساب…', value: f.q || '', 'aria-label': 'بحث في سجلات العملاء', enterkeyhint: 'search' });
      var type = el('select', { class: 'select', 'aria-label': 'نوع الحساب' }, [['', 'كل أنواع الحسابات'], ['individual', 'فردي'], ['business', 'تجاري']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      type.value = f.account_type || '';
      var br = el('select', { class: 'select', 'aria-label': 'الفرع' }, [el('option', { value: '', text: 'كل الفروع' })].concat(r.branches.map(function (b) { return el('option', { value: String(b.id), text: b.name }); })));
      br.value = f.branch || '';
      var from = el('input', { class: 'input', type: 'date', value: f.from ? String(f.from).slice(0, 10) : '', 'aria-label': 'من تاريخ' });
      var to = el('input', { class: 'input', type: 'date', value: f.to || '', 'aria-label': 'إلى تاريخ' });
      ctl = { q: search, account_type: type, branch: br, from: from, to: to };
      var clearBtn = el('button', { type: 'button', class: 'btn btn-ghost btn-sm filters-clear', hidden: !hasFilters(), onclick: clearFilters }, [icon('x', 14), 'مسح الفلاتر']);
      ctl.clearBtn = clearBtn;
      page.appendChild(el('div', { class: 'card filters', role: 'search' }, [
        el('div', { class: 'search' }, [icon('search', 16), search]),
        el('div', { class: 'filters-group' }, [icon('filter', 16), type, br]),
        el('div', { class: 'filters-group filters-dates' }, [el('span', { class: 'subtle', text: 'من' }), from, el('span', { class: 'subtle', text: 'إلى' }), to]),
        clearBtn,
      ]));
      page.appendChild(listCard);
      var reload = UI.debounce(function () { f.page = 1; load(); }, 300);
      search.addEventListener('input', function () { f.q = search.value.trim(); reload(); });
      [[type, 'account_type'], [br, 'branch'], [from, 'from'], [to, 'to']].forEach(function (p) { p[0].addEventListener('change', function () { f[p[1]] = p[0].value; f.page = 1; load(); }); });
    }

    function setStatus(v) { f.status = v; f.page = 1; load(); }
    function drawKpis(st) {
      clear(kpiWrap);
      var pending = st.by_status.new + st.by_status.under_review;
      var decided = st.by_status.approved + st.by_status.rejected;
      var rate = decided ? st.by_status.approved / decided * 100 : null;
      var vsLast = 'عن الشهر الماضي';
      var cards = [
        kpi('بانتظار الإجراء', 'clock', fmt(pending), null, fmt(st.by_status.new) + ' جديد · ' + fmt(st.by_status.under_review) + ' قيد المراجعة', null, null,
          { tone: pending ? 'warning' : 'success', onClick: function () { setStatus('open'); } }),
        kpi('طلبات هذا الشهر', 'growth', fmt(st.this_month), null, null, null, null,
          { tone: 'turq', trend: st.last_month_to_date != null ? { pct: pctChange(st.this_month, st.last_month_to_date), label: vsLast, title: 'مقارنة بنفس عدد الأيام من الشهر الماضي' } : null }),
        kpi('حسابات فُتحت هذا الشهر', 'check', fmt(st.approved_this_month), null, fmt(st.by_status.approved) + ' حساباً مفتوحاً إجمالاً', null, null,
          { tone: 'success', trend: st.approved_last_month_to_date != null ? { pct: pctChange(st.approved_this_month, st.approved_last_month_to_date), label: vsLast, title: 'مقارنة بنفس عدد الأيام من الشهر الماضي' } : null,
            onClick: function () { setStatus('approved'); } }),
        kpi('نسبة القبول', 'shield', rate == null ? '—' : fmt(rate, 0), rate == null ? null : '٪', decided ? fmt(st.by_status.rejected) + ' مرفوض من ' + fmt(decided) + ' طلباً مُبتّاً فيه' : 'لا توجد طلبات مُبتّ فيها بعد', rate, rate != null && rate >= 70 ? 'good' : null,
          { tone: 'navy', onClick: st.by_status.rejected ? function () { setStatus('rejected'); } : null }),
        kpi('إجمالي السجلات', 'id', fmt(st.total), null, fmt(st.by_status.archived) + ' مؤرشف', null, null, { tone: 'navy', onClick: function () { setStatus(''); } }),
      ];
      var active = { open: 0, approved: 2, rejected: 3, '': 4 }[f.status || ''];
      cards.forEach(function (c, i) { if (i === active) c.classList.add('is-active'); kpiWrap.appendChild(c); });
    }

    function drawTabs(st) {
      clear(tabs);
      [['open', 'بانتظار الإجراء', st.by_status.new + st.by_status.under_review], ['', 'الكل', st.total], ['new', 'جديدة', st.by_status.new], ['under_review', 'قيد المراجعة', st.by_status.under_review],
        ['approved', 'مقبولة (الأرشيف)', st.by_status.approved], ['rejected', 'مرفوضة', st.by_status.rejected], ['archived', 'مؤرشفة', st.by_status.archived]].forEach(function (t) {
        var on = (f.status || '') === t[0];
        tabs.appendChild(el('button', { type: 'button', role: 'tab', 'aria-selected': on ? 'true' : 'false', class: 'tab' + (on ? ' active' : ''), onclick: function () { setStatus(t[0]); } }, [t[1], el('span', { class: 'count num', text: String(t[2]) })]));
      });
    }

    function drawTable(r) {
      clear(listCard);
      if (ctl.clearBtn) ctl.clearBtn.hidden = !hasFilters();
      if (!r.items.length) {
        if (!r.stats.total) {
          listCard.appendChild(emptyState('لا توجد طلبات بعد', 'عند وصول أول طلب فتح حساب من الرابط العام أو إدخاله في الفرع سيظهر هنا مع مستنداته وسجل مراجعته.', 'id', [
            can('manage_customers') ? { label: 'إدخال طلب في الفرع', icon: 'plus', href: '/open-account?staff=1' } : null,
            { label: 'رابط نموذج فتح الحساب', icon: 'link', href: '#/customer-links' },
          ]));
        } else if (hasFilters()) {
          listCard.appendChild(emptyState('لا توجد سجلات مطابقة', 'لا يطابق البحث أو الفلاتر الحالية أي سجل. جرّب كلمات أخرى أو وسّع نطاق التاريخ.', 'search', [{ label: 'مسح الفلاتر', icon: 'x', onClick: clearFilters }]));
        } else {
          listCard.appendChild(emptyState('لا توجد سجلات بهذه الحالة', f.status === 'open' ? 'لا توجد طلبات بانتظار الإجراء — تمت معالجة كل الطلبات.' : 'اختر حالة أخرى من الأعلى لعرض سجلاتها.', f.status === 'open' ? 'check' : 'inbox', [{ label: 'عرض كل السجلات', icon: 'list', onClick: function () { setStatus(''); } }]));
        }
        return;
      }
      var tb = el('tbody');
      r.items.forEach(function (it) {
        tb.appendChild(el('tr', { class: 'clickable', tabindex: '0', onclick: function () { openCustomer(it.id, load); }, onkeydown: function (e) { if (e.key === 'Enter') openCustomer(it.id, load); } }, [
          el('td', { class: 'cell-ref', 'data-label': 'المرجع' }, el('code', { class: 'ref', text: it.reference })),
          el('td', { class: 'cell-main', 'data-label': 'العميل' }, el('div', { class: 'who' }, [el('span', { class: 'avatar', text: initials(it.full_name) }), el('div', null, [el('span', { text: it.full_name }), el('small', { text: it.business_name || ('حساب ' + ACCT_TYPE[it.account_type] + (it.source === 'staff' ? ' · أُدخل في الفرع' : '')) })])])),
          el('td', { 'data-label': 'الجوال' }, [el('span', { class: 'num', dir: 'ltr', text: it.phone }), it.whatsapp && it.whatsapp !== it.phone ? el('small', { class: 'subtle num', dir: 'ltr', style: 'display:block', text: 'واتساب ' + it.whatsapp }) : null]),
          el('td', { 'data-label': 'الهوية' }, [el('span', { class: 'num', dir: 'ltr', text: it.id_number || '—' }), el('small', { class: 'subtle', style: 'display:block', text: ID_TYPE[it.id_type] || '' })]),
          el('td', { 'data-label': 'الفرع', text: it.branch || '—' }),
          el('td', { class: 'num nowrap', 'data-label': 'تاريخ الطلب', text: fmtDate(it.created_at, true) }),
          el('td', { class: 'cell-status', 'data-label': 'الحالة' }, [badge(CSTATUS, it.status), it.account_number ? el('small', { class: 'subtle num', style: 'display:block;margin-top:3px', text: 'حساب ' + it.account_number }) : null]),
          el('td', { class: 'num subtle', 'data-label': 'مستندات', title: 'عدد المستندات', text: String(it.documents) }),
        ]));
      });
      listCard.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table table-stack' }, [el('thead', null, el('tr', null, ['المرجع', 'العميل', 'الجوال', 'الهوية', 'الفرع', 'تاريخ الطلب', 'الحالة', 'مستندات'].map(function (h) { return el('th', { text: h }); }))), tb])));
      listCard.appendChild(el('div', { class: 'pager' }, [
        el('span', { 'aria-live': 'polite', text: 'عرض ' + fmt(r.items.length) + ' من ' + fmt(r.total) + ' سجل' }),
        el('div', { style: 'display:flex;gap:6px;align-items:center' }, [
          el('button', { class: 'btn btn-secondary btn-sm', disabled: r.page <= 1, onclick: function () { f.page = r.page - 1; load(); } }, [icon('chevronRight', 16), 'السابق']),
          el('span', { class: 'num', text: r.page + ' / ' + r.pages }),
          el('button', { class: 'btn btn-secondary btn-sm', disabled: r.page >= r.pages, onclick: function () { f.page = r.page + 1; load(); } }, ['التالي', icon('chevronLeft', 16)]),
        ]),
      ]));
    }
    load();
  };

  /** خيارات تقرير PDF لسجلات العملاء: الفلاتر الحالية أو الكل، جدول مختصر أو ملفات كاملة. */
  function pdfDialog(f) {
    var scope = el('select', { class: 'select' }, [el('option', { value: 'current', text: 'السجلات حسب الفلاتر الحالية' }), el('option', { value: 'all', text: 'كل السجلات (بدون فلاتر)' })]);
    var detail = el('select', { class: 'select' }, [el('option', { value: 'table', text: 'جدول مختصر مع ملخص إحصائي' }), el('option', { value: 'full', text: 'ملف كامل لكل عميل (البيانات والصور والسجل)' })]);
    UI.modal({ title: 'تنزيل سجلات العملاء PDF', body: el('div', { class: 'form-grid' }, [
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'السجلات' }), scope]),
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'المحتوى' }), detail, el('span', { class: 'hint', text: 'الملف الكامل متاح حتى 150 سجلاً في التقرير الواحد. لعميل محدد افتح سجله واضغط «PDF».' })]),
    ]), actions: [{ label: 'إنشاء PDF', class: 'btn-primary', onClick: function () {
      var p = { customers: 'all', download: '1' };
      if (scope.value === 'current') ['status', 'q', 'account_type', 'branch', 'from', 'to'].forEach(function (k) { if (f[k]) p[k] = f[k]; });
      if (detail.value === 'full') p.full = '1';
      window.open('/admin/report.html?' + Object.keys(p).map(function (k) { return k + '=' + encodeURIComponent(p[k]); }).join('&'), '_blank', 'noopener');
    } }, { label: 'إلغاء', class: 'btn-ghost' }] });
  }

  // ───────────── WhatsApp ─────────────
  /** نص رسالة حالة الطلب للعميل؛ قابل للتعديل قبل الإرسال. */
  function waMessage(d, status, reason) {
    var name = String(d.full_name || '').split(' ')[0];
    var lines = ['مرحباً ' + name + '،', 'بخصوص طلب فتح الحساب رقم ' + d.reference + ' لدى أبو حذيفة للصرافة والتحويلات:', ''];
    if (status === 'approved') {
      lines.push('✅ تمت الموافقة على طلبك وفتح حسابك بنجاح.');
      if (d.account_number) lines.push('رقم الحساب: ' + d.account_number);
      lines.push('يسعدنا خدمتك في فرع ' + (d.branch || 'الأقرب إليك') + '، ويُرجى إحضار أصل وثيقة الهوية عند أول زيارة.');
    } else if (status === 'rejected') {
      lines.push('نعتذر، لم تتم الموافقة على طلبك حالياً.');
      if (reason) lines.push('السبب: ' + reason);
      lines.push('يمكنك التواصل معنا أو زيارة أقرب فرع للاستفسار وتقديم طلب جديد.');
    } else if (status === 'under_review') {
      lines.push('⏳ طلبك قيد المراجعة حالياً، وسنبلغك فور الانتهاء منه.');
      if (reason) lines.push('ملاحظة: ' + reason);
    } else if (status === 'new') {
      lines.push('📩 تم استلام طلبك بنجاح، وسيبدأ فريقنا مراجعته قريباً.');
    } else if (status === 'archived') {
      lines.push('تم إغلاق طلبك وحفظه في الأرشيف.');
      if (reason) lines.push('ملاحظة: ' + reason);
    }
    lines.push('', 'شكراً لثقتك بنا.', 'أبو حذيفة للصرافة والتحويلات');
    return lines.join('\n');
  }
  function waDialog(d, status, reason) {
    var num = AccountDef.waNumber(d.whatsapp || d.phone);
    var text = el('textarea', { class: 'textarea', rows: 9, maxlength: 1500, dir: 'rtl' });
    text.value = waMessage(d, status, reason);
    UI.modal({ title: 'إرسال رسالة واتساب للعميل', body: el('div', { class: 'form-grid' }, [
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'إلى' }), el('div', { class: 'wa-to' }, [icon('whatsapp', 18), el('strong', { text: d.full_name }), el('span', { class: 'num', dir: 'ltr', text: num ? '+' + num : 'رقم غير صالح' })])]),
      el('div', { class: 'field full' }, [el('label', { class: 'label', text: 'نص الرسالة (يمكنك تعديله)' }), text,
        el('span', { class: 'hint', text: 'سيُفتح واتساب (التطبيق أو واتساب ويب) بالرسالة جاهزة، ثم تضغط «إرسال» من هناك. يُسجَّل الإجراء في سجل العميل.' })]),
    ]), actions: [{ label: 'فتح واتساب والإرسال', class: 'btn-primary', onClick: function () {
      if (!num) { UI.toast('رقم واتساب العميل غير صالح.', 'error'); return false; }
      window.open('https://wa.me/' + num + '?text=' + encodeURIComponent(text.value), '_blank', 'noopener');
      api('/customers/' + d.id + '/whatsapp', { method: 'POST', body: { status: status } }).catch(function () { /* audit best-effort */ });
    } }, { label: 'لاحقاً', class: 'btn-ghost' }] });
  }

  function docUrl(cid, did, download) { return '/api/admin/customers/' + cid + '/documents/' + did + (download ? '?download=1' : ''); }

  /** تجهيز ملف للرفع: الصور تُصغَّر وتُحوَّل إلى JPEG، وملفات PDF تُرسل كما هي (حتى 2.5 ميجابايت). */
  function prepareUpload(file) {
    function read(blob) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result)); }; r.onerror = function () { rej(new Error('تعذّرت قراءة الملف')); }; r.readAsDataURL(blob); }); }
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (file.size > 2.5 * 1024 * 1024) return Promise.reject(new Error('حجم ملف PDF يتجاوز 2.5 ميجابايت'));
      return read(file).then(function (data) { return { name: file.name, data: data }; });
    }
    if (!/^image\//.test(file.type)) return Promise.reject(new Error('الأنواع المسموحة: صور أو PDF'));
    return read(file).then(function (src) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () {
          var out, size, tries = [[2000, 0.85], [1800, 0.8], [1600, 0.75], [1400, 0.7]];
          for (var t = 0; t < tries.length; t++) {
            var k = Math.min(1, tries[t][0] / Math.max(img.naturalWidth, img.naturalHeight));
            var c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
            var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
            out = c.toDataURL('image/jpeg', tries[t][1]);
            size = Math.round((out.length - out.indexOf(',') - 1) * 3 / 4);
            if (size < 1200 * 1024) break;
          }
          resolve({ name: file.name.replace(/\.[^.]+$/, '') + '.jpg', data: out });
        };
        img.onerror = function () { reject(new Error('تعذّرت قراءة الصورة')); };
        img.src = src;
      });
    });
  }

  function openCustomer(id, onChange) {
    var backdrop = el('div', { class: 'drawer-backdrop' });
    var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'سجل العميل' }, loading());
    function close() { backdrop.remove(); drawer.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) close(); }
    backdrop.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);
    function changed() { if (onChange) onChange(); refreshCustomerBadge(); }

    function load() {
      api('/customers/' + id).then(draw).catch(function (e) { clear(drawer); drawer.appendChild(errorBox(e)); });
    }
    function draw(d) {
      clear(drawer);
      drawer.appendChild(el('div', { class: 'drawer-head' }, [
        el('span', { class: 'avatar', text: initials(d.full_name) }),
        el('div', { style: 'flex:1;min-width:0' }, [el('h3', { text: d.full_name }), el('div', { class: 'meta' }, [
          el('span', { class: 'num', text: d.reference }), el('span', { text: 'حساب ' + ACCT_TYPE[d.account_type] }), el('span', { text: d.branch || '—' }), el('span', { text: fmtDate(d.created_at, true) }),
          badge(CSTATUS, d.status),
        ])]),
        d.can_manage && AccountDef.waNumber(d.whatsapp || d.phone) ? el('button', { class: 'btn btn-ghost btn-icon btn-sm wa-btn', title: 'رسالة واتساب للعميل', 'aria-label': 'رسالة واتساب للعميل', onclick: function () { waDialog(d, d.status, d.review_note); } }, icon('whatsapp', 18)) : null,
        d.can_manage ? el('a', { class: 'btn btn-secondary btn-sm', href: '/open-account?staff=1&edit=' + d.id, title: 'تعديل بيانات العميل وتصحيحها' }, [icon('edit', 16), 'تعديل']) : null,
        el('a', { class: 'btn btn-secondary btn-sm', href: '/admin/report.html?customer=' + d.id + '&download=1', target: '_blank', rel: 'noopener', title: 'تنزيل ملف العميل PDF' }, [icon('download', 16), 'PDF']),
        el('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'إغلاق', onclick: close }, icon('x', 18)),
      ]));
      var body = el('div', { class: 'drawer-body' });
      if (d.is_pep) body.appendChild(el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: 'أفاد العميل بأنه (أو أحد أقاربه) يشغل منصباً عاماً بارزاً — يتطلب إجراءات عناية واجبة معزّزة قبل فتح الحساب.' })]));
      if (!d.acts_for_self) body.appendChild(el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: 'أفاد العميل بأنه يتعامل لصالح مستفيد آخر — تحقّق من هوية المستفيد الفعلي.' })]));
      if (d.related.length) {
        body.appendChild(el('div', { class: 'alert alert-info' }, [icon('info', 18), el('div', null, [el('strong', { text: 'سجلات أخرى بنفس رقم الهوية أو الجوال: ' }),
          el('span', null, d.related.map(function (r) { return el('a', { href: '#', style: 'margin-inline-end:10px', onclick: function (e) { e.preventDefault(); close(); openCustomer(r.id, onChange); } }, r.reference + ' (' + r.status_label + ')'); }))])]));
      }

      if (d.can_manage) body.appendChild(reviewBox(d));
      else if (d.review_note || d.account_number) {
        body.appendChild(el('section', { class: 'card answer-section' }, [el('h4', null, [icon('check', 18), 'نتيجة المراجعة']),
          d.account_number ? el('div', { class: 'qa' }, [el('div', { class: 'q', text: 'رقم الحساب' }), el('div', { class: 'a num', text: d.account_number })]) : null,
          d.review_note ? el('div', { class: 'qa long' }, [el('div', { class: 'q', text: 'ملاحظة' }), el('div', { class: 'a', text: d.review_note })]) : null]));
      }

      body.appendChild(documentsBox(d));
      d.sections.forEach(function (s) {
        var block = el('section', { class: 'card answer-section' }, [el('h4', null, [icon(s.icon || 'list', 18), s.title])]);
        s.fields.forEach(function (fl) { block.appendChild(el('div', { class: 'qa' + (fl.long ? ' long' : '') }, [el('div', { class: 'q', text: fl.label }), el('div', { class: 'a', text: fl.value })])); });
        body.appendChild(block);
      });
      body.appendChild(el('section', { class: 'card answer-section' }, [el('h4', null, [icon('shield', 18), 'الإقرار ومصدر الطلب']),
        el('div', { class: 'qa' }, [el('div', { class: 'q', text: 'الموافقة على الإقرار' }), el('div', { class: 'a', text: d.consent ? 'وافق العميل' : '—' })]),
        el('div', { class: 'qa' }, [el('div', { class: 'q', text: 'مصدر الطلب' }), el('div', { class: 'a', text: d.source === 'staff' ? 'أُدخل بواسطة موظف' : 'نموذج إلكتروني' })])]));

      var hist = el('section', { class: 'card answer-section' }, [el('h4', null, [icon('clock', 18), 'سجل الإجراءات'])]);
      var EV = { submitted: 'استلام الطلب', status_changed: 'تغيير الحالة', note: 'ملاحظة', account_number_set: 'تسجيل رقم الحساب', document_added: 'إرفاق مستند', document_edited: 'تحرير صورة مستند', data_edited: 'تعديل البيانات', whatsapp_sent: 'رسالة واتساب للعميل' };
      d.events.forEach(function (e) {
        var what = EV[e.action] || e.action;
        if (e.action === 'status_changed') what += ': ' + (e.from_label || '—') + ' ← ' + e.to_label;
        hist.appendChild(el('div', { class: 'timeline-item' }, [el('div', null, [el('strong', { text: what }), e.note ? el('div', { class: 'muted' + (e.action === 'data_edited' ? ' pre-line' : ''), text: e.note }) : null]),
          el('small', { class: 'subtle', text: fmtDate(e.created_at, true) + (e.admin_name ? ' · ' + e.admin_name : '') })]));
      });
      body.appendChild(hist);
      if (d.can_delete) {
        body.appendChild(el('button', { class: 'btn btn-danger-ghost btn-sm', style: 'align-self:flex-start', onclick: function () {
          UI.confirm('حذف السجل نهائياً', 'سيُحذف سجل «' + d.full_name + '» (' + d.reference + ') ومستنداته نهائياً. يُفضّل عادة تغيير الحالة إلى «مؤرشف» للاحتفاظ بالسجل.', 'حذف نهائي', true).then(function (ok) {
            if (!ok) return;
            api('/customers/' + d.id, { method: 'DELETE' }).then(function () { UI.toast('تم حذف السجل.', 'success'); close(); changed(); }).catch(function (e) { UI.toast(e.message, 'error'); });
          });
        } }, [icon('trash', 16), 'حذف السجل نهائياً']));
      }
      drawer.appendChild(body);
    }

    function reviewBox(d) {
      var sel = el('select', { class: 'select input-sm', style: 'max-width:220px', 'aria-label': 'الحالة' }, Object.keys(CSTATUS).map(function (k) { return el('option', { value: k, text: CSTATUS[k][0] }); }));
      sel.value = d.status;
      var acct = el('input', { class: 'input input-sm', dir: 'ltr', maxlength: 40, placeholder: 'رقم الحساب', 'aria-label': 'رقم الحساب', value: d.account_number || '', style: 'max-width:200px' });
      var note = el('textarea', { class: 'textarea', style: 'min-height:64px', maxlength: 2000, placeholder: 'ملاحظة / سبب الرفض (إلزامي عند الرفض، ويمكن تضمينه في رسالة واتساب)', 'aria-label': 'ملاحظة' });
      var save = el('button', { class: 'btn btn-primary btn-sm' }, 'حفظ');
      var hint = el('span', { class: 'hint' });
      function sync() { hint.textContent = sel.value === 'approved' ? 'أدخل رقم الحساب الذي فُتح للعميل.' : sel.value === 'rejected' ? 'اذكر سبب الرفض في الملاحظة.' : ''; }
      sel.addEventListener('change', sync); sync();
      save.addEventListener('click', function () {
        UI.setBusy(save, true);
        api('/customers/' + d.id, { method: 'PATCH', body: { status: sel.value, account_number: acct.value, note: note.value } })
          .then(function (r) {
            UI.toast('تم تحديث السجل.', 'success'); changed(); load();
            // بعد تغيير الحالة (قبول، رفض، مراجعة…) نعرض خيار إبلاغ العميل عبر واتساب
            if (r.from !== r.to && AccountDef.waNumber(d.whatsapp || d.phone)) {
              waDialog(Object.assign({}, d, { account_number: acct.value || d.account_number }), sel.value, note.value.trim() || (sel.value === d.status ? d.review_note : ''));
            }
          })
          .catch(function (e) { UI.toast(e.message, 'error'); UI.setBusy(save, false); });
      });
      return el('section', { class: 'card review-box' }, [el('strong', { text: 'المراجعة وفتح الحساب' }),
        el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [sel, acct, save]), hint,
        d.review_note ? el('div', { class: 'muted', style: 'font-size:13px', text: 'آخر ملاحظة: ' + d.review_note + (d.reviewed_by_name ? ' — ' + d.reviewed_by_name : '') }) : null, note]);
    }

    function documentsBox(d) {
      var box = el('section', { class: 'card answer-section' }, [el('h4', null, [icon('file', 18), 'المستندات (' + d.documents.length + ')'])]);
      var grid = el('div', { class: 'doc-grid' });
      if (!d.documents.length) grid.appendChild(el('p', { class: 'subtle', text: 'لا توجد مستندات مرفقة.' }));
      d.documents.forEach(function (doc) {
        var isImg = /^image\//.test(doc.mime);
        var name = doc.label || doc.kind;
        grid.appendChild(el('div', { class: 'doc-card' }, [
          el('a', { class: 'doc', href: docUrl(d.id, doc.id), target: '_blank', rel: 'noopener', title: 'فتح المستند' }, [
            isImg ? el('img', { src: docUrl(d.id, doc.id), alt: name, loading: 'lazy' }) : el('span', { class: 'doc-icon' }, [icon('file', 28), 'PDF']),
            el('strong', { text: name }),
            el('small', { text: Math.max(1, Math.round(doc.size / 1024)) + ' KB · ' + fmtDate(doc.created_at) + (doc.uploaded_by_name ? ' · ' + doc.uploaded_by_name : '') }),
          ]),
          d.can_manage && isImg && window.ImageEditor ? el('button', { class: 'btn btn-ghost btn-sm doc-edit', type: 'button', 'aria-label': 'تحرير صورة ' + name, onclick: function () { editDoc(d, doc, name); } }, [icon('edit', 15), 'تحرير']) : null,
        ]));
      });
      box.appendChild(grid);
      if (d.can_manage) {
        var file = el('input', { type: 'file', accept: 'image/*,application/pdf', multiple: true, hidden: true, 'aria-label': 'اختيار مستندات' });
        var label = el('input', { class: 'input input-sm', placeholder: 'وصف المستند (اختياري — يُستخدم اسم الملف إن تُرك فارغاً)', maxlength: 120, style: 'flex:1;min-width:200px', 'aria-label': 'وصف المستند' });
        var btn = el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: function () { file.click(); } }, [icon('upload', 16), 'إرفاق مستندات']);
        var progress = el('div', { class: 'hint', role: 'status' });
        file.addEventListener('change', function () {
          var files = Array.prototype.slice.call(file.files || []);
          file.value = '';
          if (!files.length) return;
          if (files.length > 15) { UI.toast('الحد 15 ملفاً في المرة الواحدة.', 'error'); return; }
          UI.setBusy(btn, true, 'جارٍ الرفع…');
          var ok = 0, failed = [], base = label.value.trim();
          files.reduce(function (p, fl, i) {
            return p.then(function () {
              progress.textContent = 'جارٍ رفع ' + (i + 1) + ' من ' + files.length + ': ' + fl.name;
              return prepareUpload(fl).then(function (doc) {
                var lbl = base ? (files.length > 1 ? base + ' (' + (i + 1) + ')' : base) : fl.name.replace(/\.[^.]+$/, '');
                return api('/customers/' + d.id + '/documents', { method: 'POST', body: { kind: 'other', label: lbl.slice(0, 120), document: doc } });
              }).then(function () { ok++; }).catch(function (e) { failed.push(fl.name + ' — ' + e.message); });
            });
          }, Promise.resolve()).then(function () {
            progress.textContent = '';
            if (ok) { UI.toast('تم إرفاق ' + ok + (ok === 1 ? ' مستند.' : ' مستندات.'), 'success'); changed(); }
            if (failed.length) UI.toast('تعذّر رفع: ' + failed.join('؛ '), 'error');
            if (ok) load(); else UI.setBusy(btn, false);
          });
        });
        box.appendChild(el('div', { style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap' }, [label, btn, file]));
        box.appendChild(progress);
        box.appendChild(el('p', { class: 'hint', text: 'يمكن اختيار عدة ملفات معاً (صور أو PDF). تُصغَّر الصور تلقائياً قبل الرفع.' }));
      }
      return box;
    }
    function editDoc(d, doc, name) {
      ImageEditor.open({ src: docUrl(d.id, doc.id), title: name + ' — ' + d.full_name, onSave: function (r) {
        return api('/customers/' + d.id + '/documents/' + doc.id + '/edited', { method: 'POST', body: { document: { name: 'edited.jpg', data: r.data }, operations: r.ops } });
      } }).then(function (r) {
        if (!r) return;
        UI.toast('حُفظت النسخة المعدّلة، والأصل محفوظ كما هو.', 'success'); changed(); load();
      });
    }
    load();
  }

  // ───────────── share links ─────────────
  // ───────────── مشاركة الاستبيان مع موظف بعينه: رسالة واحدة فيها الرابط وبيانات الدخول ─────────────
  function copyText(text, okMsg) {
    return (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard')))
      .then(function () { UI.toast(okMsg || 'تم النسخ.', 'success'); })
      .catch(function () { window.prompt('انسخ النص:', text); });
  }
  function shareWithEmployee(survey, base) {
    var needCode = !survey.settings || survey.settings.verification_mode !== 'number';
    var sel = el('select', { class: 'select', id: 'shareEmp', 'aria-label': 'اختر الموظف' }, el('option', { value: '', text: 'جارٍ تحميل الموظفين…' }));
    var note = el('div', { class: 'share-note', hidden: true });
    var gen = el('button', { type: 'button', class: 'btn btn-primary', disabled: true }, [icon('message', 16), el('span', { text: 'إنشاء رسالة الدخول' })]);
    var out = el('div', { class: 'share-out', hidden: true });
    var emps = [];
    function chosen() { var id = Number(sel.value); return emps.filter(function (e) { return e.id === id; })[0] || null; }
    function message(e, code) {
      var link = base + '/survey?n=' + encodeURIComponent(e.employee_number);
      var lines = [
        'السلام عليكم ' + e.full_name + '،',
        'ندعوك للمشاركة في «' + survey.title + '».',
        '',
        'رابط الاستبيان: ' + link,
        'الرقم الوظيفي: ' + e.employee_number,
      ];
      if (code) lines.push('رمز الدخول: ' + code);
      lines.push('');
      lines.push(survey.identity_mode === 'anonymous'
        ? 'الاستبيان مجهول الهوية: لا تُربط إجاباتك باسمك.'
        : 'إجاباتك سرية ولا يطّلع عليها إلا المخوّلون في الإدارة.');
      if (code) lines.push('رمز الدخول خاص بك، فلا تشاركه مع أحد.');
      return lines.join('\n');
    }
    function show(e, code) {
      clear(out);
      var text = message(e, code);
      var ta = el('textarea', { class: 'textarea share-text', readonly: true, rows: 10, 'aria-label': 'نص الرسالة', dir: 'rtl' });
      ta.value = text;
      var copy = el('button', { type: 'button', class: 'btn btn-primary btn-sm' }, [icon('copy', 15), el('span', { text: 'نسخ الرسالة' })]);
      copy.addEventListener('click', function () { copyText(text, 'تم نسخ الرسالة. الصقها في محادثة الموظف.'); });
      var wa = el('a', { class: 'btn btn-secondary btn-sm', href: 'https://wa.me/?text=' + encodeURIComponent(text), target: '_blank', rel: 'noopener' }, [icon('whatsapp', 15), el('span', { text: 'إرسال عبر واتساب' })]);
      out.appendChild(ta);
      out.appendChild(el('div', { class: 'link-actions' }, [copy, wa]));
      if (code) out.appendChild(el('p', { class: 'link-note' }, [icon('lock', 14), el('span', { text: 'يظهر الرمز هنا مرة واحدة فقط لأنه يُحفظ مشفّراً. انسخ الرسالة الآن؛ إن فقدتها أنشئ رمزاً جديداً.' })]));
      out.hidden = false;
      ta.focus(); ta.select();
    }
    sel.addEventListener('change', function () {
      out.hidden = true; clear(out);
      var e = chosen();
      gen.disabled = !e;
      note.hidden = true; clear(note);
      if (!e) return;
      var warn = [];
      if (e.participated) warn.push('شارك هذا الموظف في الاستبيان مسبقاً.');
      if (needCode) warn.push('سيُنشأ له رمز دخول جديد ويتوقف رمزه السابق.');
      if (warn.length) { note.appendChild(icon(e.participated ? 'alert' : 'info', 16)); note.appendChild(el('span', { text: warn.join(' ') })); note.hidden = false; note.className = 'share-note ' + (e.participated ? 'warn' : ''); }
    });
    gen.addEventListener('click', function () {
      var e = chosen();
      if (!e) return;
      if (!needCode) { show(e, null); return; }
      UI.setBusy(gen, true);
      api('/employees/access-codes', { method: 'POST', body: { ids: [e.id] } }).then(function (r) {
        var it = r.items && r.items[0];
        if (!it) throw new Error('تعذّر إنشاء رمز الدخول.');
        e.has_code = true;
        show(e, it.access_code);
      }).catch(function (err) { UI.toast(err.message, 'error'); })
        .then(function () { UI.setBusy(gen, false); });
    });
    api('/employees?survey=' + survey.id).then(function (r) {
      emps = r.items.filter(function (e) { return e.is_active; });
      clear(sel);
      sel.appendChild(el('option', { value: '', text: emps.length ? 'اختر الموظف…' : 'لا يوجد موظفون نشطون' }));
      emps.forEach(function (e) {
        sel.appendChild(el('option', { value: String(e.id), text: e.full_name + ' — ' + e.employee_number + (e.participated ? ' (شارك)' : '') }));
      });
    }).catch(function (err) { clear(sel); sel.appendChild(el('option', { value: '', text: err.message })); });
    var statusWarn = survey.status !== 'open' ? el('div', { class: 'alert alert-warning' }, [icon('alert', 18), el('span', { text: 'الاستبيان ليس مفتوحاً حالياً؛ لن يتمكن الموظف من الإجابة حتى تفتحه من «إدارة الاستبيانات».' })]) : null;
    return el('section', { class: 'card share-card' }, [
      el('div', { class: 'link-head' }, [el('span', { class: 'icon-badge' }, icon('users', 20)), el('div', null, [
        el('h3', { text: 'مشاركة الاستبيان مع موظف' }),
        el('p', { class: 'muted', text: needCode ? 'اختر الموظف لتحصل على رسالة واحدة جاهزة للنسخ فيها الرابط ورقمه الوظيفي ورمز دخول جديد.' : 'اختر الموظف لتحصل على رسالة واحدة جاهزة للنسخ فيها الرابط ورقمه الوظيفي.' }),
      ])]),
      statusWarn,
      el('div', { class: 'share-row' }, [sel, gen]),
      note, out,
    ]);
  }

  PAGES['customer-links'] = function (page) { PAGES.links(page, null, 'customers'); };
  PAGES['hr-links'] = function (page) { PAGES.links(page, null, 'hr'); };
  PAGES.links = function (page, params, which) {
    which = which || 'surveys';
    var base = location.origin;
    var survey = currentSurvey();
    function linkCard(title, desc, path, ic, status, audienceNote, opts) {
      var url = base + path;
      var copy = el('button', { class: 'btn btn-primary btn-sm' }, [icon('copy', 16), 'نسخ الرابط']);
      copy.addEventListener('click', function () {
        (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject(new Error('no clipboard'))).then(function () { UI.toast('تم نسخ الرابط.', 'success'); })
          .catch(function () { window.prompt('انسخ الرابط:', url); });
      });
      var qrSrc = '/api/admin/qr.svg?text=' + encodeURIComponent(url);
      var noQr = opts && opts.noQr;
      return el('section', { class: 'card link-card' }, [
        el('div', { class: 'link-head' }, [el('span', { class: 'icon-badge' }, icon(ic, 20)), el('div', { style: 'flex:1' }, [el('h3', { text: title }), el('p', { class: 'muted', text: desc })]), status || null]),
        el('div', { class: 'link-url' }, el('code', { dir: 'ltr', text: url })),
        el('div', { class: 'link-actions' }, [copy, el('a', { class: 'btn btn-secondary btn-sm', href: path, target: '_blank', rel: 'noopener' }, [icon('external', 16), 'فتح']),
          noQr ? null : el('a', { class: 'btn btn-ghost btn-sm', href: qrSrc, download: 'qr' + path.replace(/\W/g, '-') + '.svg' }, [icon('download', 16), 'رمز QR'])]),
        noQr ? el('div', { class: 'qr qr-locked' }, icon('lock', 40)) : el('img', { class: 'qr', src: qrSrc, alt: 'رمز QR للرابط ' + url, width: 150, height: 150 }),
        el('p', { class: 'link-note' }, [icon('info', 14), el('span', { text: audienceNote })]),
      ]);
    }
    clear(page);
    page.appendChild(pageHead(which === 'customers' ? 'رابط نموذج فتح الحساب' : which === 'hr' ? 'رابط بوابة الموظف' : 'رابط استبيان الموظفين', 'لكل جمهور رابط مستقل. شارك كل رابط مع الفئة المخصصة له فقط.'));
    var grid = el('div', { class: 'grid grid-3 links-grid' });
    if (which === 'surveys') grid.appendChild(linkCard('استبيان رضا الموظفين', 'يدخل الموظف برقمه الوظيفي ورمز الدخول الخاص به.', '/survey', 'smile',
      survey ? el('span', { class: 'badge badge-dot ' + STATUS[survey.status][1], text: STATUS[survey.status][0] }) : el('span', { class: 'badge', text: 'لا يوجد استبيان' }),
      'للموظفين فقط — وزّعه عبر مجموعات الموظفين الداخلية مع رموز الدخول الفردية.'));
    var formBadge = el('span', { class: 'badge', text: '…' });
    if (which === 'customers') grid.appendChild(linkCard('نموذج فتح حساب العملاء', 'رابط عام يملأ منه العميل بياناته ويرفق صورة هويته.', '/open-account', 'id', formBadge,
      'للعملاء — يمكن نشره في الواتساب ووسائل التواصل، وطباعة رمز QR في الفروع.'));
    if (which === 'hr') grid.appendChild(linkCard('بوابة الموظف', 'يدخل الموظف برقمه الوظيفي وكلمة مروره ليقدّم طلباته (إجازة، استئذان، سلفة، خطاب، شكوى، تظلّم…) ويتابع مستنداته وإشعاراته، ويمكن تثبيتها على الجوال كتطبيق.', '/employee', 'user',
      el('span', { class: 'badge badge-dot badge-success', text: 'متاحة' }),
      'للموظفين فقط — أنشئ لكل موظف حساباً من «ملفات الموظفين» ثم أرسل له الرابط وكلمة المرور المؤقتة.'));
    grid.appendChild(linkCard('لوحة التحكم (الرابط الأساسي)', 'يتطلب اسم مستخدم وكلمة مرور.', '/', 'shield', el('span', { class: 'badge badge-navy', text: 'محمي بكلمة مرور' }),
      'للإدارة فقط — لا تنشره للعامة. الدخول يتطلب حساباً مخوّلاً وكل العمليات تُسجَّل.', { noQr: true }));
    page.appendChild(grid);
    if (which === 'surveys' && survey && can('manage_employees')) page.appendChild(shareWithEmployee(survey, base));
    if (which === 'customers' && can('view_customers')) {
      api('/customers?page_size=5').then(function (r) { formBadge.className = 'badge badge-dot ' + (r.form_open ? 'badge-success' : 'badge-warning'); formBadge.textContent = r.form_open ? 'يستقبل الطلبات' : 'متوقف'; }).catch(function () { formBadge.remove(); });
    } else formBadge.remove();
  };

  // ───────────── وحدات إضافية (الموارد البشرية) ─────────────
  var KIT = {
    el: el, icon: icon, clear: clear, fmt: fmt, fmtDate: fmtDate, api: api, can: can, go: go, route: route, PAGES: PAGES,
    pageHead: pageHead, panel: panel, kpi: kpi, pctChange: pctChange, badge: badge, emptyState: emptyState, loading: loading, errorBox: errorBox, initials: initials,
    download: download, csvCell: csvCell, me: function () { return S.me; }, csrf: function () { return S.csrf; },
  };
  if (window.AdminHR) window.AdminHR(KIT);
  if (window.AdminAttendance) window.AdminAttendance(KIT);
  if (window.AdminPayroll) window.AdminPayroll(KIT);
  if (window.AdminAssets) window.AdminAssets(KIT);
  if (window.AdminAgents) window.AdminAgents(KIT);
  if (window.AdminAgentsYearClose) window.AdminAgentsYearClose(KIT);

  if (window.PwaInstall) PwaInstall.init({ app: 'لوحة التحكم', key: 'admin' });
  // ───────────── boot ─────────────
  UI.api('/api/admin/session').then(function (r) {
    if (!r.authenticated) { S.demo = r.demo; return renderLogin(); }
    S.csrf = r.csrf; S.me = r.user; S.demo = r.demo;
    return start();
  }).catch(function (e) {
    if (e.status === 401) renderLogin();
    else { clear(app); app.appendChild(el('div', { class: 'page' }, errorBox(e, function () { location.reload(); }))); }
  });
})();
