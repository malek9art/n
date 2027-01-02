/* إدارة المناديب: الإقفال السنوي (#/agents-yearclose) وعارض الأرشيف المحلي (#/agents-archive).
   الأرشيف ملف JSON مضغوط يُنزَّل إلى جهاز المدير ولا يُحفظ في الخادم؛ يُفتح في العارض داخل المتصفح فقط (لا يُرفع).
   الإقفال لا يُتاح إلا بعد تنزيل الأرشيف والتحقق من أن الملف على الجهاز يطابق بصمته (SHA-256). */
(function () {
  'use strict';
  window.AdminAgentsYearClose = function (K) {
    var el = K.el, icon = K.icon, clear = K.clear, api = K.api, PAGES = K.PAGES, fmt = K.fmt;
    var TYPE_LABEL = { collection: 'تحصيل', deposit: 'إيداع بنكي', bank_withdrawal: 'سحب بنكي', expense: 'مصروفات', delivery: 'تسليم عهدة',
      external_handover: 'تسليم عهدة خارجي', failed_deposit_refund: 'استرداد إيداع فاشل', journal_entry: 'قيد محاسبي' };
    var GROUP = { AGT: 'المناديب', COMP: 'الشركات', BNK: 'الحسابات البنكية', CUST: 'المدينون', DEBTOR: 'المدينون', EXP: 'المصروفات' };
    var SYS = { GENERAL_FUND: 'الصندوق العام', CAPITAL_OPENING: 'رأس المال — الأرصدة الافتتاحية', DEBTOR_SETTLEMENT: 'تسويات المديونين',
      SETTLEMENTS: 'التسويات', CASH_GENERAL: 'الخزينة النقدية', COMP_GENERAL: 'حساب الشركات العام', EXP_GENERAL: 'مصروفات عامة' };
    var groupOf = function (k) { return GROUP[k] || 'حسابات النظام'; };
    var money = function (n) { return fmt(Math.round((Number(n) || 0) * 100) / 100) + ' ر.س'; };
    var num = function (n) { return fmt(Number(n) || 0); };
    var lastYear = function () { return new Date(Date.now() + 3 * 3600000).getUTCFullYear() - 1; };

    function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return (b + 256).toString(16).slice(1); }).join(''); }
    function sha256(buf) { return crypto.subtle.digest('SHA-256', buf).then(hex); }
    function gunzip(buf) {
      if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('متصفحك لا يدعم فتح الملفات المضغوطة. استخدم نسخة حديثة من Chrome أو Edge أو Safari.'));
      var stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).text();
    }
    function readArchive(file) {
      return file.arrayBuffer().then(function (buf) {
        return Promise.all([sha256(buf), gunzip(buf).then(function (t) { return JSON.parse(t); })]).then(function (x) {
          var doc = x[1];
          if (!doc || doc.format !== 'hudhaifa-agents-archive' || !doc.tables) throw new Error('هذا الملف ليس أرشيف نظام المناديب.');
          return { sha: x[0], doc: doc, bytes: buf.byteLength, name: file.name };
        }, function (e) { throw e instanceof SyntaxError ? new Error('الملف تالف أو غير مكتمل.') : e; });
      });
    }
    function filePicker(label, onFile) {
      var inp = el('input', { type: 'file', accept: '.gz,application/gzip', class: 'sr-only', id: 'yc-file-' + Math.random().toString(36).slice(2) });
      inp.addEventListener('change', function () { if (inp.files && inp.files[0]) onFile(inp.files[0]); inp.value = ''; });
      var lab = el('label', { class: 'btn btn-secondary', for: inp.id }, [icon('upload', 16), label]);
      var zone = el('div', { class: 'yc-drop' }, [inp, lab, el('span', { class: 'muted', text: 'أو اسحب الملف وأفلته هنا. يُقرأ الملف على جهازك فقط ولا يُرفع إلى الخادم.' })]);
      zone.addEventListener('dragover', function (e) { e.preventDefault(); zone.classList.add('on'); });
      zone.addEventListener('dragleave', function () { zone.classList.remove('on'); });
      zone.addEventListener('drop', function (e) { e.preventDefault(); zone.classList.remove('on'); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); });
      return zone;
    }
    function fact(label, value, tone) {
      return el('div', { class: 'yc-fact' + (tone ? ' is-' + tone : '') }, [el('span', { text: label }), el('strong', { class: 'num', text: value })]);
    }
    function step(n, title, body, state) {
      return el('section', { class: 'card yc-step' + (state ? ' is-' + state : '') }, [
        el('div', { class: 'yc-step-head' }, [el('span', { class: 'yc-step-n', text: state === 'done' ? '✓' : String(n) }), el('h3', { text: title })]),
        body,
      ]);
    }

    // ═════════════ الإقفال السنوي ═════════════
    PAGES['agents-yearclose'] = function (page, q) {
      var year = Number((q && q.year) || lastYear());
      clear(page); page.appendChild(K.loading());
      api('/agents/year-close?year=' + year).then(function (r) { draw(r); }, function (e) {
        clear(page);
        page.appendChild(K.pageHead('الإقفال السنوي', null));
        page.appendChild(K.errorBox(e, function () { PAGES['agents-yearclose'](page, q); }));
      });

      function draw(r) {
        clear(page);
        var p = r.preview; var yr = p.year;
        var sel = el('select', { class: 'select yc-year', 'aria-label': 'السنة' }, [lastYear(), lastYear() - 1, lastYear() - 2].map(function (y) { return el('option', { value: y, text: 'سنة ' + y }); }));
        sel.value = String(yr);
        sel.addEventListener('change', function () { K.go('agents-yearclose', { year: sel.value }); });
        page.appendChild(K.pageHead('الإقفال السنوي — ' + yr, 'يبدأ السنة الجديدة بأرصدة صفرية لكل الحسابات، ويخفّف قاعدة البيانات بحذف عمليات السنة بعد حفظها في نسخة احتياطية على جهازك.' + (r.mode === 'demo' ? ' (وضع تجريبي)' : ''),
          [sel, el('a', { class: 'btn btn-ghost btn-sm', href: '#/agents-archive' }, [icon('database', 16), 'عارض الأرشيف'])]));

        var closed = r.archives.filter(function (a) { return a.closed_at; })[0];
        if (p.already_closed || closed) {
          var res = closed && closed.close_result;
          page.appendChild(el('section', { class: 'card yc-done' }, [
            el('div', { class: 'yc-step-head' }, [el('span', { class: 'icon-badge' }, icon('check', 20)), el('h3', { text: 'سنة ' + yr + ' مُقفلة' })]),
            el('p', { text: 'نُفّذ الإقفال في ' + K.fmtDate(closed ? closed.closed_at : null, true) + '. احتفظ بملف الأرشيف في مكان آمن؛ يمكنك فتحه في أي وقت من «عارض الأرشيف».' }),
            res ? el('div', { class: 'yc-facts' }, [fact('عمليات حُذفت', num(res.transactions)), fact('قيود حُذفت', num(res.ledger)), fact('أرصدة صُفّرت', num(res.balances_reset)),
              fact('بصمة الأرشيف', String(res.archive_sha256 || '').slice(0, 12) + '…')]) : null,
          ]));
          return;
        }

        // ما سيحدث
        var merged = {};
        Object.keys(p.balances_by_type || {}).forEach(function (k) {
          var g = groupOf(k); var v = p.balances_by_type[k];
          merged[g] = merged[g] || { n: 0, total: 0 }; merged[g].n += Number(v.n) || 0; merged[g].total += Number(v.total) || 0;
        });
        var groups = Object.keys(merged).map(function (g) { return fact(g, merged[g].n + ' حساب · ' + money(merged[g].total)); });
        page.appendChild(el('div', { class: 'kpis' }, [
          K.kpi('عمليات السنة', 'list', num(p.transactions), null, 'بقيمة ' + money(p.transactions_total) + (p.first_date ? ' · من ' + p.first_date : '')),
          K.kpi('قيود محاسبية', 'file', num(p.ledger), null, 'تُحذف مع عملياتها'),
          K.kpi('حسابات برصيد', 'wallet', num(p.balances_nonzero), null, 'يصبح رصيدها صفراً'),
          K.kpi('ديون المدينين', 'database', money(p.debts_total), null, num(p.debtors_nonzero) + ' عميل مدين'),
        ]));
        page.appendChild(K.panel('ما الذي سيحدث عند الإقفال', 'كل الخطوات تُنفَّذ دفعة واحدة: تنجح كاملة أو لا يتغير شيء.', el('div', { class: 'yc-plan' }, [
          el('div', { class: 'yc-col' }, [el('h4', { text: 'يُحذف من قاعدة البيانات (ويبقى في ملف الأرشيف)' }), el('div', { class: 'yc-facts' }, [
            fact('العمليات', num(p.transactions)), fact('القيود', num(p.ledger)), fact('إيداعات فاشلة منتهية', num(p.failed_closed)),
            fact('طلبات عهدة منتهية', num(p.transfers)), fact('الإشعارات', num(p.notifications)), fact('سجل التدقيق', num(p.audit_logs)), fact('الإقفالات اليومية', num(p.daily_closings)),
          ])]),
          el('div', { class: 'yc-col' }, [el('h4', { text: 'يبقى كما هو' }), el('div', { class: 'yc-facts' }, [
            fact('عمليات ' + (yr + 1) + ' حتى الآن', num(p.transactions_kept)), fact('إيداعات فاشلة مفتوحة', num(p.failed_open_kept)), fact('طلبات عهدة معلّقة', num(p.transfers_pending_kept)),
            fact('المناديب والشركات والبنوك والمدينون', 'بدون تغيير'),
          ])]),
          groups.length ? el('div', { class: 'yc-col span-all' }, [el('h4', { text: 'الأرصدة التي ستُصفَّر (الرصيد الجديد = حركات ' + (yr + 1) + ' فقط)' }), el('div', { class: 'yc-facts' }, groups)]) : null,
        ])));

        var blockers = [];
        if (p.pending_approvals) blockers.push('توجد ' + p.pending_approvals + ' عملية بانتظار الموافقة في سنة ' + yr + '. اعتمدها أو ارفضها من «العمليات» قبل الإقفال.');
        var warns = ['أوقف استخدام التطبيق القديم وبوابة المناديب أثناء الإقفال (دقائق قليلة). بعده تُمسح النسخة المحلية في أجهزة التطبيق القديم وتُحمَّل من جديد تلقائياً.',
          'بعد الإقفال لا يمكن التراجع إلا يدوياً من ملف الأرشيف — احفظه في مكانين (جهازك وذاكرة خارجية أو بريدك).'];
        page.appendChild(el('div', { class: 'yc-warn', role: 'note' }, [icon('alert', 18), el('ul', null, blockers.concat(warns).map(function (w, i) { return el('li', { class: i < blockers.length ? 'is-block' : '', text: w }); }))]));

        // الخطوات
        var st = { archive: null, verified: false };
        var recent = r.archives.filter(function (a) { return !a.closed_at && Date.parse(a.created_at) > Date.now() - 24 * 3600000; })[0];
        if (recent) st.archive = { id: recent.id, sha: recent.sha256, bytes: recent.bytes, at: recent.created_at };

        var s1Info = el('div', { class: 'yc-info' });
        var dl = el('button', { type: 'button', class: 'btn btn-primary', id: 'yc-download' }, [icon('download', 16), 'تنزيل النسخة الاحتياطية']);
        var s1 = step(1, 'نزّل النسخة الاحتياطية لسنة ' + yr, el('div', null, [
          el('p', { class: 'muted', text: 'ملف مضغوط فيه كل عمليات السنة وقيودها والأرصدة قبل الإقفال وبيانات الحسابات (بلا أرقام البطاقات ورموزها). يُحفظ في جهازك فقط.' }),
          el('div', { class: 'yc-row' }, [dl, s1Info]),
        ]));
        var s2Info = el('div', { class: 'yc-info' });
        var s2 = step(2, 'تحقّق أن الملف محفوظ عندك', el('div', null, [
          el('p', { class: 'muted', text: 'اختر الملف الذي نزّلته من مكان حفظه. نتحقق من بصمته ومحتواه دون رفعه.' }),
          filePicker('اختيار ملف الأرشيف', verify), s2Info,
        ]));
        var zd = el('input', { type: 'checkbox', id: 'yc-zero-debts', checked: true });
        var zb = el('input', { type: 'checkbox', id: 'yc-zero-bank', checked: true });
        var conf = el('input', { class: 'input', id: 'yc-confirm', autocomplete: 'off', placeholder: 'إقفال ' + yr });
        var go = el('button', { type: 'button', class: 'btn btn-danger', id: 'yc-execute', disabled: true }, [icon('lock', 16), 'تنفيذ الإقفال السنوي']);
        var s3Err = el('div', { class: 'form-error', role: 'alert', hidden: true });
        var s3 = step(3, 'نفّذ الإقفال', el('div', { class: 'yc-exec' }, [
          el('label', { class: 'yc-check' }, [zd, el('span', { text: 'تصفير ديون العملاء المدينين (' + num(p.debtors_nonzero) + ' عميل · ' + money(p.debts_total) + ')' })]),
          p.banks_opening_nonzero ? el('label', { class: 'yc-check' }, [zb, el('span', { text: 'تصفير الأرصدة الافتتاحية للحسابات البنكية (' + num(p.banks_opening_nonzero) + ' · ' + money(p.banks_opening_total) + ')' })]) : null,
          el('div', { class: 'field' }, [el('label', { class: 'label', for: 'yc-confirm', text: 'للتأكيد اكتب: إقفال ' + yr }), conf]),
          s3Err, el('div', { class: 'yc-row' }, [go]),
        ]));
        page.appendChild(el('div', { class: 'yc-steps' }, [s1, s2, s3]));

        function sync() {
          s1.className = 'card yc-step' + (st.archive ? ' is-done' : '');
          s1.querySelector('.yc-step-n').textContent = st.archive ? '✓' : '1';
          clear(s1Info);
          if (st.archive) s1Info.appendChild(el('span', null, [icon('check', 14), ' نُزّلت ' + K.fmtDate(st.archive.at, true) + (st.archive.bytes ? ' · ' + (st.archive.bytes / 1024 / 1024).toFixed(2) + ' م.ب' : '') + ' · البصمة ', el('code', { dir: 'ltr', text: st.archive.sha.slice(0, 16) + '…' })]));
          s2.className = 'card yc-step' + (st.verified ? ' is-done' : st.archive ? '' : ' is-locked');
          s2.querySelector('.yc-step-n').textContent = st.verified ? '✓' : '2';
          s3.className = 'card yc-step' + (st.verified ? '' : ' is-locked');
          go.disabled = !(st.verified && !blockers.length && conf.value.trim() === 'إقفال ' + yr);
        }
        conf.addEventListener('input', sync);
        sync();

        dl.addEventListener('click', function () {
          UI.setBusy(dl, true, ' جارٍ تجهيز الملف…');
          fetch('/api/admin/agents/year-close/archive', { method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/gzip', 'X-CSRF-Token': K.csrf() }, body: JSON.stringify({ year: yr }) })
            .then(function (res) {
              if (!res.ok) return res.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || 'تعذّر تجهيز الملف (' + res.status + ')'); });
              var id = res.headers.get('X-Archive-Id'); var sha = res.headers.get('X-Archive-Sha256');
              var name = (/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || 'agents-archive-' + yr + '.json.gz';
              return res.blob().then(function (blob) {
                var a = el('a', { href: URL.createObjectURL(blob), download: name });
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
                st.archive = { id: id, sha: sha, bytes: blob.size, at: new Date().toISOString() }; st.verified = false;
                UI.setBusy(dl, false); sync();
                UI.toast('نُزّل ملف الأرشيف. احفظه ثم تحقق منه في الخطوة 2.', 'success');
              });
            })
            .catch(function (e) { UI.setBusy(dl, false); UI.toast(e.message, 'error'); });
        });

        function verify(file) {
          clear(s2Info); s2Info.appendChild(el('span', { class: 'muted', text: 'جارٍ فحص الملف…' }));
          readArchive(file).then(function (a) {
            clear(s2Info);
            if (!st.archive) throw new Error('نزّل النسخة الاحتياطية أولاً (الخطوة 1).');
            if (a.sha !== st.archive.sha) throw new Error('هذا الملف لا يطابق آخر نسخة نُزّلت. اختر الملف الصحيح أو نزّل نسخة جديدة.');
            if (Number(a.doc.year) !== yr) throw new Error('الملف لسنة أخرى.');
            st.verified = true; sync();
            s2Info.appendChild(el('div', { class: 'yc-ok' }, [icon('check', 16), el('span', { text: 'الملف سليم ومطابق: ' + num(a.doc.counts.transactions) + ' عملية، ' + num(a.doc.counts.ledger) + ' قيد، ' + num(a.doc.counts.balances) + ' رصيد.' })]));
          }).catch(function (e) {
            st.verified = false; sync(); clear(s2Info);
            s2Info.appendChild(el('div', { class: 'form-error', role: 'alert', text: e.message }));
          });
        }

        go.addEventListener('click', function () {
          s3Err.hidden = true;
          UI.confirm('تنفيذ الإقفال السنوي ' + yr, 'سيُحذف ' + num(p.transactions) + ' عملية و' + num(p.ledger) + ' قيداً نهائياً من قاعدة البيانات، وتصبح أرصدة ' + num(p.balances_nonzero) + ' حساباً صفراً' +
            (zd.checked ? '، وتُصفَّر ديون ' + num(p.debtors_nonzero) + ' عميل مدين' : '') + '. تأكد أن ملف الأرشيف محفوظ عندك.', 'نعم، نفّذ الإقفال', true).then(function (ok) {
            if (!ok) return;
            UI.setBusy(go, true, ' جارٍ الإقفال…');
            api('/agents/year-close/execute', { method: 'POST', body: { year: yr, archive_id: st.archive.id, sha256: st.archive.sha, confirm: conf.value.trim(),
              options: { zero_debts: zd.checked, zero_bank_opening: !!(p.banks_opening_nonzero && zb.checked) } } })
              .then(function () { UI.toast('تم الإقفال السنوي لسنة ' + yr + '.', 'success'); PAGES['agents-yearclose'](page, { year: yr }); })
              .catch(function (e) { UI.setBusy(go, false); s3Err.textContent = e.message; s3Err.hidden = false; });
          });
        });
      }
    };

    // ═════════════ عارض الأرشيف ═════════════
    var opened = null; // يبقى في الذاكرة فقط أثناء فتح الصفحة
    PAGES['agents-archive'] = function (page) {
      clear(page);
      page.appendChild(K.pageHead('عارض الأرشيف', 'افتح ملف أرشيف سنة مُقفلة لاستعراض عملياتها وقيودها وأرصدتها والبحث فيها وتصديرها. يُقرأ الملف على جهازك فقط.',
        [el('a', { class: 'btn btn-ghost btn-sm', href: '#/agents-yearclose' }, [icon('lock', 16), 'الإقفال السنوي'])]));
      var body = el('div');
      var err = el('div', { class: 'form-error', role: 'alert', hidden: true });
      page.appendChild(el('section', { class: 'card yc-open' }, [filePicker(opened ? 'فتح ملف آخر' : 'فتح ملف أرشيف', function (f) {
        err.hidden = true;
        readArchive(f).then(function (a) { opened = a; show(); }).catch(function (e) { err.textContent = e.message; err.hidden = false; });
      }), err]));
      page.appendChild(body);
      if (opened) show();

      function show() {
        clear(body);
        var d = opened.doc; var T = d.tables;
        var users = {}; (T.users || []).forEach(function (u) { users[u.id] = u.display_name || u.username; });
        var comps = {}; (T.companies || []).forEach(function (c) { comps[c.id] = c.name; });
        var banks = {}; (T.bank_accounts || []).forEach(function (b) { banks[b.id] = b.name + (b.account_number ? ' — ' + b.account_number : ''); });
        var debs = {}; (T.debtors || []).forEach(function (x) { debs[x.id] = x.name; });
        var exps = {}; (T.expense_accounts || []).forEach(function (x) { exps[x.code] = x.name; });
        function accName(id) {
          var s = String(id || ''); var i = s.indexOf('_'); var pre = s.slice(0, i); var rest = s.slice(i + 1);
          return SYS[s] || (pre === 'AGT' && users[rest]) || (pre === 'COMP' && comps[rest]) || (pre === 'BNK' && banks[rest]) || ((pre === 'CUST' || pre === 'DEBTOR') && debs[rest]) || (pre === 'EXP' && exps[rest]) || s;
        }
        function party(t) {
          return t.type === 'deposit' || t.type === 'bank_withdrawal' ? banks[t.bank_account_id] : t.type === 'delivery' ? users[t.to_agent_id]
            : t.type === 'collection' ? [t.customer_name, comps[t.company_id]].filter(Boolean).join(' — ') : t.type === 'expense' ? (exps[t.expense_type] || t.expense_type) : '';
        }
        body.appendChild(el('section', { class: 'card yc-head' }, [
          el('div', { class: 'yc-facts' }, [fact('السنة', String(d.year)), fact('أُنشئ', K.fmtDate(d.created_at, true)), fact('بواسطة', d.created_by || '—'),
            fact('العمليات', num(d.counts.transactions)), fact('القيود', num(d.counts.ledger)), fact('الحجم', (opened.bytes / 1024 / 1024).toFixed(2) + ' م.ب')]),
          el('p', { class: 'muted yc-sha' }, ['بصمة الملف (SHA-256): ', el('code', { dir: 'ltr', text: opened.sha })]),
        ]));

        var tabs = [
          { id: 'tx', label: 'العمليات', rows: T.transactions || [], cols: [['التاريخ', function (t) { return t.date + (t.time ? ' ' + String(t.time).slice(0, 5) : ''); }], ['النوع', function (t) { return (TYPE_LABEL[t.type] || t.type) + (t.is_reversed ? ' (معكوسة)' : ''); }],
            ['المبلغ', function (t) { return money(t.amount); }, 'num'], ['المندوب', function (t) { return users[t.agent_id] || '—'; }], ['الطرف', party], ['التفاصيل', function (t) { return t.details || ''; }]],
            filters: [['type', 'كل الأنواع', function (t) { return t.type; }, function (v) { return TYPE_LABEL[v] || v; }], ['agent', 'كل المناديب', function (t) { return t.agent_id; }, function (v) { return users[v] || v; }],
              ['month', 'كل الأشهر', function (t) { return String(t.date).slice(0, 7); }, function (v) { return v; }]], sum: function (t) { return Number(t.amount) || 0; } },
          { id: 'ledger', label: 'القيود', rows: T.ledger || [], cols: [['التاريخ', function (l) { return l.date; }], ['السند', function (l) { return l.voucher_number || ''; }], ['الحساب', function (l) { return accName(l.account_id); }],
            ['مدين', function (l) { return Number(l.debit) ? money(l.debit) : ''; }, 'num'], ['دائن', function (l) { return Number(l.credit) ? money(l.credit) : ''; }, 'num'], ['البيان', function (l) { return l.description || ''; }]],
            filters: [['acc', 'كل الحسابات', function (l) { return l.account_id; }, accName], ['month', 'كل الأشهر', function (l) { return String(l.date).slice(0, 7); }, function (v) { return v; }]] },
          { id: 'bal', label: 'الأرصدة قبل الإقفال', rows: T.balances || [], cols: [['المجموعة', function (b) { return SYS[b.account_id] ? 'حسابات النظام' : groupOf(String(b.account_id).split('_')[0]); }], ['الحساب', function (b) { return accName(b.account_id); }],
            ['الرصيد', function (b) { return money(b.balance); }, 'num']], filters: [], sum: function (b) { return Number(b.balance) || 0; } },
          { id: 'fd', label: 'الإيداعات الفاشلة', rows: T.failed_deposits || [], cols: [['التاريخ', function (f) { return f.date; }], ['المندوب', function (f) { return users[f.agent_id] || '—'; }], ['الحساب', function (f) { return banks[f.bank_account_id] || ''; }],
            ['المبلغ', function (f) { return money(f.amount); }, 'num'], ['المسترد', function (f) { return f.refund_amount ? money(f.refund_amount) : ''; }, 'num'], ['الحالة', function (f) { return f.status; }]], filters: [] },
          { id: 'tr', label: 'طلبات العهدة', rows: T.transfer_requests || [], cols: [['التاريخ', function (x) { return String(x.created_at || '').slice(0, 10); }], ['من', function (x) { return users[x.from_user_id] || '—'; }], ['إلى', function (x) { return users[x.to_user_id] || '—'; }],
            ['المبلغ', function (x) { return money(x.amount); }, 'num'], ['الحالة', function (x) { return x.status; }], ['السبب', function (x) { return x.reason || ''; }]], filters: [] },
          { id: 'nt', label: 'الإشعارات', rows: T.notifications || [], cols: [['التاريخ', function (x) { return String(x.created_at || '').slice(0, 16).replace('T', ' '); }], ['العنوان', function (x) { return x.title || ''; }], ['النص', function (x) { return x.body || ''; }]], filters: [] },
        ];
        var bar = el('div', { class: 'status-tabs yc-tabs', role: 'tablist' });
        var holder = el('div');
        tabs.forEach(function (t, i) {
          bar.appendChild(el('button', { type: 'button', role: 'tab', class: 'tab' + (i === 0 ? ' active' : ''), 'aria-selected': i === 0 ? 'true' : 'false', 'data-tab': t.id,
            onclick: function (e) { Array.prototype.forEach.call(bar.children, function (b) { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); }); e.currentTarget.classList.add('active'); e.currentTarget.setAttribute('aria-selected', 'true'); grid(t); } },
          [t.label, el('span', { class: 'count', text: num(t.rows.length) })]));
        });
        body.appendChild(bar); body.appendChild(holder);
        grid(tabs[0]);

        function grid(t) {
          clear(holder);
          var q = el('input', { class: 'input', type: 'search', placeholder: 'بحث…', 'aria-label': 'بحث في ' + t.label, id: 'yc-q' });
          var sels = t.filters.map(function (f) {
            var vals = {}; t.rows.forEach(function (r) { var v = f[2](r); if (v) vals[v] = 1; });
            var s = el('select', { class: 'select', 'aria-label': f[1] }, [el('option', { value: '', text: f[1] })].concat(Object.keys(vals).sort().map(function (v) { return el('option', { value: v, text: f[3](v) }); })));
            s.addEventListener('change', function () { pg = 0; draw(); });
            return s;
          });
          var info = el('span', { class: 'muted' });
          var exp = el('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, [icon('download', 16), 'تصدير CSV']);
          var list = el('div', { class: 'card' });
          var pager = el('div', { class: 'yc-pager' });
          holder.appendChild(el('div', { class: 'yc-filters' }, [q].concat(sels).concat([info, exp])));
          holder.appendChild(list); holder.appendChild(pager);
          var pg = 0; var SIZE = 50; var filtered = [];
          function text(r) { return t.cols.map(function (c) { return c[1](r); }).join(' ').toLowerCase(); }
          function draw() {
            var s = q.value.trim().toLowerCase();
            filtered = t.rows.filter(function (r) {
              for (var i = 0; i < sels.length; i++) if (sels[i].value && String(t.filters[i][2](r)) !== sels[i].value) return false;
              return !s || text(r).indexOf(s) >= 0;
            });
            var total = t.sum ? filtered.reduce(function (a, r) { return a + t.sum(r); }, 0) : null;
            info.textContent = num(filtered.length) + ' سجل' + (total != null ? ' · المجموع ' + money(total) : '');
            clear(list);
            if (!filtered.length) { list.appendChild(K.emptyState('لا توجد سجلات', s ? 'جرّب كلمة بحث أخرى.' : null, 'search')); clear(pager); return; }
            var pages = Math.ceil(filtered.length / SIZE); if (pg >= pages) pg = pages - 1;
            var rows = filtered.slice(pg * SIZE, pg * SIZE + SIZE);
            list.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table' }, [
              el('thead', null, el('tr', null, t.cols.map(function (c) { return el('th', { text: c[0] }); }))),
              el('tbody', null, rows.map(function (r) { return el('tr', null, t.cols.map(function (c) { return el('td', { class: c[2] || '', text: c[1](r) }); })); })),
            ])));
            clear(pager);
            if (pages > 1) {
              pager.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: pg === 0, onclick: function () { pg--; draw(); } }, 'السابق'));
              pager.appendChild(el('span', { class: 'muted', text: 'صفحة ' + (pg + 1) + ' من ' + pages }));
              pager.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: pg >= pages - 1, onclick: function () { pg++; draw(); } }, 'التالي'));
            }
          }
          q.addEventListener('input', UI.debounce(function () { pg = 0; draw(); }, 200));
          exp.addEventListener('click', function () {
            var lines = [t.cols.map(function (c) { return K.csvCell(c[0]); }).join(',')].concat(filtered.map(function (r) { return t.cols.map(function (c) { return K.csvCell(c[1](r)); }).join(','); }));
            K.download('archive-' + d.year + '-' + t.id + '.csv', lines.join('\r\n'));
          });
          draw();
        }
      }
    };
  };
})();
