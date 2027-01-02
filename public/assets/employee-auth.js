/* دخول بوابة الموظف: شاشة الرمز السري والبصمة على الجهاز الموثوق، تفعيل الدخول السريع، وإدارة الأجهزة.
   الرمز السري لا يُحفظ في المتصفح؛ يُتحقق منه في الخادم فقط. البصمة عبر WebAuthn (المفتاح الخاص يبقى في الجهاز). */
(function () {
  'use strict';
  var el = UI.el, icon = UI.icon, clear = UI.clear;
  var SKIP_KEY = 'emp.quick.skip';

  function api(path, opts) { opts = opts || {}; return UI.api('/api/portal' + path, opts); }

  // ───── WebAuthn (تحويل base64url ↔ ArrayBuffer) ─────
  function b64uToBuf(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
    var bin = atob(s); var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  function bufToB64u(buf) {
    var b = new Uint8Array(buf); var s = '';
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function webauthnSupported() { return !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext); }
  function platformAvailable() {
    if (!webauthnSupported() || !PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) return Promise.resolve(false);
    return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(function () { return false; });
  }
  function createCredential(o) {
    var pk = {
      challenge: b64uToBuf(o.challenge), rp: o.rp, pubKeyCredParams: o.pubKeyCredParams, timeout: o.timeout,
      user: { id: b64uToBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
      excludeCredentials: (o.excludeCredentials || []).map(function (c) { return { id: b64uToBuf(c.id), type: 'public-key', transports: c.transports }; }),
      authenticatorSelection: o.authenticatorSelection, attestation: o.attestation || 'none',
    };
    return navigator.credentials.create({ publicKey: pk }).then(function (c) {
      var r = c.response;
      return { id: c.id, rawId: bufToB64u(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {},
        authenticatorAttachment: c.authenticatorAttachment || undefined,
        response: { clientDataJSON: bufToB64u(r.clientDataJSON), attestationObject: bufToB64u(r.attestationObject),
          transports: r.getTransports ? r.getTransports() : undefined } };
    });
  }
  function getAssertion(o) {
    var pk = { challenge: b64uToBuf(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification,
      allowCredentials: (o.allowCredentials || []).map(function (c) { return { id: b64uToBuf(c.id), type: 'public-key', transports: c.transports }; }) };
    return navigator.credentials.get({ publicKey: pk }).then(function (c) {
      var r = c.response;
      return { id: c.id, rawId: bufToB64u(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {},
        authenticatorAttachment: c.authenticatorAttachment || undefined,
        response: { clientDataJSON: bufToB64u(r.clientDataJSON), authenticatorData: bufToB64u(r.authenticatorData),
          signature: bufToB64u(r.signature), userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined } };
    });
  }
  function waError(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError' || n === 'AbortError') return 'أُلغي التحقق بالبصمة.';
    if (n === 'InvalidStateError') return 'البصمة مسجّلة مسبقاً على هذا الجهاز.';
    if (n === 'NotSupportedError' || n === 'SecurityError') return 'هذا المتصفح لا يدعم الدخول بالبصمة.';
    return (e && e.message) || 'تعذّر التحقق بالبصمة.';
  }

  // ───── لوحة الأرقام ─────
  /** opts: { length: 4..6 (أو null للطول المتغير), onComplete(pin, reset), min } */
  function pinPad(opts) {
    var value = '';
    var maxLen = opts.max || 6, minLen = opts.min || 4;
    var dots = el('div', { class: 'pin-dots', 'aria-hidden': 'true' });
    var live = el('span', { class: 'sr-only', 'aria-live': 'polite' });
    var busy = false;
    function paint() {
      clear(dots);
      var n = Math.max(opts.fixed || minLen, value.length);
      for (var i = 0; i < n; i++) dots.appendChild(el('span', { class: 'pin-dot' + (i < value.length ? ' on' : '') }));
      live.textContent = value.length + ' من ' + (opts.fixed || maxLen);
      okBtn.disabled = value.length < minLen || busy;
    }
    function reset() { value = ''; busy = false; paint(); }
    function shake() { dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake'); if (navigator.vibrate) navigator.vibrate(120); }
    function submit() {
      if (busy || value.length < minLen) return;
      busy = true; paint(); wrap.classList.add('busy');
      opts.onComplete(value, function (failed) { wrap.classList.remove('busy'); if (failed) shake(); reset(); });
    }
    function press(d) {
      if (busy) return;
      if (d === 'del') { value = value.slice(0, -1); paint(); return; }
      if (value.length >= maxLen) return;
      value += d; paint();
      if (opts.fixed && value.length === opts.fixed) submit();
    }
    var okBtn = el('button', { type: 'button', class: 'pin-key pin-ok', 'aria-label': 'تأكيد', onclick: submit }, icon('check', 24));
    var keys = el('div', { class: 'pin-keys', dir: 'ltr' });
    ['1', '2', '3', '4', '5', '6', '7', '8', '9'].forEach(function (d) {
      keys.appendChild(el('button', { type: 'button', class: 'pin-key num', onclick: function () { press(d); }, text: d }));
    });
    keys.appendChild(opts.fixed ? (opts.extra || el('span')) : okBtn);
    keys.appendChild(el('button', { type: 'button', class: 'pin-key num', onclick: function () { press('0'); }, text: '0' }));
    keys.appendChild(el('button', { type: 'button', class: 'pin-key pin-del', 'aria-label': 'حذف رقم', onclick: function () { press('del'); } }, icon('delete', 24)));
    var wrap = el('div', { class: 'pin-pad' }, [dots, live, keys]);
    function onKey(e) {
      if (!document.body.contains(wrap)) { document.removeEventListener('keydown', onKey); return; }
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      if (/^[0-9]$/.test(e.key)) { press(e.key); e.preventDefault(); }
      else if (e.key === 'Backspace') { press('del'); e.preventDefault(); }
      else if (e.key === 'Enter') { submit(); e.preventDefault(); }
    }
    document.addEventListener('keydown', onKey);
    paint();
    return { node: wrap, reset: reset, shake: shake };
  }

  // ───── شاشة الدخول السريع ─────
  /** h: { render, onSuccess(csrf), passwordLogin(), status } */
  function renderQuick(h) {
    var st = h.status;
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    function showErr(m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; }
    var bioBtn = null, bioRow = null;
    // خيارات التحقق تُجلب مسبقاً: فتح نافذة البصمة يجب أن يتم مباشرة عند اللمس (متطلب Safari/iPhone)
    var pre = null;
    function prefetch() { pre = api('/passkey/login-options', { method: 'POST', body: {} }); pre.catch(function () {}); return pre; }
    function bio(auto) {
      err.hidden = true;
      if (bioBtn) UI.setBusy(bioBtn, true);
      var ready = pre || prefetch(); pre = null;
      ready.then(function (o) { return getAssertion(o); })
        .then(function (resp) { return api('/passkey/login', { method: 'POST', body: { response: resp } }); })
        .then(function (r) { h.onSuccess(r); })
        .catch(function (e) {
          // المحاولة التلقائية عند الفتح قد يمنعها المتصفح دون لمس — لا نعرض خطأً عندها
          if (!(auto === true && e && (e.name === 'NotAllowedError' || e.name === 'AbortError' || e.name === 'SecurityError'))) showErr(e && e.status != null ? e.message : waError(e));
          prefetch();
        })
        .then(function () { if (bioBtn) UI.setBusy(bioBtn, false); });
    }
    if (st.has_passkey && webauthnSupported()) {
      prefetch();
      bioBtn = el('button', { type: 'button', class: 'pin-key pin-bio', 'aria-label': 'الدخول بالبصمة', title: 'الدخول بالبصمة', onclick: function () { bio(false); } }, icon('fingerprint', 26));
      if (st.has_pin) bioRow = el('div', { class: 'quick-bio-only quick-bio-row' }, [bioBtn, el('span', { text: 'أو الدخول بالبصمة' })]);
    }
    var pad = st.has_pin ? pinPad({ min: 4, max: 6, onComplete: function (pin, done) {
      err.hidden = true;
      api('/quick-login', { method: 'POST', body: { pin: pin } })
        .then(function (r) { done(false); h.onSuccess(r); })
        .catch(function (e) {
          done(true); showErr(e.message);
          if (e.data && e.data.reset) window.setTimeout(function () { h.passwordLogin(); }, 1800);
        });
    } }) : null;
    var hour = new Date().getHours();
    h.render(el('div', { class: 'auth-wrap quick-wrap' }, [
      el('section', { class: 'auth-card card quick-card' }, [
        el('div', { class: 'quick-avatar', 'aria-hidden': 'true' }, icon('user', 30)),
        el('h2', { text: (hour < 12 ? 'صباح الخير' : 'مساء الخير') + (st.first_name ? '، ' + st.first_name : '') }),
        el('p', { class: 'muted', text: st.has_pin ? 'أدخل رمزك السري للدخول' + (bioBtn ? ' أو استخدم البصمة' : '') : 'ادخل ببصمتك' }),
        pad ? pad.node : null,
        bioRow,
        !pad && bioBtn ? el('div', { class: 'quick-bio-only' }, [bioBtn, el('span', { text: 'الدخول بالبصمة' })]) : null,
        err,
        el('div', { class: 'quick-links' }, [
          el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: h.passwordLogin, text: 'الدخول بكلمة المرور' }),
          el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: function () {
            UI.confirm('ليس حسابك؟', 'سيُلغى الدخول السريع على هذا الجهاز، وسيلزم الدخول بالرقم الوظيفي وكلمة المرور.', 'إلغاء الدخول السريع', true).then(function (ok) {
              if (!ok) return;
              api('/logout', { method: 'POST', body: { forget: true } }).catch(function () {}).then(h.passwordLogin);
            });
          }, text: 'ليس حسابي' }),
        ]),
      ]),
    ]));
    // البصمة تُطلب تلقائياً عند فتح البوابة إن لم يكن هناك رمز (أو إن طلبها المستخدم)
    if (bioBtn && !st.has_pin) window.setTimeout(function () { bio(true); }, 400);
  }

  // ───── تفعيل الدخول السريع (بعد الدخول بكلمة المرور) ─────
  /** h: { render, csrf, password (اختياري: كلمة المرور المدخلة للتو), done() , canSkip } */
  function renderEnroll(h) {
    var first = null;
    var step = el('p', { class: 'muted' });
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    function showErr(m) { clear(err); err.appendChild(icon('alert', 16)); err.appendChild(document.createTextNode(m)); err.hidden = false; }
    var pwField = null, pwInput = null;
    if (!h.password) {
      pwInput = el('input', { class: 'input', id: 'enrPw', type: 'password', autocomplete: 'current-password', dir: 'ltr' });
      pwField = el('div', { class: 'field' }, [el('label', { class: 'label', for: 'enrPw', text: 'كلمة المرور الحالية (للتأكيد)' }), pwInput]);
    }
    var holder = el('div', { class: 'pin-holder' });
    function setStep(n) {
      step.textContent = n === 1 ? 'اختر رمزاً سرياً من 4 إلى 6 أرقام لتدخل به من هذا الجهاز.' : 'أعد إدخال الرمز للتأكيد.';
    }
    var pad = pinPad({ min: 4, max: 6, onComplete: function (pin, done) {
      err.hidden = true;
      if (first === null) {
        var prob = localProblem(pin);
        if (prob) { done(true); showErr(prob); return; }
        first = pin; setStep(2); done(false); return;
      }
      if (pin !== first) { first = null; setStep(1); done(true); showErr('الرمزان غير متطابقين، أعد المحاولة.'); return; }
      var pw = h.password || (pwInput && pwInput.value);
      if (!pw) { first = null; setStep(1); done(true); showErr('أدخل كلمة المرور للتأكيد.'); if (pwInput) pwInput.focus(); return; }
      UI.api('/api/portal/devices/enroll', { method: 'POST', csrf: h.csrf, body: { password: pw, pin: pin } })
        .then(function () {
          done(false);
          try { localStorage.removeItem(SKIP_KEY); } catch (e) { /* ignore */ }
          return platformAvailable().then(function (ok) { if (ok) renderBioOffer(h); else { UI.toast('تم تفعيل الدخول السريع بالرمز السري.', 'success'); h.done(); } });
        })
        .catch(function (e) { first = null; setStep(1); done(true); showErr(e.message); });
    } });
    holder.appendChild(pad.node);
    setStep(1);
    h.render(el('div', { class: 'auth-wrap quick-wrap' }, [
      el('section', { class: 'auth-card card quick-card' }, [
        el('span', { class: 'icon-badge navy emp-badge-lg' }, icon('lock', 22)),
        el('h2', { text: 'فعّل الدخول السريع' }),
        step, pwField, holder, err,
        el('p', { class: 'subtle', text: 'فعّله على جوالك الشخصي فقط. عند تغيير كلمة المرور أو إيقاف الحساب يُلغى الدخول السريع تلقائياً.' }),
        h.canSkip ? el('button', { type: 'button', class: 'btn btn-ghost', onclick: function () {
          try { localStorage.setItem(SKIP_KEY, String(Date.now())); } catch (e) { /* ignore */ }
          h.done();
        }, text: 'ليس الآن' }) : el('button', { type: 'button', class: 'btn btn-ghost', onclick: h.done, text: 'إلغاء' }),
      ]),
    ]));
  }
  function localProblem(p) {
    if (/^(\d)\1+$/.test(p)) return 'اختر رمزاً غير متكرر (مثل 1111).';
    if ('01234567890'.indexOf(p) !== -1 || '09876543210'.indexOf(p) !== -1) return 'اختر رمزاً غير متسلسل (مثل 1234).';
    return null;
  }
  // خيارات التسجيل تُجلب قبل اللمس، ثم تُفتح نافذة البصمة مباشرة عند الضغط (Safari يرفضها بعد انتظار الشبكة)
  function passkeyPrep(csrf) {
    var p = UI.api('/api/portal/devices/passkey-options', { method: 'POST', csrf: csrf, body: {} });
    p.catch(function () {});
    return p;
  }
  function enrollPasskey(csrf, prepared) {
    return (prepared || passkeyPrep(csrf))
      .then(function (o) { return createCredential(o); })
      .then(function (resp) { return UI.api('/api/portal/devices/passkey', { method: 'POST', csrf: csrf, body: { response: resp } }); });
  }
  function renderBioOffer(h) {
    var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
    var prep = passkeyPrep(h.csrf);
    var btn = el('button', { type: 'button', class: 'btn btn-primary btn-lg', onclick: function () {
      err.hidden = true; UI.setBusy(btn, true);
      var p = prep; prep = null;
      enrollPasskey(h.csrf, p).then(function () { UI.toast('تم تفعيل الدخول بالبصمة.', 'success'); h.done(); })
        .catch(function (e) { prep = passkeyPrep(h.csrf); clear(err); err.appendChild(document.createTextNode(e && e.status != null ? e.message : waError(e))); err.hidden = false; UI.setBusy(btn, false); });
    } }, [icon('fingerprint', 18), el('span', { text: 'تفعيل البصمة' })]);
    h.render(el('div', { class: 'auth-wrap quick-wrap' }, [
      el('section', { class: 'auth-card card quick-card' }, [
        el('div', { class: 'quick-avatar ok', 'aria-hidden': 'true' }, icon('fingerprint', 32)),
        el('h2', { text: 'تم تفعيل الرمز السري' }),
        el('p', { class: 'muted', text: 'هل تريد أيضاً الدخول ببصمة الإصبع أو الوجه؟ البصمة تبقى في جهازك ولا تُرسل إلى الشركة.' }),
        btn, err,
        el('button', { type: 'button', class: 'btn btn-ghost', onclick: h.done, text: 'لاحقاً' }),
      ]),
    ]));
  }

  // ───── قسم «الأجهزة والدخول السريع» في صفحة حسابي ─────
  function devicesSection(p) {
    var box = el('div', { class: 'emp-devices' }, el('div', { class: 'skeleton-line' }));
    function load() {
      p.api('/devices').then(function (r) {
        clear(box);
        var t = r.this_device;
        var actions = el('div', { class: 'emp-actions' });
        if (!t || !t.has_pin) actions.appendChild(el('button', { type: 'button', class: 'btn btn-primary', onclick: function () { p.enroll(); } }, [icon('lock', 16), el('span', { text: 'تفعيل الدخول السريع على هذا الجهاز' })]));
        else actions.appendChild(el('button', { type: 'button', class: 'btn btn-secondary', onclick: function () { p.enroll(); } }, [icon('key', 16), el('span', { text: 'تغيير الرمز السري' })]));
        if (t && t.has_pin && !t.has_passkey) {
          platformAvailable().then(function (ok) {
            if (!ok) return;
            var prep = passkeyPrep(p.state.csrf);
            var b = el('button', { type: 'button', class: 'btn btn-secondary', onclick: function () {
              UI.setBusy(b, true);
              var x = prep; prep = null;
              enrollPasskey(p.state.csrf, x).then(function () { UI.toast('تم تفعيل البصمة.', 'success'); load(); })
                .catch(function (e) { prep = passkeyPrep(p.state.csrf); UI.toast(e && e.status != null ? e.message : waError(e), 'error'); UI.setBusy(b, false); });
            } }, [icon('fingerprint', 16), el('span', { text: 'تفعيل البصمة' })]);
            actions.appendChild(b);
          });
        }
        box.appendChild(actions);
        if (!r.items.length) { box.appendChild(el('p', { class: 'subtle', text: 'لا توجد أجهزة موثوقة. الدخول الآن بكلمة المرور فقط.' })); return; }
        box.appendChild(el('ul', { class: 'emp-dev-list' }, r.items.map(function (d) {
          var tags = [];
          if (d.has_pin) tags.push('رمز سري');
          if (d.has_passkey) tags.push('بصمة');
          return el('li', { class: 'emp-dev' }, [
            el('span', { class: 'icon-badge' + (d.current ? ' turq' : '') }, icon(/iPhone|Android|iPad/.test(d.name || '') ? 'smartphone' : 'monitor', 18)),
            el('span', { class: 'emp-dev-body' }, [
              el('strong', { text: (d.name || 'جهاز') + (d.current ? ' (هذا الجهاز)' : '') }),
              el('span', { class: 'subtle', text: (tags.join(' + ') || 'بلا دخول سريع') + ' · آخر استخدام ' + p.fmtWhen(d.last_used_at || d.created_at) }),
            ]),
            el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: function () {
              UI.confirm('إزالة الجهاز', 'لن يتمكن هذا الجهاز من الدخول السريع بعد الآن.', 'إزالة', true).then(function (ok) {
                if (!ok) return;
                p.api('/devices/' + encodeURIComponent(d.id), { method: 'DELETE' }).then(function () { UI.toast('أُزيل الجهاز.', 'success'); load(); })
                  .catch(function (e) { UI.toast(e.message, 'error'); });
              });
            }, text: 'إزالة' }),
          ]);
        })));
      }).catch(function (e) { clear(box); box.appendChild(el('p', { class: 'subtle', text: e.message })); });
    }
    load();
    return box;
  }

  function shouldOffer() {
    var v = null;
    try { v = localStorage.getItem(SKIP_KEY); } catch (e) { /* ignore */ }
    return !v || Date.now() - Number(v) > 14 * 86400000; // يُعرض مرة كل أسبوعين عند اختيار «ليس الآن»
  }

  window.EmpAuth = { status: function () { return api('/device').catch(function () { return { trusted: false }; }); },
    renderQuick: renderQuick, renderEnroll: renderEnroll, devicesSection: devicesSection, shouldOffer: shouldOffer,
    skip: function () { try { localStorage.setItem(SKIP_KEY, String(Date.now())); } catch (e) { /* ignore */ } } };
})();
