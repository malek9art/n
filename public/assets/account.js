/* نموذج فتح حساب العملاء (رابط عام مستقل) */
(function () {
  'use strict';
  var el = UI.el, icon = UI.icon, clear = UI.clear, D = AccountDef;
  var main = document.getElementById('main');
  var staffMode = /[?&]staff=1\b/.test(location.search);
  var editMatch = staffMode && /[?&]edit=(\d+)\b/.exec(location.search);
  var editId = editMatch ? Number(editMatch[1]) : null;

  var state = { data: {}, docs: {}, extras: [], errors: {}, info: null, staff: null, edit: null, nodes: {}, sectionNodes: {} };

  if (window.APP_CONFIG && APP_CONFIG.demo) {
    document.body.insertBefore(el('div', { class: 'demo-banner', text: 'نسخة تجريبية — لا تُدخل بيانات حقيقية' }), document.body.firstChild);
  }

  function render(node) { clear(main); main.appendChild(node); main.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  function stateScreen(ic, title, text, actions, tone) {
    var mark = tone === 'success' ? el('div', { class: 'success-mark' }, icon('check', 42)) : el('div', { class: 'icon-badge', style: 'width:64px;height:64px;border-radius:20px' }, icon(ic, 30));
    return el('section', { class: 'state-card card' }, [mark, el('h1', { text: title }), el('p', { text: text }), actions || null]);
  }
  function fmtSize(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' ميجابايت' : Math.max(1, Math.round(b / 1024)) + ' كيلوبايت'; }

  // ───────────── boot ─────────────
  function boot() {
    var staffCheck = staffMode ? UI.api('/api/admin/me').then(function (r) { return r; }).catch(function () { return null; }) : Promise.resolve(null);
    Promise.all([UI.api('/api/accounts/form'), staffCheck]).then(function (res) {
      state.info = res[0];
      var me = res[1];
      if (me && me.user && me.user.permissions.indexOf('manage_customers') !== -1) {
        state.staff = me;
        document.body.insertBefore(el('div', { class: 'staff-banner', text: (editId ? 'تعديل بيانات عميل بواسطة الموظف: ' : 'إدخال طلب بواسطة الموظف: ') + me.user.full_name + ' — يُسجَّل الإجراء باسمك في سجل العمليات' }), document.body.firstChild);
      }
      if (editId) {
        if (!state.staff) { render(stateScreen('lock', 'غير مصرّح', 'تعديل سجلات العملاء متاح للموظفين المخوّلين فقط. سجّل الدخول إلى لوحة التحكم ثم أعد المحاولة.')); return; }
        return UI.api('/api/admin/customers/' + editId + '/data').then(function (d) {
          state.edit = d;
          state.data = JSON.parse(JSON.stringify(d.data || {}));
          // الفروع: الفعّالة + فرع السجل الحالي حتى لو أُوقف
          var have = {}; state.info.branches.forEach(function (b) { have[b.id] = 1; });
          (d.branches || []).forEach(function (b) { if (!have[b.id]) state.info.branches.push(b); });
          document.title = 'تعديل بيانات العميل — ' + d.reference;
          renderForm();
        });
      }
      if (!state.info.open && !state.staff) {
        render(stateScreen('lock', 'استقبال الطلبات متوقف مؤقتاً', 'نعتذر، لا يمكن تقديم طلبات فتح الحساب عبر الإنترنت حالياً. يمكنك زيارة أقرب فرع لخدمتك.'));
        return;
      }
      renderForm();
    }).catch(function (e) {
      render(stateScreen('alert', 'تعذّر تحميل النموذج', e.message, el('button', { class: 'btn btn-primary', onclick: boot }, [icon('refresh', 18), 'إعادة المحاولة'])));
    });
  }

  // ───────────── form ─────────────
  function renderForm() {
    state.nodes = {}; state.sectionNodes = {}; state.syncers = [];
    var wrap = el('div');
    if (state.edit) {
      wrap.appendChild(el('section', { class: 'af-intro af-intro-edit' }, [
        el('div', null, [
          el('span', { class: 'eyebrow' }, [icon('edit', 16), 'تعديل سجل عميل']),
          el('h1', { text: 'تعديل بيانات العميل' }),
          el('p', { class: 'lead' }, ['السجل ', el('bdi', { class: 'ref-inline', text: state.edit.reference }), ' — ' + (state.edit.full_name || '')]),
          el('p', { class: 'af-edit-note', text: 'صحّح الحقول المطلوبة ثم احفظ. يُسجَّل كل تغيير (القيمة السابقة والجديدة) في سجل الإجراءات. المستندات والصور تُدار وتُحرَّر من صفحة السجل نفسه.' }),
        ]),
      ]));
    } else
    wrap.appendChild(el('section', { class: 'af-intro' }, [
      el('div', null, [
        el('span', { class: 'eyebrow' }, [icon('sparkles', 16), state.staff ? 'إدخال طلب في الفرع' : 'خدمة إلكترونية']),
        el('h1', { text: 'طلب فتح حساب جديد' }),
        el('p', { class: 'lead', text: 'املأ النموذج وأرفق صورة وثيقة الهوية، وسيتواصل معك فريقنا لاستكمال إجراءات فتح الحساب. يستغرق النموذج نحو 5 دقائق.' }),
      ]),
      el('aside', { class: 'card af-req' }, [
        el('h2', null, [icon('list', 18), 'جهّز قبل البدء']),
        el('ul', null, [
          el('li', { text: 'وثيقة هوية سارية (بطاقة شخصية، جواز سفر، أو إقامة).' }),
          el('li', { text: 'رقم جوال فعّال ورقم واتساب لاستلام تحديثات الطلب.' }),
          el('li', { text: state.staff ? 'صورة العميل وهو يحمل وثيقة الهوية (من الكاميرا أو ملف على الجهاز).' : 'جهاز بكاميرا: ستلتقط صورة سيلفي وأنت تحمل وثيقة الهوية.' }),
          el('li', { text: 'للحساب التجاري: بيانات وصورة السجل التجاري.' }),
        ]),
        el('div', { class: 'privacy' }, [icon('shield', 16), el('span', { text: 'تُستخدم بياناتك لفتح الحساب والتحقق من الهوية وفق المتطلبات التنظيمية فقط، وتُحفظ بشكل آمن ولا يطّلع عليها إلا الموظفون المخوّلون. لا تُحفظ أي نسخة من بياناتك على هذا الجهاز.' })]),
      ]),
    ]));

    var form = el('form', { novalidate: true, autocomplete: 'on' });
    form.appendChild(el('div', { class: 'hp', 'aria-hidden': 'true' }, [el('label', { text: 'Website' }), el('input', { name: 'website', tabindex: '-1', autocomplete: 'off', id: 'hpField' })]));
    D.SECTIONS.forEach(function (s) {
      var sec = el('section', { class: 'card af-section', 'aria-labelledby': 'sec_' + s.key });
      var num = el('span', { class: 'num', text: '' });
      sec.appendChild(el('header', null, [num, el('h2', { id: 'sec_' + s.key, text: s.title })]));
      if (s.note) sec.appendChild(el('p', { class: 'note', text: s.note }));
      var grid = el('div', { class: 'af-grid' });
      s.fields.forEach(function (f) { grid.appendChild(renderField(f)); });
      sec.appendChild(grid);
      state.sectionNodes[s.key] = { node: sec, num: num, def: s };
      form.appendChild(sec);
    });
    if (state.staff && !state.edit) form.appendChild(renderExtras());
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var btn = el('button', { class: 'btn btn-accent btn-lg', type: 'submit' }, [icon('check', 20), state.edit ? 'حفظ التعديلات' : state.staff ? 'حفظ الطلب' : 'إرسال الطلب']);
    form.appendChild(el('div', { class: 'card af-submit' }, [
      el('div', { class: 'summary' }, state.edit
        ? [el('strong', { text: 'راجع التعديلات قبل الحفظ' }), el('div', { text: 'لن تتغير حالة الطلب أو مستنداته.' }), err]
        : [el('strong', { text: 'راجع بياناتك قبل الإرسال' }), el('div', { text: 'بعد الإرسال ستحصل على رقم مرجعي لمتابعة طلبك.' }), err]),
      state.edit ? el('a', { class: 'btn btn-ghost btn-lg', href: '/#/customers?open=' + state.edit.id }, 'إلغاء') : null,
      btn,
    ]));
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(btn, err); });
    wrap.appendChild(form);
    render(wrap);
    refreshVisibility();
  }

  function fieldId(f) { return 'f_' + f.key; }
  function runSyncers() { (state.syncers || []).forEach(function (fn) { fn(); }); }

  function renderField(f) {
    var id = fieldId(f);
    if (state.edit && (D.isFileField(f) || f.type === 'consent')) return el('div', { hidden: true }); // لا تُعدَّل هنا
    var initial = state.data[f.key];
    var full = ['textarea', 'multi', 'consent', 'file', 'camera', 'radio'].indexOf(f.type) !== -1 || f.key === 'full_name' || (f.label.length > 45);
    var wrap = el('div', { class: 'af-field' + (full ? ' full' : ''), dataset: { key: f.key } });
    var labelText = [f.label, f.required && f.type !== 'consent' ? el('span', { class: 'req', 'aria-hidden': 'true', text: '*' }) : null];
    var error = el('div', { class: 'q-error', id: id + '_err', role: 'alert' });
    var control;
    var describedBy = id + '_err';
    var set = function (v) { state.data[f.key] = v; clearError(f.key); runSyncers(); refreshVisibility(); };

    switch (f.type) {
      case 'text': case 'tel': case 'email': case 'date': {
        control = el('input', { class: 'input', id: id, name: f.key, type: f.type === 'text' ? 'text' : f.type, maxlength: f.max || (f.type === 'tel' ? 20 : 200),
          dir: f.dir || (f.type === 'tel' || f.type === 'email' ? 'ltr' : null), inputmode: f.type === 'tel' ? 'tel' : null, 'aria-describedby': describedBy,
          autocomplete: { full_name: 'name', phone: 'tel', email: 'email', birth_date: 'bday', city: 'address-level2', address: 'street-address' }[f.key] || 'off',
          required: !!f.required });
        if (f.type === 'date') {
          var today = new Date().toISOString().slice(0, 10);
          if (f.past) control.setAttribute('max', today);
          if (f.future) control.setAttribute('min', today);
        }
        if (initial != null) control.value = String(initial);
        control.addEventListener('input', function () { state.data[f.key] = control.value; clearError(f.key); runSyncers(); });
        control.addEventListener('change', function () { set(control.value); });
        control.addEventListener('blur', function () { if (control.value) validateOne(f); });
        if (f.same_as) control = sameAs(f, control);
        break;
      }
      case 'textarea':
        control = el('textarea', { class: 'textarea', id: id, name: f.key, maxlength: f.max || 300, rows: 3, 'aria-describedby': describedBy });
        if (initial != null) control.value = String(initial);
        control.addEventListener('input', function () { state.data[f.key] = control.value; clearError(f.key); });
        break;
      case 'select': case 'branch': {
        var opts = f.type === 'branch' ? state.info.branches.map(function (b) { return { value: String(b.id), label: b.name }; }) : f.options;
        control = el('select', { class: 'select', id: id, name: f.key, 'aria-describedby': describedBy, required: !!f.required },
          [el('option', { value: '', text: 'اختر…' })].concat(opts.map(function (o) { return el('option', { value: o.value, text: o.label }); })));
        if (initial != null) control.value = String(initial);
        control.addEventListener('change', function () { set(control.value === '' ? null : (f.type === 'branch' ? Number(control.value) : control.value)); });
        if (f.type === 'branch' && !opts.length) wrap.hidden = true;
        break;
      }
      case 'radio': case 'multi': {
        var multi = f.type === 'multi';
        control = el('div', { class: 'options chips', role: multi ? 'group' : 'radiogroup', 'aria-labelledby': id + '_lbl', 'aria-describedby': describedBy });
        f.options.forEach(function (o, i) {
          var oid = id + '_' + i;
          var inp = el('input', { type: multi ? 'checkbox' : 'radio', id: oid, name: f.key, value: o.value });
          if (multi ? Array.isArray(initial) && initial.indexOf(o.value) !== -1 : initial === o.value) inp.checked = true;
          inp.addEventListener('change', function () {
            if (multi) {
              var cur = (state.data[f.key] || []).filter(function (x) { return x !== o.value; });
              if (inp.checked) cur.push(o.value);
              set(cur);
            } else set(o.value);
          });
          control.appendChild(el('div', { class: 'option' + (multi ? ' multi' : '') }, [inp, el('label', { for: oid }, [el('span', { class: 'mark' }), o.label])]));
        });
        break;
      }
      case 'consent': {
        var cb = el('input', { type: 'checkbox', id: id, name: f.key, 'aria-describedby': describedBy });
        cb.addEventListener('change', function () { set(cb.checked); });
        control = el('label', { class: 'consent', for: id }, [cb, el('span', { text: f.label })]);
        labelText = null;
        break;
      }
      case 'file':
        control = renderUpload(f, id, describedBy);
        break;
      case 'camera':
        control = renderCamera(f, id, describedBy);
        break;
      default: control = el('span');
    }
    var divLabel = ['radio', 'multi', 'file', 'camera'].indexOf(f.type) !== -1;
    if (labelText) wrap.appendChild(el(divLabel ? 'div' : 'label', { class: 'label', id: id + '_lbl', for: divLabel ? null : id }, labelText));
    wrap.appendChild(control);
    var help = f.type === 'camera' && state.staff ? 'في الفرع: يمكن رفع صورة العميل مع وثيقته من ملف على الجهاز، أو التقاطها مباشرة بالكاميرا.' : f.help;
    if (help) wrap.appendChild(el('span', { class: 'hint', text: help }));
    wrap.appendChild(error);
    state.nodes[f.key] = { wrap: wrap, error: error, def: f, control: control };
    return wrap;
  }

  /** حقل «نفس رقم الجوال»: مفعّل افتراضياً، ويُخفي حقل الإدخال وينسخ رقم الجوال. */
  function sameAs(f, input) {
    var src = f.same_as;
    var cur = state.data[f.key];
    var cb = el('input', { type: 'checkbox', id: 'same_' + f.key, checked: !cur || cur === state.data[src] });
    var box = el('div', { class: 'same-as' }, [
      el('label', { class: 'check-inline', for: 'same_' + f.key }, [cb, el('span', { text: 'نفس رقم الجوال' })]),
      input,
    ]);
    function sync() {
      input.hidden = cb.checked;
      if (cb.checked) { state.data[f.key] = state.data[src] || null; clearError(f.key); }
    }
    cb.addEventListener('change', function () { if (!cb.checked) { input.value = ''; state.data[f.key] = null; } sync(); if (!cb.checked) input.focus(); });
    state.syncers = state.syncers || [];
    state.syncers.push(function () { if (cb.checked) state.data[f.key] = state.data[src] || null; });
    sync();
    return box;
  }

  // ───────────── live camera (selfie with ID) ─────────────
  /**
   * التقاط مباشر من الكاميرا عبر getUserMedia — لا يوجد اختيار ملف من المعرض.
   * المعاينة معكوسة (كالمرآة) لسهولة الضبط، والصورة المحفوظة غير معكوسة حتى تبقى كتابة الوثيقة مقروءة.
   */
  function renderCamera(f, id, describedBy) {
    var box = el('div', { class: 'camera', id: id, 'aria-describedby': describedBy, tabindex: '-1' });
    var stream = null, facing = 'user';
    function stop() { if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; } }
    function supported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext !== false; }
    function idle() {
      stop(); clear(box);
      var d = state.docs[f.key];
      if (d) {
        box.appendChild(el('div', { class: 'cam-done' }, [
          el('img', { class: 'cam-shot', src: d.data, alt: 'صورة السيلفي مع الهوية' }),
          el('div', { class: 'meta' }, [el('strong', null, [icon('check', 16), d.uploaded ? ' تم إرفاق الصورة' : ' تم التقاط الصورة']), el('span', { text: fmtSize(d.size) + ' · ' + new Date(d.captured_at).toLocaleTimeString('ar') })]),
          el('div', { class: 'cam-btns' }, [
            el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: open }, [icon('refresh', 16), 'إعادة الالتقاط']),
            state.staff ? uploadBtn('استبدال بملف') : null,
          ]),
        ]));
        return;
      }
      box.appendChild(el('div', { class: 'cam-empty' }, [
        el('div', { class: 'cam-illus', 'aria-hidden': 'true' }, [el('span', { class: 'face' }), el('span', { class: 'card-id' })]),
        el('div', { class: 'meta' }, state.staff
          ? [el('strong', { text: 'صورة العميل مع وثيقة الهوية' }), el('span', { text: 'ارفع صورة محفوظة على الجهاز (مثلاً من الماسح أو كاميرا الفرع)، أو التقطها مباشرة.' })]
          : [el('strong', { text: 'صورة مباشرة من الكاميرا' }), el('span', { text: 'وجهك ووثيقة الهوية ظاهران معاً، بإضاءة جيدة ودون نظارات شمسية.' })]),
        el('div', { class: 'cam-btns' }, [
          state.staff ? uploadBtn('رفع صورة من الجهاز', 'btn-primary') : null,
          el('button', { class: 'btn btn-sm cam-open ' + (state.staff ? 'btn-secondary' : 'btn-primary'), type: 'button', onclick: open }, [icon('camera', 16), 'فتح الكاميرا']),
        ]),
      ]));
    }
    // للموظف في الفرع فقط: إرفاق صورة السيلفي من ملف بدل فتح الكاميرا (تُحوَّل إلى JPEG)
    var picker = null;
    function uploadBtn(text, cls) {
      if (!picker) {
        picker = el('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': f.label });
        picker.addEventListener('change', function () {
          var file = picker.files && picker.files[0];
          picker.value = '';
          if (!file) return;
          if (!/^image\//.test(file.type)) { fail('اختر صورة (JPG أو PNG).'); return; }
          clearError(f.key); stop(); clear(box);
          box.appendChild(el('div', { class: 'cam-loading' }, [el('div', { class: 'spinner' }), el('span', { text: 'جارٍ تجهيز الصورة…' })]));
          prepareFile(file).then(function (d) { d.captured_at = Date.now(); d.uploaded = true; state.docs[f.key] = d; idle(); })
            .catch(function (e) { fail(e.message); });
        });
      }
      var b = el('button', { class: 'btn btn-sm ' + (cls || 'btn-secondary'), type: 'button', onclick: function () { picker.click(); } }, [icon('upload', 16), text]);
      return el('span', { class: 'cam-upl' }, [picker, b]);
    }
    function fail(msg) {
      idle();
      showError(f.key, msg);
    }
    function open() {
      clearError(f.key);
      if (!supported()) { fail('المتصفح لا يدعم الكاميرا أو الصفحة غير آمنة. افتح الرابط من متصفح حديث (Chrome أو Safari) على جوال مزوّد بكاميرا.'); return; }
      stop(); clear(box);
      box.appendChild(el('div', { class: 'cam-loading' }, [el('div', { class: 'spinner' }), el('span', { text: 'جارٍ تشغيل الكاميرا… اسمح للمتصفح باستخدامها عند الطلب.' })]));
      navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false }).then(function (s) {
        stream = s;
        var video = el('video', { class: 'cam-video' + (facing === 'user' ? ' mirror' : ''), autoplay: true, playsinline: true, muted: true });
        video.setAttribute('playsinline', ''); video.muted = true;
        video.srcObject = s;
        var shoot = el('button', { class: 'btn btn-accent cam-shoot', type: 'button' }, [icon('camera', 18), 'التقاط']);
        var flip = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { facing = facing === 'user' ? 'environment' : 'user'; open(); } }, [icon('refresh', 16), 'تبديل الكاميرا']);
        var cancel = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: idle }, 'إلغاء');
        shoot.addEventListener('click', function () {
          if (!video.videoWidth) return;
          capture(video).then(function (d) { state.docs[f.key] = d; clearError(f.key); idle(); })
            .catch(function (e) { fail(e.message); });
        });
        clear(box);
        box.appendChild(el('div', { class: 'cam-live' }, [
          el('div', { class: 'cam-stage' }, [video, el('div', { class: 'cam-guide', 'aria-hidden': 'true' }, [el('span', { class: 'g-face' }), el('span', { class: 'g-card' })])]),
          el('p', { class: 'cam-tip', text: 'ضع وجهك داخل الإطار البيضاوي وأمسك الوثيقة داخل المستطيل، ثم اضغط «التقاط».' }),
          el('div', { class: 'cam-actions' }, [shoot, flip, cancel]),
        ]));
        video.play && video.play().catch(function () { /* autoplay */ });
        setTimeout(function () { var live = box.querySelector('.cam-live'); if (live) live.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 50);
      }).catch(function (e) {
        var name = e && e.name;
        fail(name === 'NotAllowedError' || name === 'SecurityError' ? 'لم يُسمح باستخدام الكاميرا. اسمح بالوصول إلى الكاميرا من إعدادات المتصفح ثم أعد المحاولة.'
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'لا توجد كاميرا متاحة على هذا الجهاز. استخدم جوالاً مزوّداً بكاميرا.'
            : 'تعذّر تشغيل الكاميرا. أغلق التطبيقات التي تستخدمها ثم أعد المحاولة.');
      });
    }
    function capture(video) {
      return new Promise(function (resolve, reject) {
        var w = video.videoWidth, h = video.videoHeight, out, size;
        var tries = [[1600, 0.85], [1280, 0.8], [1024, 0.72], [900, 0.65]];
        for (var t = 0; t < tries.length; t++) {
          var k = Math.min(1, tries[t][0] / Math.max(w, h));
          var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
          c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
          out = c.toDataURL('image/jpeg', tries[t][1]);
          size = Math.round((out.length - out.indexOf(',') - 1) * 3 / 4);
          if (size < 700 * 1024) break;
        }
        if (!/^data:image\/jpeg/.test(out)) { reject(new Error('تعذّر حفظ الصورة. أعد المحاولة.')); return; }
        resolve({ name: 'selfie-with-id.jpg', mime: 'image/jpeg', size: size, data: out, captured_at: Date.now() });
      });
    }
    window.addEventListener('pagehide', stop);
    idle();
    return box;
  }

  // ───────────── uploads ─────────────
  function renderUpload(f, id, describedBy) {
    var input = el('input', { type: 'file', id: id, accept: 'image/jpeg,image/png,image/webp,application/pdf,image/*', 'aria-describedby': describedBy, 'aria-label': f.label });
    var box = el('div', { class: 'upload' });
    function draw() {
      clear(box);
      box.appendChild(input);
      var d = state.docs[f.key];
      if (!d) {
        box.appendChild(el('span', { class: 'thumb' }, icon('upload', 22)));
        box.appendChild(el('div', { class: 'meta' }, [el('strong', { text: 'لم يُرفع ملف بعد' }), el('span', { text: 'صورة (JPG/PNG) أو PDF' })]));
        box.appendChild(el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: function () { input.click(); } }, [icon('upload', 16), 'اختيار ملف']));
        return;
      }
      box.appendChild(d.mime === 'application/pdf' ? el('span', { class: 'thumb' }, icon('file', 24)) : el('img', { class: 'thumb', src: d.data, alt: 'معاينة ' + f.label }));
      box.appendChild(el('div', { class: 'meta' }, [el('strong', { text: d.name }), el('span', { text: fmtSize(d.size) + (d.compressed ? ' · تم تصغير الصورة' : '') })]));
      box.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { input.click(); } }, 'تغيير'));
      box.appendChild(el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'حذف الملف', onclick: function () { delete state.docs[f.key]; input.value = ''; draw(); } }, icon('x', 16)));
    }
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (!file) return;
      clearError(f.key);
      clear(box); box.appendChild(input); box.appendChild(el('div', { class: 'spinner', style: 'color:var(--turq)' })); box.appendChild(el('span', { class: 'meta', text: 'جارٍ تجهيز الملف…' }));
      prepareFile(file).then(function (d) { state.docs[f.key] = d; draw(); })
        .catch(function (e) { draw(); showError(f.key, e.message); });
    });
    draw();
    return box;
  }

  function readDataURL(blob) {
    return new Promise(function (resolve, reject) { var r = new FileReader(); r.onload = function () { resolve(String(r.result)); }; r.onerror = function () { reject(new Error('تعذّرت قراءة الملف')); }; r.readAsDataURL(blob); });
  }
  /** الصور تُصغَّر في المتصفح (حد أقصى 2000 بكسل) لتسريع الرفع؛ ملفات PDF تُرسل كما هي. */
  function prepareFile(file) {
    var isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (isPdf) {
      if (file.size > D.MAX_FILE_BYTES) return Promise.reject(new Error('حجم ملف PDF يتجاوز 2.5 ميجابايت. يمكنك رفع صورة بدلاً منه.'));
      return readDataURL(file).then(function (data) { return { name: file.name, mime: 'application/pdf', size: file.size, data: data }; });
    }
    if (!/^image\//.test(file.type)) return Promise.reject(new Error('الأنواع المسموحة: صورة أو PDF'));
    return readDataURL(file).then(function (src) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () {
          // نصغّر تدريجياً حتى تصبح الصورة أقل من 900 كيلوبايت تقريباً مع بقاء النص مقروءاً
          var out, size, tries = [[1800, 0.82], [1600, 0.75], [1400, 0.7], [1200, 0.65]];
          for (var t = 0; t < tries.length; t++) {
            var max = tries[t][0], w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
            var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
            var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
            out = c.toDataURL('image/jpeg', tries[t][1]);
            size = Math.round((out.length - out.indexOf(',') - 1) * 3 / 4);
            if (size < 900 * 1024) break;
          }
          if (size > D.MAX_FILE_BYTES) { reject(new Error('الصورة كبيرة جداً حتى بعد التصغير')); return; }
          resolve({ name: file.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', size: size, data: out, compressed: size < file.size });
        };
        img.onerror = function () { reject(new Error('تعذّرت قراءة الصورة. جرّب صيغة JPG أو PNG.')); };
        img.src = src;
      });
    });
  }

  // ───────────── visibility & validation ─────────────
  function refreshVisibility() {
    var n = 0;
    D.SECTIONS.forEach(function (s) {
      var sn = state.sectionNodes[s.key];
      var vis = D.sectionVisible(s, state.data);
      sn.node.hidden = !vis;
      if (vis) sn.num.textContent = String(++n);
      s.fields.forEach(function (f) {
        var node = state.nodes[f.key];
        if (!node) return;
        var fv = D.visible(f.show_if, state.data);
        if (f.type === 'branch' && !state.info.branches.length) fv = false;
        node.wrap.hidden = !fv;
      });
    });
  }
  function clearError(key) { var n = state.nodes[key]; if (!n) return; n.error.textContent = ''; n.wrap.classList.remove('has-error'); }
  function showError(key, msg) { var n = state.nodes[key]; if (!n) return; n.error.textContent = msg; n.wrap.classList.add('has-error'); }
  function ctx() {
    var files = {}; Object.keys(state.docs).forEach(function (k) { files[k] = true; });
    return { branchIds: state.info.branches.length ? state.info.branches.map(function (b) { return b.id; }) : null, files: files, staff: !!state.staff, edit: !!state.edit };
  }
  function validateOne(f) {
    var r = D.validateField(f, state.data[f.key], ctx());
    if (r.error) showError(f.key, r.error); else clearError(f.key);
  }
  function showErrors(errors) {
    Object.keys(state.nodes).forEach(clearError);
    var first = null;
    D.FIELDS.forEach(function (f) { if (errors[f.key]) { showError(f.key, errors[f.key]); if (!first) first = state.nodes[f.key]; } });
    if (first) {
      first.wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var focusable = first.wrap.querySelector('input:not([type=file]):not([hidden]), select, textarea, button');
      if (focusable) setTimeout(function () { focusable.focus({ preventScroll: true }); }, 350);
    }
    return first;
  }

  // ───────────── submit ─────────────
  function submit(btn, err) {
    err.hidden = true;
    runSyncers();
    var res = D.validate(state.data, ctx());
    if (!state.info.branches.length) delete res.errors.branch_id;
    if (Object.keys(res.errors).length) {
      showErrors(res.errors);
      clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode('يرجى استكمال الحقول المحددة (' + Object.keys(res.errors).length + ').')); err.hidden = false;
      return;
    }
    if (state.edit) { saveEdit(res.data, btn, err); return; }
    var documents = {}, total = 0;
    D.visibleFileFields(res.data).forEach(function (f) { var d = state.docs[f.key]; if (d) { documents[f.key] = { name: d.name, data: d.data }; total += d.size; } });
    if (total > D.MAX_TOTAL_BYTES) {
      clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode('إجمالي حجم المرفقات كبير (' + (total / 1048576).toFixed(1) + ' ميجابايت). الحد 3 ميجابايت؛ استبدل ملفات PDF بصور.')); err.hidden = false;
      return;
    }
    var body = { data: res.data, documents: documents, website: document.getElementById('hpField').value };
    UI.setBusy(btn, true, 'جارٍ الإرسال…');
    var req = state.staff
      ? UI.api('/api/admin/customers', { method: 'POST', body: body, csrf: state.staff.csrf })
      : UI.api('/api/accounts/submit', { method: 'POST', body: body });
    req.then(function (r) {
      var extras = state.staff ? state.extras.slice() : [];
      state.data = {}; state.docs = {}; state.extras = [];
      if (!extras.length) { done(r.reference); return; }
      UI.setBusy(btn, true, 'جارٍ رفع المستندات الإضافية…');
      return uploadExtras(r.id, extras).then(function (failed) { done(r.reference, { id: r.id, failed: failed, total: extras.length }); });
    }).catch(function (e) {
      UI.setBusy(btn, false);
      if (e.data && e.data.fields) showErrors(e.data.fields);
      clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(e.message)); err.hidden = false;
    });
  }

  /** حفظ تعديلات سجل قائم */
  function saveEdit(data, btn, err) {
    UI.setBusy(btn, true, 'جارٍ الحفظ…');
    UI.api('/api/admin/customers/' + state.edit.id + '/data', { method: 'PUT', body: { data: data }, csrf: state.staff.csrf }).then(function (r) {
      render(el('section', { class: 'state-card card' }, [
        el('div', { class: 'success-mark' }, icon('check', 42)),
        el('h1', { text: r.changed ? 'تم حفظ التعديلات' : 'لا توجد تغييرات' }),
        el('div', { class: 'ref-big', text: state.edit.reference }),
        el('p', { text: r.changed ? 'تم تحديث ' + r.changed + ' حقل، وسُجّل التغيير في سجل إجراءات العميل.' : 'البيانات مطابقة للسجل الحالي، لم يُحفظ شيء.' }),
        el('div', { class: 'af-done-actions' }, [
          el('a', { class: 'btn btn-primary', href: '/#/customers?open=' + state.edit.id }, 'العودة إلى سجل العميل'),
        ]),
      ]));
    }).catch(function (e) {
      UI.setBusy(btn, false);
      if (e.data && e.data.fields) showErrors(e.data.fields);
      clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(e.message)); err.hidden = false;
    });
  }

  // ───────────── مستندات إضافية (للموظف): عدة ملفات دفعة واحدة ─────────────
  function renderExtras() {
    var sec = el('section', { class: 'card af-section af-extras' });
    sec.appendChild(el('header', null, [el('span', { class: 'num' }, icon('file', 16)), el('h2', { text: 'مستندات إضافية (اختياري)' })]));
    sec.appendChild(el('p', { class: 'note', text: 'أرفق أي مستندات أخرى للعميل دفعة واحدة (عقد، إثبات عنوان، صفحات إضافية من الجواز…). تُرفع بعد حفظ الطلب، كل ملف حتى 2.5 ميجابايت.' }));
    var input = el('input', { type: 'file', multiple: true, hidden: true, accept: 'image/*,application/pdf', 'aria-label': 'مستندات إضافية' });
    var list = el('ul', { class: 'extras-list' });
    var msg = el('div', { class: 'q-error', role: 'alert' });
    var pick = el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: function () { input.click(); } }, [icon('plus', 16), 'إضافة ملفات']);
    function draw() {
      clear(list);
      state.extras.forEach(function (d, i) {
        var lbl = el('input', { class: 'input input-sm', maxlength: 120, value: d.label, 'aria-label': 'وصف المستند ' + (i + 1) });
        lbl.addEventListener('input', function () { d.label = lbl.value; });
        list.appendChild(el('li', null, [
          d.mime === 'application/pdf' ? el('span', { class: 'thumb' }, icon('file', 20)) : el('img', { class: 'thumb', src: d.data, alt: '' }),
          el('div', { class: 'meta' }, [lbl, el('span', { class: 'hint', text: d.name + ' · ' + fmtSize(d.size) })]),
          el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'إزالة ' + d.name, onclick: function () { state.extras.splice(i, 1); draw(); } }, icon('x', 16)),
        ]));
      });
      pick.lastChild.textContent = state.extras.length ? 'إضافة ملفات أخرى' : 'إضافة ملفات';
    }
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || []);
      input.value = '';
      if (!files.length) return;
      msg.textContent = '';
      if (state.extras.length + files.length > 15) { msg.textContent = 'الحد 15 مستنداً إضافياً في المرة الواحدة.'; files = files.slice(0, Math.max(0, 15 - state.extras.length)); }
      UI.setBusy(pick, true, 'جارٍ التجهيز…');
      var errs = [];
      files.reduce(function (p, file) {
        return p.then(function () {
          return prepareFile(file).then(function (d) { d.label = file.name.replace(/\.[^.]+$/, '').slice(0, 120); state.extras.push(d); draw(); })
            .catch(function (e) { errs.push(file.name + ': ' + e.message); });
        });
      }, Promise.resolve()).then(function () {
        UI.setBusy(pick, false); draw();
        if (errs.length) msg.textContent = errs.join(' — ');
      });
    });
    sec.appendChild(el('div', { class: 'extras-box' }, [input, list, el('div', null, [pick]), msg]));
    draw();
    return sec;
  }
  /** يرفع الملفات واحداً تلو الآخر (لتفادي حد حجم الطلب) ويعيد أسماء ما فشل. */
  function uploadExtras(id, extras) {
    var failed = [];
    return extras.reduce(function (p, d) {
      return p.then(function () {
        return UI.api('/api/admin/customers/' + id + '/documents', { method: 'POST', csrf: state.staff.csrf,
          body: { kind: 'other', label: (d.label || '').trim() || 'مستند إضافي', document: { name: d.name, data: d.data } } })
          .catch(function () { failed.push(d.label || d.name); });
      });
    }, Promise.resolve()).then(function () { return failed; });
  }

  function done(reference, extra) {
    render(el('section', { class: 'state-card card' }, [
      el('div', { class: 'success-mark' }, icon('check', 42)),
      el('h1', { text: 'تم استلام طلبك بنجاح' }),
      el('p', { text: 'رقم الطلب المرجعي:' }),
      el('div', { class: 'ref-big', text: reference }),
      extra ? el('p', { class: extra.failed.length ? 'af-warn' : null, text: extra.failed.length
        ? 'تعذّر رفع ' + extra.failed.length + ' من ' + extra.total + ' مستندات إضافية (' + extra.failed.join('، ') + '). أضفها من صفحة سجل العميل.'
        : 'تم رفع ' + extra.total + ' مستندات إضافية.' }) : null,
      el('p', { text: state.staff ? 'تم حفظ الطلب في سجلات العملاء بلوحة التحكم.' : 'احتفظ بهذا الرقم. سنرسل لك تحديثات حالة الطلب على واتساب، وسيتواصل معك فريقنا لاستكمال إجراءات فتح الحساب، وقد يُطلب منك إحضار أصل وثيقة الهوية إلى الفرع.' }),
      el('div', { style: 'display:flex;gap:10px;justify-content:center;flex-wrap:wrap' }, [
        el('button', { class: 'btn btn-secondary', type: 'button', onclick: renderForm }, [icon('plus', 18), 'تقديم طلب جديد']),
        state.staff ? el('a', { class: 'btn btn-primary', href: extra ? '/#/customers?open=' + extra.id : '/#/customers' }, extra ? 'فتح سجل العميل' : 'العودة إلى سجلات العملاء') : null,
      ]),
    ]));
  }

  boot();
})();
