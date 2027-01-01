/* بوابة استبيان الموظفين */
(function () {
  'use strict';
  var el = UI.el, icon = UI.icon, clear = UI.clear, api = UI.api;
  var L = SurveyLogic;
  var main = document.getElementById('main');
  var topActions = document.getElementById('topbarActions');
  var progressWrap = document.getElementById('progressWrap');
  var progressFill = document.getElementById('progressFill');

  var state = {
    info: null,       // /api/employee/survey
    form: null,       // /api/employee/form
    csrf: null,
    employee: null,
    answers: {},
    section: 0,
    errors: {},
    savedAt: null,
  };

  if (window.APP_CONFIG && APP_CONFIG.demo) {
    document.body.insertBefore(el('div', { class: 'demo-banner', text: 'نسخة تجريبية — البيانات المعروضة وهمية ولا تمثل نتائج حقيقية' }), document.body.firstChild);
  }

  // ───────── draft (local, per employee & survey) ─────────
  function draftKey() { return 'hs_draft_' + state.form.survey.id + '_' + state.employee.employee_number; }
  function saveDraft() {
    try {
      localStorage.setItem(draftKey(), JSON.stringify({ answers: state.answers, section: state.section, savedAt: Date.now() }));
      state.savedAt = Date.now();
      renderSaveIndicator();
    } catch (e) { /* storage unavailable: answers stay in memory */ }
  }
  var saveDraftSoon = UI.debounce(saveDraft, 400);
  function loadDraft() {
    try { var d = JSON.parse(localStorage.getItem(draftKey()) || 'null'); return d && d.answers ? d : null; } catch (e) { return null; }
  }
  function clearDraft() { try { localStorage.removeItem(draftKey()); } catch (e) { /* ignore */ } }

  function renderSaveIndicator() {
    clear(topActions);
    if (!state.form) return;
    if (state.savedAt) topActions.appendChild(el('span', { class: 'save-indicator' }, [icon('check', 15), 'تم الحفظ تلقائياً']));
    topActions.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: logout, title: 'خروج' }, [icon('logout', 16), el('span', { text: 'خروج' })]));
  }

  function logout() {
    UI.confirm('الخروج من الاستبيان', 'ستُحذف الإجابات المحفوظة مؤقتاً على هذا الجهاز، ولن يتم إرسال أي شيء. هل تريد الخروج؟', 'خروج', true).then(function (ok) {
      if (!ok) return;
      clearDraft();
      api('/api/employee/logout', { method: 'POST', body: {} }).catch(function () {}).then(function () { location.reload(); });
    });
  }

  // ───────── helpers ─────────
  function sections() { return state.form.sections; }
  function visibleIn(sectionIdx) {
    var visible = L.visibleQuestions(sections(), state.answers);
    var keys = {};
    visible.forEach(function (q) { keys[q.key] = 1; });
    return sections()[sectionIdx].questions.filter(function (q) { return keys[q.key]; });
  }
  function ctx() {
    return {
      employeeIds: state.form.colleagues.map(function (c) { return c.id; }),
      departmentIds: state.form.departments.map(function (d) { return d.id; }),
    };
  }
  function sectionErrors(idx) {
    var errs = {};
    visibleIn(idx).forEach(function (q) {
      var r = L.validateAnswer(q, state.answers[q.key], ctx());
      if (r.error) errs[q.key] = r.error;
    });
    return errs;
  }
  function isSectionComplete(idx) {
    var qs = visibleIn(idx);
    return qs.length > 0 && Object.keys(sectionErrors(idx)).length === 0 && qs.some(function (q) { return !L.isEmpty(state.answers[q.key]); });
  }
  function updateProgress() {
    var visible = L.visibleQuestions(sections(), state.answers);
    var answered = visible.filter(function (q) { return !L.isEmpty(state.answers[q.key]); }).length;
    var pct = visible.length ? Math.round((answered / visible.length) * 100) : 0;
    progressFill.style.width = pct + '%';
    progressWrap.setAttribute('aria-label', 'نسبة الإنجاز ' + pct + '٪');
    return pct;
  }
  function setAnswer(key, value) {
    if (L.isEmpty(value)) delete state.answers[key]; else state.answers[key] = value;
    if (state.errors[key]) { delete state.errors[key]; }
    // remove answers of questions that became hidden
    var visible = {};
    L.visibleQuestions(sections(), state.answers).forEach(function (q) { visible[q.key] = 1; });
    Object.keys(state.answers).forEach(function (k) { if (!visible[k]) delete state.answers[k]; });
    saveDraftSoon();
    updateProgress();
  }

  // ───────── screens ─────────
  function render(node) {
    clear(main);
    main.appendChild(node);
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  function stateScreen(iconName, title, text, actions, tone) {
    var mark = tone === 'success' ? el('div', { class: 'success-mark' }, icon('check', 42)) : el('div', { class: 'icon-badge ' + (tone || ''), style: 'width:64px;height:64px;border-radius:20px' }, icon(iconName, 30));
    return el('section', { class: 'state-card card' }, [mark, el('h1', { text: title }), el('p', { text: text }), actions || null]);
  }

  function showError(err, retry) {
    progressWrap.hidden = true;
    render(stateScreen('alert', err.network ? 'تعذّر الاتصال' : 'حدث خطأ', err.message, retry ? el('button', { class: 'btn btn-primary', onclick: retry }, [icon('refresh', 18), 'إعادة المحاولة']) : null, ''));
  }

  function boot() {
    api('/api/employee/survey').then(function (info) {
      state.info = info;
      renderLanding();
    }).catch(function (e) { showError(e, boot); });
  }

  function renderLanding() {
    var info = state.info;
    progressWrap.hidden = true;
    if (!info.survey || !info.available) {
      var msg = info.message || 'لا يوجد استبيان متاح حالياً.';
      if (info.state === 'scheduled' && info.starts_at) msg = 'يبدأ الاستبيان في ' + UI.fmtDate(info.starts_at, true) + '. نتطلع لمشاركتك.';
      render(stateScreen('clock', info.state === 'ended' ? 'انتهت فترة الاستبيان' : 'الاستبيان غير متاح حالياً', msg, null, 'navy'));
      return;
    }
    var s = info.survey;
    var p = info.privacy;
    var hero = el('section', { class: 'hero' }, [
      el('div', { class: 'hero-main' }, [
        el('span', { class: 'eyebrow' }, [icon('sparkles', 15), 'صوتك يصنع بيئة عمل أفضل']),
        el('h1', { text: 'استبيان رضا الموظفين وتطوير بيئة العمل' }),
        el('p', { class: 'hero-lead', text: s.welcome_text || 'نود الاستماع إليك.' }),
        el('p', { class: 'hero-lead', style: 'margin-top:10px', text: 'الهدف من هذا الاستبيان هو تحسين بيئة العمل وفهم احتياجاتك وتطلعاتك. لا توجد إجابات صحيحة أو خاطئة؛ نقدّر صراحتك.' }),
        el('div', { class: 'hero-meta' }, [
          el('span', { class: 'meta-chip' }, [icon('clock', 18), el('span', null, ['المدة التقديرية ', el('strong', { text: s.estimated_minutes + ' دقيقة' })])]),
          el('span', { class: 'meta-chip' }, [icon('list', 18), el('span', null, [el('strong', { text: String(s.sections.length) }), ' محاور'])]),
          el('span', { class: 'meta-chip' }, [icon('shield', 18), el('span', { text: p.mode === 'anonymous' ? 'مجهول الهوية' : 'سري' })]),
          s.ends_at ? el('span', { class: 'meta-chip' }, [icon('clock', 18), el('span', null, ['يغلق في ', el('strong', { text: UI.fmtDate(s.ends_at) })])]) : null,
        ]),
        el('div', { class: 'hero-cta' }, [
          el('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: function (e) { startOrResume(e.currentTarget); } }, ['ابدأ الاستبيان', icon('arrowLeft', 20)]),
          el('span', { class: 'subtle', text: 'يمكنك التوقف والعودة لاحقاً من نفس الجهاز؛ تُحفظ إجاباتك تلقائياً.' }),
        ]),
        el('div', { class: 'purpose' }, [
          purpose('heart', 'نستمع إليك', 'آراؤك تصل مباشرة إلى الإدارة بصورة منظمة.'),
          purpose('chart', 'قرارات مبنية على بيانات', 'النتائج المجمّعة توجّه أولويات التطوير.'),
          purpose('growth', 'تحسين مستمر', 'نعلن ما تعلّمناه والخطوات التي سنتخذها.'),
        ]),
      ]),
      el('aside', { class: 'side-card card' }, [
        el('div', { class: 'privacy-head' }, [el('span', { class: 'icon-badge turq' }, icon('lock', 20)), el('div', null, [el('h2', { text: p.title }), el('p', { text: 'سياسة الخصوصية واستخدام الإجابات' })])]),
        el('ul', { class: 'privacy-list' }, p.points.map(function (t) { return el('li', null, [icon('check', 16), el('span', { text: t })]); })),
        el('div', { class: 'sections-preview' }, [el('h3', { text: 'محاور الاستبيان' }), el('ol', null, s.sections.map(function (x) { return el('li', { text: x.title }); }))]),
      ]),
    ]);
    render(hero);
  }
  function purpose(ic, title, text) {
    return el('div', { class: 'purpose-item' }, [el('span', { class: 'icon-badge' }, icon(ic, 19)), el('h2', { text: title }), el('p', { text: text })]);
  }

  /** يستأنف الجلسة القائمة (مثلاً بعد إعادة تحميل الصفحة) أو يعرض شاشة التحقق. */
  function startOrResume(btn) {
    UI.setBusy(btn, true);
    loadForm().catch(function () { UI.setBusy(btn, false); renderSignIn(); });
  }

  function renderSignIn() {
    var needCode = state.info.survey.verification_mode !== 'number';
    var err = el('p', { class: 'form-error', role: 'alert', hidden: true });
    var num = el('input', { class: 'input', id: 'empNum', name: 'employee_number', autocomplete: 'username', inputmode: 'text', required: true, maxlength: 40, placeholder: 'مثال: EMP1024' });
    var code = needCode ? el('input', { class: 'input code-input', id: 'empCode', name: 'access_code', autocomplete: 'one-time-code', required: true, maxlength: 16, placeholder: '••••••••' }) : null;
    // رابط المشاركة الفردي يحمل الرقم الوظيفي فقط (?n=)، ورمز الدخول لا يوضع في الرابط أبداً
    var preNum = (/[?&]n=([^&#]{1,40})/.exec(location.search) || [])[1];
    if (preNum) { try { num.value = decodeURIComponent(preNum.replace(/\+/g, ' ')).trim(); } catch (e0) { /* تجاهل */ } }
    var btn = el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, ['متابعة', icon('arrowLeft', 18)]);
    var form = el('form', { novalidate: true }, [
      el('div', { class: 'field' }, [el('label', { class: 'label', for: 'empNum', text: 'الرقم الوظيفي' }), num]),
      code ? el('div', { class: 'field' }, [el('label', { class: 'label', for: 'empCode', text: 'رمز الدخول' }), code, el('span', { class: 'hint', text: 'الرمز المكوّن من 8 خانات الذي استلمته من الموارد البشرية.' })]) : null,
      err, btn,
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      err.hidden = true;
      if (!num.value.trim() || (code && !code.value.trim())) { showErr('أدخل الرقم الوظيفي' + (code ? ' ورمز الدخول.' : '.')); return; }
      UI.setBusy(btn, true, 'جارٍ التحقق…');
      api('/api/employee/verify', { method: 'POST', body: { employee_number: num.value.trim(), access_code: code ? code.value : '' } })
        .then(function (r) {
          state.csrf = r.csrf;
          state.employee = r.employee;
          if (r.already_submitted) { renderAlreadySubmitted(); return; }
          return loadForm();
        })
        .catch(function (e2) { showErr(e2.message); })
        .then(function () { UI.setBusy(btn, false); });
    });
    function showErr(m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; }
    render(el('div', { class: 'auth-wrap' }, [
      el('section', { class: 'auth-card card' }, [
        el('span', { class: 'icon-badge navy', style: 'width:48px;height:48px;border-radius:14px' }, icon('key', 22)),
        el('h2', { text: 'تأكيد الهوية' }),
        el('p', { class: 'muted', text: state.info.privacy.mode === 'anonymous'
          ? 'نستخدم بياناتك للتحقق ومنع تكرار المشاركة فقط، ولا تُربط إجاباتك باسمك.'
          : 'للتحقق من أنك موظف ومنع تكرار المشاركة. إجاباتك سرية ولا يطّلع عليها إلا المخوّلون.' }),
        form,
      ]),
      el('p', { class: 'subtle', style: 'text-align:center;margin-top:16px' }, [el('a', { href: '#', onclick: function (e) { e.preventDefault(); renderLanding(); }, text: 'العودة إلى الصفحة الرئيسية' })]),
    ]));
    num.focus();
  }

  function renderAlreadySubmitted() {
    progressWrap.hidden = true;
    render(stateScreen('check', 'شكراً لك، مشاركتك مسجّلة', 'لقد أكملت هذا الاستبيان مسبقاً. لا يمكن المشاركة أكثر من مرة لضمان دقة النتائج.', null, 'success'));
  }

  function loadForm() {
    return api('/api/employee/form').then(function (form) {
      state.form = form;
      state.csrf = form.csrf;
      state.employee = Object.assign({}, state.employee || {}, form.employee);
      if (form.already_submitted) { renderAlreadySubmitted(); return; }
      var draft = loadDraft();
      state.answers = {};
      if (draft) {
        state.answers = draft.answers;
        state.section = Math.min(draft.section || 0, form.sections.length - 1);
        state.savedAt = draft.savedAt;
      }
      // prefill profile questions from the employee record
      form.sections.forEach(function (s) {
        s.questions.forEach(function (q) {
          if (q.type === 'profile' && L.isEmpty(state.answers[q.key])) {
            if (q.settings.field === 'job_title' && form.employee.job_title) state.answers[q.key] = form.employee.job_title;
            if (q.settings.field === 'department' && form.employee.department_id) state.answers[q.key] = form.employee.department_id;
          }
        });
      });
      progressWrap.hidden = false;
      renderSaveIndicator();
      renderSection();
      if (draft) UI.toast('تمت استعادة إجاباتك المحفوظة سابقاً.', 'success');
    });
  }

  // ───────── section view ─────────
  function renderSection() {
    var idx = state.section;
    var sec = sections()[idx];
    updateProgress();
    var layout = el('div', { class: 'survey-layout' });
    var stepper = el('nav', { class: 'stepper', 'aria-label': 'محاور الاستبيان' }, [el('div', { class: 'stepper-title', text: 'محاور الاستبيان' })]);
    sections().forEach(function (s, i) {
      var done = i !== idx && isSectionComplete(i);
      var b = el('button', { type: 'button', class: 'step' + (i === idx ? ' active' : '') + (done ? ' done' : ''), 'aria-current': i === idx ? 'step' : null, onclick: function () { goTo(i); } }, [
        el('span', { class: 'step-num' }, done ? icon('check', 14) : String(i + 1)),
        el('span', { class: 'step-label', text: s.title }),
      ]);
      stepper.appendChild(b);
    });
    var content = el('div', { class: 'section-content' });
    content.appendChild(el('header', { class: 'section-head' }, [
      el('span', { class: 'icon-badge turq' }, icon(sec.icon || 'list', 24)),
      el('div', null, [el('div', { class: 'section-kicker', text: 'المحور ' + (idx + 1) + ' من ' + sections().length }), el('h2', { text: sec.title }), sec.description ? el('p', { text: sec.description }) : null]),
    ]));
    var qWrap = el('div', { class: 'questions' });
    content.appendChild(qWrap);
    renderQuestions(qWrap);

    var isLast = idx === sections().length - 1;
    content.appendChild(el('div', { class: 'survey-nav' }, [
      idx > 0 ? el('button', { class: 'btn btn-secondary', type: 'button', onclick: function () { goTo(idx - 1); } }, [icon('arrowRight', 18), 'السابق']) : el('span', { class: 'spacer' }),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: next }, [isLast ? 'مراجعة الإجابات' : 'التالي', icon('arrowLeft', 18)]),
    ]));
    layout.appendChild(stepper);
    layout.appendChild(content);
    render(layout);
    var active = stepper.querySelector('.step.active');
    if (active && active.scrollIntoView && window.innerWidth < 920) active.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  function renderQuestions(wrap) {
    clear(wrap);
    var n = 0;
    visibleIn(state.section).forEach(function (q, i) {
      n++;
      wrap.appendChild(renderQuestion(q, n, i));
    });
  }

  function rerenderQuestions() {
    var wrap = main.querySelector('.questions');
    if (!wrap) return;
    var y = window.scrollY;
    var activeId = document.activeElement && document.activeElement.id;
    renderQuestions(wrap);
    window.scrollTo(0, y);
    if (activeId) { var a = document.getElementById(activeId); if (a) a.focus({ preventScroll: true }); }
  }

  function renderQuestion(q, n, i) {
    var card = el('div', { class: 'q-card' + (q.show_if ? ' conditional' : '') + (state.errors[q.key] ? ' is-invalid' : ''), id: 'q_' + q.key, style: 'animation-delay:' + Math.min(i * 30, 240) + 'ms' });
    var titleId = 't_' + q.key;
    card.appendChild(el('div', { class: 'q-title', id: titleId }, [
      el('span', { class: 'q-index', text: String(n) }),
      el('span', null, [q.text, q.is_required ? el('span', { class: 'req', 'aria-hidden': 'true', text: '*' }) : el('span', { class: 'optional-tag', text: '(اختياري)' })]),
    ]));
    if (q.help_text) card.appendChild(el('p', { class: 'q-help', text: q.help_text }));
    var input;
    switch (q.type) {
      case 'rating': input = ratingInput(q, titleId); break;
      case 'single': input = choiceInput(q, titleId, false); break;
      case 'multi': input = choiceInput(q, titleId, true); break;
      case 'text': case 'textarea': input = textInput(q, titleId); break;
      case 'employee': input = employeePicker(q, titleId); break;
      case 'profile': input = profileInput(q, titleId); break;
      default: input = el('p', { class: 'muted', text: 'نوع سؤال غير مدعوم' });
    }
    card.appendChild(input);
    if (state.errors[q.key]) card.appendChild(el('p', { class: 'q-error', role: 'alert' }, [icon('alert', 15), state.errors[q.key]]));
    return card;
  }

  function affectsVisibility(key) {
    return sections().some(function (s) { return s.questions.some(function (q) { return q.show_if && q.show_if.question === key; }); });
  }

  function ratingInput(q, titleId) {
    var labels = state.form.scales[q.scale] || state.form.scales.satisfaction;
    var group = el('div', { class: 'rating', role: 'radiogroup', 'aria-labelledby': titleId });
    labels.forEach(function (label, i) {
      var v = i + 1;
      var id = q.key + '_' + v;
      var inp = el('input', { type: 'radio', name: q.key, id: id, value: String(v) });
      inp.checked = state.answers[q.key] === v;
      inp.addEventListener('change', function () { setAnswer(q.key, v); markValid(q.key); if (affectsVisibility(q.key)) rerenderQuestions(); });
      group.appendChild(el('div', { class: 'rating-opt' }, [inp, el('label', { for: id }, [el('span', { class: 'r-num', text: String(v) }), el('span', { class: 'r-label', text: label })])]));
    });
    return group;
  }

  function choiceInput(q, titleId, multi) {
    var layout = q.settings && q.settings.layout === 'cards' ? ' cards' : (multi ? ' chips' : '');
    var group = el('div', { class: 'options' + layout, role: multi ? 'group' : 'radiogroup', 'aria-labelledby': titleId });
    q.options.forEach(function (o) {
      var id = q.key + '_' + o.value;
      var inp = el('input', { type: multi ? 'checkbox' : 'radio', name: q.key, id: id, value: o.value });
      var cur = state.answers[q.key];
      inp.checked = multi ? Array.isArray(cur) && cur.indexOf(o.value) !== -1 : cur === o.value;
      inp.addEventListener('change', function () {
        if (multi) {
          var list = Array.isArray(state.answers[q.key]) ? state.answers[q.key].slice() : [];
          if (inp.checked) {
            if (o.exclusive) list = [o.value];
            else {
              list = list.filter(function (v) { var opt = q.options.filter(function (x) { return x.value === v; })[0]; return !(opt && opt.exclusive); });
              list.push(o.value);
            }
          } else list = list.filter(function (v) { return v !== o.value; });
          setAnswer(q.key, list);
          group.querySelectorAll('input').forEach(function (x) { x.checked = list.indexOf(x.value) !== -1; });
        } else {
          setAnswer(q.key, o.value);
        }
        markValid(q.key);
        if (affectsVisibility(q.key)) rerenderQuestions();
      });
      var label;
      if (layout === ' cards') {
        label = el('label', { for: id }, [
          el('span', { class: 'card-icon' }, icon(o.icon || 'list', 22)),
          el('span', { class: 'card-text' }, [el('span', { class: 'card-title', text: o.label }), o.description ? el('span', { class: 'card-desc', text: o.description, style: 'display:block' }) : null]),
          el('span', { class: 'mark' }),
        ]);
      } else {
        label = el('label', { for: id }, [el('span', { class: 'mark' }), el('span', { text: o.label })]);
      }
      group.appendChild(el('div', { class: 'option' + (multi ? ' multi' : '') }, [inp, label]));
    });
    return group;
  }

  function textInput(q, titleId) {
    var max = state.form.limits[q.type] || 3000;
    var large = q.settings && q.settings.size === 'large';
    var attrs = { class: (q.type === 'text' ? 'input' : 'textarea') + (large ? ' large' : ''), id: 'in_' + q.key, maxlength: max, 'aria-labelledby': titleId, placeholder: q.type === 'textarea' ? 'اكتب إجابتك هنا…' : '' };
    var inp = q.type === 'text' ? el('input', attrs) : el('textarea', attrs);
    inp.value = state.answers[q.key] || '';
    var counter = el('span', { class: 'counter', text: inp.value.length + ' / ' + max });
    inp.addEventListener('input', function () { setAnswer(q.key, inp.value); counter.textContent = inp.value.length + ' / ' + max; markValid(q.key); });
    inp.addEventListener('blur', function () { if (affectsVisibility(q.key)) rerenderQuestions(); });
    return el('div', { class: 'text-wrap' }, [inp, q.type === 'textarea' ? counter : null]);
  }

  function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0); }).join(' '); }

  function employeePicker(q, titleId) {
    var wrap = el('div');
    var colleagues = state.form.colleagues;
    function draw() {
      clear(wrap);
      var v = state.answers[q.key];
      if (v === L.NO_ANSWER || (v && typeof v === 'number')) {
        var c = v === L.NO_ANSWER ? null : colleagues.filter(function (x) { return x.id === v; })[0];
        wrap.appendChild(el('div', { class: 'picker-selected' }, [
          el('span', { class: 'avatar' }, c ? initials(c.full_name) : icon('eye', 18)),
          el('div', { class: 'who' }, c ? [el('strong', { text: c.full_name }), el('span', { text: c.department || '' })] : [el('strong', { text: 'أفضّل عدم الإجابة' }), el('span', { text: 'لن يُحتسب أي ترشيح' })]),
          el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: function () { setAnswer(q.key, null); draw(); if (affectsVisibility(q.key)) rerenderQuestions(); } }, 'تغيير'),
        ]));
        return;
      }
      var search = el('input', { type: 'search', placeholder: 'ابحث باسم الزميل أو القسم…', 'aria-label': 'بحث عن زميل', id: 'search_' + q.key });
      var list = el('div', { class: 'picker-list', role: 'listbox', 'aria-labelledby': titleId });
      function fill() {
        clear(list);
        var term = search.value.trim();
        var groups = {};
        colleagues.forEach(function (c) {
          if (term && (c.full_name + ' ' + (c.department || '')).indexOf(term) === -1) return;
          var g = c.department || 'بدون قسم';
          (groups[g] = groups[g] || []).push(c);
        });
        var names = Object.keys(groups);
        if (!names.length) { list.appendChild(el('div', { class: 'picker-empty', text: 'لا توجد نتائج مطابقة' })); return; }
        names.forEach(function (g) {
          list.appendChild(el('div', { class: 'picker-group', text: g }));
          groups[g].forEach(function (c) {
            list.appendChild(el('button', { type: 'button', class: 'picker-item', role: 'option', onclick: function () { setAnswer(q.key, c.id); markValid(q.key); draw(); if (affectsVisibility(q.key)) rerenderQuestions(); } }, [el('span', { class: 'avatar', text: initials(c.full_name) }), el('span', { text: c.full_name })]));
          });
        });
      }
      search.addEventListener('input', fill);
      fill();
      wrap.appendChild(el('div', { class: 'picker' }, [el('div', { class: 'picker-search' }, [icon('search', 18), search]), list]));
      wrap.appendChild(el('div', { class: 'picker-foot' }, [
        el('span', { class: 'picker-note' }, [icon('heart', 14), 'ترشيح إيجابي للتقدير فقط، وليس تقييماً لأداء أي زميل.']),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { setAnswer(q.key, L.NO_ANSWER); markValid(q.key); draw(); if (affectsVisibility(q.key)) rerenderQuestions(); } }, 'أفضّل عدم الإجابة'),
      ]));
    }
    draw();
    return wrap;
  }

  function profileInput(q, titleId) {
    if (q.settings.field === 'department') {
      var sel = el('select', { class: 'select', id: 'in_' + q.key, 'aria-labelledby': titleId });
      sel.appendChild(el('option', { value: '', text: 'اختر القسم أو الفرع' }));
      var kinds = { branch: 'الفروع', department: 'الأقسام' };
      ['branch', 'department'].forEach(function (k) {
        var items = state.form.departments.filter(function (d) { return d.kind === k; });
        if (!items.length) return;
        var og = el('optgroup', { label: kinds[k] });
        items.forEach(function (d) { og.appendChild(el('option', { value: String(d.id), text: d.name })); });
        sel.appendChild(og);
      });
      sel.value = state.answers[q.key] ? String(state.answers[q.key]) : '';
      sel.addEventListener('change', function () { setAnswer(q.key, sel.value ? Number(sel.value) : null); markValid(q.key); });
      return sel;
    }
    var inp = el('input', { class: 'input', id: 'in_' + q.key, maxlength: 120, 'aria-labelledby': titleId });
    inp.value = state.answers[q.key] || '';
    inp.addEventListener('input', function () { setAnswer(q.key, inp.value); markValid(q.key); });
    var note = state.form.survey.identity_mode === 'anonymous' ? el('p', { class: 'hint', style: 'margin-top:6px', text: 'في الوضع المجهول لا يُحفظ المسمى الوظيفي مع الإجابات.' }) : null;
    return el('div', null, [inp, note]);
  }

  function markValid(key) {
    var card = document.getElementById('q_' + key);
    if (!card) return;
    card.classList.remove('is-invalid');
    var e = card.querySelector('.q-error');
    if (e) e.remove();
  }

  function goTo(i) {
    state.section = i;
    state.errors = {};
    saveDraft();
    renderSection();
  }

  function next() {
    var errs = sectionErrors(state.section);
    if (Object.keys(errs).length) {
      state.errors = errs;
      rerenderQuestions();
      var first = main.querySelector('.q-card.is-invalid');
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      UI.toast('يرجى إكمال الأسئلة المطلوبة في هذا المحور.', 'error');
      return;
    }
    if (state.section < sections().length - 1) goTo(state.section + 1);
    else renderReview();
  }

  // ───────── review & submit ─────────
  function displayValue(q, v) {
    if (L.isEmpty(v)) return null;
    switch (q.type) {
      case 'rating': return v + ' — ' + (state.form.scales[q.scale] || [])[v - 1];
      case 'single': return (q.options.filter(function (o) { return o.value === v; })[0] || {}).label || v;
      case 'multi': return v.map(function (x) { return (q.options.filter(function (o) { return o.value === x; })[0] || {}).label || x; }).join('، ');
      case 'employee': {
        if (v === L.NO_ANSWER) return 'أفضّل عدم الإجابة';
        var c = state.form.colleagues.filter(function (x) { return x.id === v; })[0];
        return c ? c.full_name : '—';
      }
      case 'profile':
        if (q.settings.field === 'department') { var d = state.form.departments.filter(function (x) { return x.id === v; })[0]; return d ? d.name : '—'; }
        return String(v);
      default: return String(v);
    }
  }

  function renderReview() {
    updateProgress();
    // validate everything (a later answer may have made an earlier question required)
    var firstBad = -1;
    for (var i = 0; i < sections().length; i++) { if (Object.keys(sectionErrors(i)).length) { firstBad = i; break; } }
    if (firstBad !== -1) { state.section = firstBad; state.errors = sectionErrors(firstBad); renderSection(); UI.toast('بعض الأسئلة المطلوبة لم تُجب بعد.', 'error'); return; }

    var wrap = el('div', { class: 'review' });
    wrap.appendChild(el('header', { class: 'section-head' }, [
      el('span', { class: 'icon-badge turq' }, icon('eye', 24)),
      el('div', null, [el('div', { class: 'section-kicker', text: 'الخطوة الأخيرة' }), el('h2', { text: 'مراجعة الإجابات قبل الإرسال' }), el('p', { text: 'تأكد من إجاباتك. يمكنك تعديل أي محور قبل الإرسال؛ لا يمكن التعديل بعد الإرسال.' })]),
    ]));
    sections().forEach(function (s, idx) {
      var qs = visibleIn(idx);
      var dl = el('dl', { class: 'review-list' });
      qs.forEach(function (q) {
        var d = displayValue(q, state.answers[q.key]);
        dl.appendChild(el('div', { class: 'review-row' }, [el('dt', { text: q.text }), el('dd', { class: d ? '' : 'empty', text: d || 'لم تتم الإجابة' })]));
      });
      wrap.appendChild(el('section', { class: 'review-section card' }, [
        el('div', { class: 'review-section-head' }, [
          el('h3', null, [el('span', { class: 'icon-badge', style: 'width:32px;height:32px;border-radius:9px' }, icon(s.icon || 'list', 16)), s.title]),
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { goTo(idx); } }, [icon('edit', 15), 'تعديل']),
        ]),
        dl,
      ]));
    });
    var btn = el('button', { class: 'btn btn-accent btn-lg', type: 'button' }, [icon('check', 20), 'تأكيد وإرسال الإجابات']);
    var err = el('div', { class: 'alert alert-danger', role: 'alert', hidden: true });
    btn.addEventListener('click', function () { submit(btn, err); });
    wrap.appendChild(el('div', { class: 'submit-panel card' }, [
      el('div', { class: 'alert alert-info' }, [icon('shield', 18), el('span', { text: state.form.survey.identity_mode === 'anonymous'
        ? 'ستُحفظ إجاباتك دون ربطها باسمك. يُسجَّل فقط أنك شاركت لمنع التكرار.'
        : 'ستُحفظ إجاباتك بسرية، ولا يطّلع على الإجابات الفردية إلا المخوّلون من الإدارة.' })]),
      err,
      el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' }, [btn, el('button', { class: 'btn btn-secondary btn-lg', type: 'button', onclick: function () { goTo(sections().length - 1); } }, 'العودة للتعديل')]),
    ]));
    render(wrap);
  }

  function submit(btn, err) {
    err.hidden = true;
    UI.setBusy(btn, true, 'جارٍ الإرسال…');
    api('/api/employee/submit', { method: 'POST', body: { answers: state.answers }, csrf: state.csrf })
      .then(function (r) {
        clearDraft();
        state.form = null;
        clear(topActions);
        progressFill.style.width = '100%';
        render(stateScreen('check', 'شكراً لك! تم استلام إجاباتك', 'نقدّر وقتك وصراحتك. ستُدرس الإجابات بعناية ضمن النتائج المجمّعة، وستعلن الإدارة أبرز النتائج والخطوات التي ستُتخذ لتطوير بيئة العمل.', el('p', { class: 'subtle' }, ['رقم المرجع: ', el('span', { class: 'ref', text: r.reference })]), 'success'));
        setTimeout(function () { progressWrap.hidden = true; }, 1200);
      })
      .catch(function (e) {
        UI.setBusy(btn, false);
        if (e.status === 409) { clearDraft(); renderAlreadySubmitted(); return; }
        if (e.status === 401) { clear(err); err.appendChild(icon('alert', 18)); err.appendChild(el('span', { text: 'انتهت الجلسة. إجاباتك محفوظة على هذا الجهاز؛ سجّل الدخول مجدداً للإرسال.' })); err.hidden = false; setTimeout(renderSignIn, 2500); return; }
        if (e.status === 422 && e.data && e.data.fields) {
          var keys = Object.keys(e.data.fields);
          for (var i = 0; i < sections().length; i++) {
            if (sections()[i].questions.some(function (q) { return keys.indexOf(q.key) !== -1; })) { state.section = i; state.errors = e.data.fields; renderSection(); break; }
          }
          UI.toast(e.message, 'error');
          return;
        }
        clear(err); err.appendChild(icon('alert', 18)); err.appendChild(el('span', { text: e.message + (e.network ? ' إجاباتك محفوظة ولن تضيع.' : '') })); err.hidden = false;
      });
  }

  boot();
})();
