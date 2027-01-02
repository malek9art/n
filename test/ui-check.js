'use strict';
/* فحص واجهات حقيقي بالمتصفح (Playwright): سطح المكتب والجوال، الوضع الداكن، ومسار إرسال كامل.
   التشغيل: npm run test:ui  — يستخدم قاعدة بيانات تجريبية مؤقتة ولا يلمس البيانات الحقيقية. */
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { startServer, buildAnswers } = require('./helpers');

const SHOTS = process.env.UI_SHOTS_DIR || null;

/** صورة PNG صالحة صغيرة (لون واحد) لاختبار رفع وثيقة الهوية. */
function makePng(w = 120, h = 80) {
  const zlib = require('node:zlib');
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 7; raw[o + 1] = 155; raw[o + 2] = 181; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** يملأ نموذج فتح الحساب كما يفعل العميل. */
async function fillAccountForm(p, tag) {
  const pick = (key, i) => p.click('label[for="f_' + key + '_' + i + '"]');
  await pick('account_type', 0);
  if (await p.isVisible('#f_branch_id')) await p.selectOption('#f_branch_id', { index: 1 });
  await pick('currencies', 0); await pick('currencies', 2);
  await pick('purposes', 0);
  await p.selectOption('#f_expected_volume', 'lt1k');
  await p.fill('#f_full_name', 'سالم أحمد علي ' + tag);
  await pick('gender', 0);
  await p.fill('#f_birth_date', '1990-05-01');
  await p.selectOption('#f_nationality', 'YE');
  await p.fill('#f_occupation', 'تاجر');
  await p.selectOption('#f_source_of_funds', 'business');
  await p.selectOption('#f_id_type', 'national_id');
  await p.fill('#f_id_number', '0112233' + (tag === 'desktop' ? '44' : '55'));
  await p.fill('#f_id_issue_date', '2022-01-10');
  await p.fill('#f_id_expiry_date', '2031-01-10');
  await p.setInputFiles('#f_doc_id_front', { name: 'id-front.png', mimeType: 'image/png', buffer: makePng() });
  await p.waitForSelector('[data-key="doc_id_front"] img.thumb');
  // البطاقة الشخصية: الوجه الخلفي إلزامي وظاهر؛ يختفي عند اختيار الجواز
  await p.selectOption('#f_id_type', 'passport');
  assert.equal(await p.isVisible('[data-key="doc_id_back"]'), false, 'الجواز: الوجه الأمامي فقط');
  await p.selectOption('#f_id_type', 'national_id');
  assert.equal(await p.isVisible('[data-key="doc_id_back"]'), true);
  await p.setInputFiles('#f_doc_id_back', { name: 'id-back.png', mimeType: 'image/png', buffer: makePng() });
  await p.waitForSelector('[data-key="doc_id_back"] img.thumb');
  await p.fill('#f_phone', '٧٧٧١٢٣٤٥' + (tag === 'desktop' ? '٦' : '٧'));
  assert.equal(await p.isChecked('#same_whatsapp'), true, 'الواتساب = نفس رقم الجوال افتراضياً');
  // سيلفي مع الهوية من الكاميرا مباشرة (كاميرا وهمية في المتصفح)
  assert.equal(await p.$('[data-key="doc_selfie"] input[type=file]'), null, 'لا يوجد اختيار ملف للسيلفي');
  await p.click('[data-key="doc_selfie"] .cam-open');
  await p.waitForSelector('.cam-video');
  await p.waitForFunction(() => { const v = document.querySelector('.cam-video'); return v && v.videoWidth > 0; });
  await p.click('.cam-shoot');
  await p.waitForSelector('[data-key="doc_selfie"] .cam-shot');
  await p.fill('#f_city', 'صنعاء');
  await pick('acts_for_self', 0);
  await pick('is_pep', 0);
  await p.click('.consent span');
  assert.equal(await p.isChecked('#f_consent'), true);
}

(async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  // شريط «ثبّت التطبيق» يغطي أسفل الصفحة؛ يُفحص في test:pwa، فنؤجّله هنا في كل جلسة
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (o) => {
    const c = await newContext(o);
    await c.addInitScript(() => { for (const k of ['emp', 'admin']) localStorage.setItem('pwa_dismiss_' + k, String(Date.now())); });
    return c;
  };
  const errors = [];
  const watch = (p, tag) => {
    p.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() !== 'error' || /401|409/.test(m.text())) return;
      // مكتبة رسم PDF تحاول حقن أنماط للعناصر الوهمية (::before) فتمنعها سياسة CSP الصارمة؛ لا تُستخدم في صفحات التقرير
      if (tag === 'report' && /Applying inline style violates/.test(m.text())) return;
      errors.push(`${tag}: ${m.text()}`);
    });
  };
  const shot = async (p, name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
  };
  let step = '';
  const log = (s) => { step = s; console.log('•', s); };
  try {
    for (const [label, viewport] of [['desktop', { width: 1366, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
      const num = label === 'desktop' ? 'EMP1021' : 'EMP1022';
      const code = num.replace('EMP', 'DEMO');
      const ctx = await browser.newContext({ viewport, locale: 'ar', permissions: ['camera'], acceptDownloads: true });
      const p = await ctx.newPage();
      watch(p, label);

      log(`${label}: صفحة البداية`);
      await p.goto(srv.base + '/survey');
      await p.waitForSelector('.hero');
      assert.equal(await p.getAttribute('html', 'dir'), 'rtl');
      await shot(p, `${label}-landing`);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'لا يوجد تمرير أفقي');

      log(`${label}: تسجيل دخول الموظف`);
      await p.click('text=ابدأ الاستبيان');
      await p.fill('#empNum', num);
      await p.fill('#empCode', 'BADCODE1');
      await p.click('button[type=submit]');
      await p.waitForSelector('.form-error:not([hidden])');
      await p.fill('#empCode', code);
      await p.click('button[type=submit]');
      await p.waitForSelector('.q-card');

      log(`${label}: التحقق من الحقول الإلزامية`);
      await p.click('text=التالي'); // الملف الوظيفي: مدة العمل إلزامية وغير مُعبّأة
      await p.waitForSelector('.q-error:not(:empty)');
      await p.locator('.q-card', { hasText: 'مدة العمل' }).locator('label').first().click();
      await p.click('text=التالي');
      await p.waitForTimeout(250);
      assert.ok(await p.$('text=ما مدى رضاك العام عن العمل في الشركة؟'), 'انتقل إلى محور الرضا');
      await p.click('text=التالي'); // محور الرضا دون إجابة
      await p.waitForSelector('.q-error:not(:empty)');

      log(`${label}: الإجابة بالنقر على محور الرضا`);
      for (const g of await p.$$('.q-card .rating')) { const opts = await g.$$('.rating-opt'); await opts[3].click(); }
      for (const t of await p.$$('.q-card textarea, .q-card input[type=text]')) await t.fill('اختبار واجهة: تقليل ضغط العمل');
      await shot(p, `${label}-section`);
      await p.click('text=التالي');
      await p.waitForTimeout(250);
      assert.equal(await p.$$eval('.q-error:not(:empty)', (e) => e.length), 0);

      log(`${label}: الحفظ المؤقت واستكمال الإجابات بعد إعادة التحميل`);
      const form = await p.evaluate(() => fetch('/api/employee/form', { credentials: 'same-origin' }).then((r) => r.json()));
      const draftKey = await p.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('hs_draft_')));
      assert.ok(draftKey, 'المسودة محفوظة محلياً');
      const draft = JSON.parse(await p.evaluate((k) => localStorage.getItem(k), draftKey));
      assert.equal(draft.answers.js_overall, 4, 'إجابة النقر محفوظة في المسودة');
      const answers = buildAnswers(form, { ...draft.answers, food_choice: 'restaurant' });
      await p.evaluate(([k, a]) => localStorage.setItem(k, JSON.stringify({ answers: a, section: 2, savedAt: Date.now() })), [draftKey, answers]);
      await p.reload();
      await p.waitForSelector('.hero');
      await p.click('text=ابدأ الاستبيان'); // يستأنف الجلسة القائمة دون طلب الرمز مجدداً
      await p.waitForSelector('.q-card');
      for (let i = 0; i < 12 && !(await p.$('text=تأكيد وإرسال الإجابات')); i++) {
        const next = (await p.$('button:has-text("مراجعة الإجابات")')) || (await p.$('button:has-text("التالي")'));
        if (!next) break;
        await next.click();
        await p.waitForTimeout(200);
        if (await p.$('.q-error:not(:empty)')) {
          throw new Error('حقل إلزامي فارغ غير متوقع: ' + await p.$eval('.q-error:not(:empty)', (e) => e.closest('.q-card').querySelector('.q-title').textContent));
        }
      }

      log(`${label}: المراجعة والإرسال`);
      await p.waitForSelector('.review');
      await shot(p, `${label}-review`);
      await p.click('text=تأكيد وإرسال الإجابات');
      await p.waitForSelector('.success-mark');
      await shot(p, `${label}-thanks`);
      const stored = (await srv.db.prepare('SELECT COUNT(*) c FROM survey_responses r JOIN employees e ON e.id = r.employee_id WHERE e.employee_number = ?').get(num)).c;
      assert.equal(stored, 1, 'الإجابة محفوظة في قاعدة البيانات');
      assert.equal(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hs_draft_')).length), 0, 'المسودة حُذفت بعد الإرسال');


      log(label + ': نموذج فتح الحساب');
      await p.goto(srv.base + '/open-account');
      await p.waitForSelector('.af-section');
      await shot(p, label + '-account-form');
      await p.click('.af-submit button');
      await p.waitForSelector('.af-field.has-error');
      assert.ok((await p.$$('.af-field.has-error')).length >= 5, 'أخطاء الحقول الإلزامية ظاهرة');
      await fillAccountForm(p, label);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'النموذج بلا تمرير أفقي');
      await p.click('.af-submit button');
      await p.waitForSelector('.ref-big');
      const ref = (await p.textContent('.ref-big')).trim();
      assert.match(ref, /^AC-\d{4}-\d{5}$/);
      await shot(p, label + '-account-done');
      const app = (await srv.db.prepare("SELECT a.phone, a.whatsapp, a.status, (SELECT COUNT(*) FROM customer_documents d WHERE d.application_id = a.id) docs, (SELECT mime FROM customer_documents d WHERE d.application_id = a.id AND d.kind = 'doc_selfie') selfie FROM customer_applications a WHERE reference = ?").get(ref));
      assert.equal(app.status, 'new');
      assert.equal(app.docs, 3, 'وجها البطاقة وصورة السيلفي محفوظة');
      assert.equal(app.selfie, 'image/jpeg', 'السيلفي ملتقط من الكاميرا');
      assert.match(app.phone, /^7771234/, 'الأرقام العربية حُوّلت');
      assert.equal(app.whatsapp, app.phone, 'رقم الواتساب = الجوال');

      log(`${label}: لوحة التحكم`);
      await p.goto(srv.base + '/');
      await p.waitForSelector('#username');
      await p.fill('#username', 'owner');
      await p.fill('#password', 'Demo-Pass-2026');
      await p.click('button[type=submit]');
      await p.waitForSelector('.kpis');
      await p.waitForTimeout(700);
      const kpi = await p.$$eval('.kpi-value', (e) => e.map((x) => x.textContent));
      const participants = (await srv.db.prepare('SELECT COUNT(*) c FROM survey_participations').get()).c;
      assert.ok(kpi[1].includes(String(participants)), 'عدد المشاركين في البطاقة يطابق القاعدة');
      await shot(p, `${label}-admin-overview`);

      if (label === 'desktop') {
        log('desktop: النقر على الرسم يفتح الإجابات المرتبطة');
        const canvas = await p.$('.chart-box canvas');
        const box = await canvas.boundingBox();
        const pt = await p.evaluate(() => { const c = Object.values(Chart.instances)[0]; const m = c.getDatasetMeta(0).data[3]; return { x: m.x, y: m.y + 5 }; });
        await p.mouse.click(box.x + pt.x, box.y + pt.y);
        await p.waitForURL(/#\/responses\?satisfaction=4/);
        await p.waitForSelector('tbody tr');

        log('desktop: درج الإجابة الكاملة');
        await p.click('tbody tr');
        await p.waitForSelector('.drawer .qa');
        await p.keyboard.press('Escape');

        log('desktop: مساحتا العمل منفصلتان');
        assert.equal(await p.$$eval('.ws-tab', (e) => e.length), 5, 'الاستبيانات + العملاء + الموارد البشرية + العهد والأصول + المناديب');
        assert.equal(await p.isVisible('.survey-select'), true);
        await p.click('.ws-tab[data-ws="customers"]');
        await p.waitForURL(/#\/customers/);
        await p.waitForSelector('#page tbody tr');
        assert.equal(await p.isVisible('.survey-select'), false, 'محدد الاستبيان مخفي في مساحة العملاء');
        assert.equal(await p.isVisible('.nav-item[data-route="overview"]'), false, 'عناصر الاستبيان مخفية في مساحة العملاء');
        assert.equal(await p.isVisible('.nav-item[data-route="admins"]'), true);
        await p.click('.ws-tab[data-ws="surveys"]');
        await p.waitForURL(/#\/overview/);

        for (const r of ['analytics', 'nominations', 'food', 'challenges', 'insights', 'manage', 'employees', 'admins', 'logs', 'settings', 'customers', 'links', 'customer-links']) {
          log('desktop: صفحة ' + r);
          await p.goto(srv.base + '/#/' + r);
          await p.waitForFunction(() => !document.querySelector('#page > .empty .spinner'));
          await p.waitForTimeout(300);
          assert.equal(await p.$('#page .alert-danger'), null, 'لا أخطاء في صفحة ' + r);
        }


        log('desktop: سجلات العملاء والمراجعة');
        await p.goto(srv.base + '/#/customers');
        await p.waitForSelector('#page tbody tr');
        await shot(p, 'desktop-admin-customers');
        await p.click('#page tbody tr:has-text("desktop")');
        await p.waitForSelector('.drawer .doc img');
        await p.selectOption('.review-box select', 'approved');
        await p.fill('.review-box input', '100200300');
        await p.click('.review-box .btn-primary');
        log('desktop: خيار رسالة واتساب بعد القبول');
        await p.waitForSelector('.modal .wa-to');
        const waText = await p.inputValue('.modal textarea');
        assert.match(waText, /تمت الموافقة/);
        assert.match(waText, /100200300/);
        await p.waitForTimeout(350);
        await shot(p, 'desktop-admin-whatsapp');
        await p.click('.modal button:has-text("لاحقاً")');
        await p.waitForSelector('.drawer .drawer-head .badge-success');
        await shot(p, 'desktop-admin-customer-drawer');
        await p.keyboard.press('Escape');
        assert.equal((await srv.db.prepare("SELECT status FROM customer_applications WHERE account_number = '100200300'").get()).status, 'approved');

        log('desktop: روابط المشاركة');
        await p.goto(srv.base + '/#/links');
        await p.waitForSelector('.link-card img.qr');
        assert.equal(await p.$$eval('.link-card', (e) => e.length), 2);
        assert.match(await p.textContent('#page'), /استبيان رضا الموظفين/);
        await p.goto(srv.base + '/#/customer-links');
        await p.waitForSelector('.link-card img.qr');
        assert.match(await p.textContent('#page'), /نموذج فتح حساب العملاء/);
        await shot(p, 'desktop-admin-links');

        log('desktop: الوضع الداكن');
        await p.goto(srv.base + '/#/overview');
        await p.waitForSelector('.kpis');
        await p.click('[aria-label="تبديل الوضع الداكن"]');
        assert.equal(await p.getAttribute('html', 'data-theme'), 'dark');
        await p.waitForTimeout(500);
        await shot(p, 'desktop-admin-dark');

        log('desktop: تقرير PDF');
        const rp = await ctx.newPage();
        watch(rp, 'report');
        await rp.goto(srv.base + '/admin/report.html?survey=1');
        await rp.waitForSelector('.r-cover');
        const pdf = await rp.pdf({ format: 'A4', printBackground: true });
        assert.ok(pdf.length > 20000, 'ملف PDF غير فارغ');

        log('desktop: تنزيل سجلات العملاء PDF (الكل، ملفات كاملة)');
        await rp.goto(srv.base + '/admin/report.html?customers=all&full=1');
        await rp.waitForSelector('.pg .hero');
        await rp.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
        const pagesCount = await rp.$$eval('.pg', (e) => e.length);
        assert.ok(pagesCount >= 3, 'صفحة ملخص + ملف لكل عميل');
        const overflow = await rp.$$eval('.pg-body', (e) => e.filter((b) => b.scrollHeight > b.clientHeight + 1).length);
        assert.equal(overflow, 0, 'لا محتوى مقصوص في الصفحات');
        if (SHOTS) for (let i = 0; i < Math.min(pagesCount, 4); i++) await (await rp.$$('.pg'))[i].screenshot({ path: path.join(SHOTS, 'customers-pdf-page' + (i + 1) + '.png') });
        const [dl] = await Promise.all([rp.waitForEvent('download', { timeout: 60000 }), rp.click('#pdfBtn')]);
        const file = await dl.path();
        const buf = fs.readFileSync(file);
        assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
        assert.ok(buf.length > 50000, 'ملف PDF يحتوي الصفحات');
        if (SHOTS) fs.copyFileSync(file, path.join(SHOTS, 'customers.pdf'));
        assert.match(dl.suggestedFilename(), /^customers-\d{4}-\d{2}-\d{2}\.pdf$/);

        log('desktop: ملف عميل واحد PDF');
        const one = (await srv.db.prepare("SELECT id, reference FROM customer_applications WHERE account_number = '100200300'").get());
        const [dl2] = await Promise.all([rp.waitForEvent('download', { timeout: 60000 }), rp.goto(srv.base + '/admin/report.html?customer=' + one.id + '&download=1')]);
        assert.equal(dl2.suggestedFilename(), one.reference + '.pdf');
        if (SHOTS) fs.copyFileSync(await dl2.path(), path.join(SHOTS, 'customer-one.pdf'));

        log('desktop: مستخدم سجلات العملاء فقط');
        const cctx = await browser.newContext({ viewport, locale: 'ar' });
        const cp = await cctx.newPage();
        watch(cp, 'clerk');
        await cp.goto(srv.base + '/');
        await cp.waitForSelector('#username');
        await cp.fill('#username', 'clerk');
        await cp.fill('#password', 'Demo-Pass-2026');
        await cp.click('button[type=submit]');
        await cp.waitForSelector('#page .status-tabs .tab');
        assert.match(cp.url(), /#\/customers/, 'يبدأ في سجلات العملاء');
        assert.equal(await cp.$('.ws-tab'), null, 'لا يوجد تبديل لمساحة الاستبيانات');
        assert.equal(await cp.isVisible('.survey-select'), false);
        assert.equal(await cp.$('.nav-item[data-route="overview"]'), null);
        await cp.goto(srv.base + '/#/analytics');
        await cp.waitForFunction(() => location.hash === '#/customers' && document.querySelector('#page .status-tabs .tab'));
        await shot(cp, 'desktop-clerk-customers');
        await cctx.close();
      } else {
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'لوحة التحكم بلا تمرير أفقي على الجوال');
      }
      await ctx.close();
    }
    // ───────── الموارد البشرية (مستخدم بلا صلاحية رواتب) ─────────
    {
      log('hr: دخول مسؤول شؤون الموظفين');
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
      const p = await ctx.newPage();
      watch(p, 'hr');
      await p.goto(srv.base + '/');
      await p.waitForSelector('#username');
      await p.fill('#username', 'hrofficer');
      await p.fill('#password', 'Demo-Pass-2026');
      await p.click('button[type=submit]');
      await p.waitForSelector('#page .hr-alerts');
      assert.match(p.url(), /#\/hr-home/, 'يبدأ في لوحة الموارد البشرية');
      assert.equal(await p.$('.nav-item[data-route="customers"]'), null, 'لا وصول لسجلات العملاء');
      await shot(p, 'hr-home');
      for (const r of ['hr-employees', 'employees', 'hr-contracts', 'hr-notify', 'hr-links', 'hr-settings']) {
        log('hr: صفحة ' + r);
        await p.goto(srv.base + '/#/' + r);
        await p.waitForFunction(() => document.querySelector('#page .page-head, #page h1') && !document.querySelector('#page .skeleton'));
        await p.waitForTimeout(150);
        await shot(p, r);
      }
      log('hr: الرواتب مخفية عن مستخدم بلا صلاحية رواتب');
      const list = await p.evaluate(() => fetch('/api/admin/hr/contracts').then((r) => r.json()));
      assert.equal(list.salary_hidden, true);
      assert.ok(list.items.every((c) => !('basic_salary' in c)));
      log('hr: ملف موظف (الدرج)');
      await p.goto(srv.base + '/#/hr-employees');
      await p.waitForSelector('#page tbody tr');
      await p.click('#page tbody tr');
      await p.waitForSelector('.drawer, [role=dialog]');
      await shot(p, 'hr-drawer');
      log('hr: مستند العقد');
      const active = list.items.find((c) => c.status === 'active');
      await p.goto(srv.base + '/contract.html?id=' + active.id);
      await p.waitForSelector('.pg');
      await p.waitForSelector('#notice >> text=لا يملك صلاحية الرواتب'); // تنبيه إخفاء الراتب
      assert.equal(await p.isVisible('#pdfBtn'), false, 'لا تنزيل دون صلاحية الرواتب');
      await ctx.close();
    }

    // ───────── بوابة الموظف ─────────
    {
      log('portal: دخول خاطئ ثم صحيح');
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ar' });
      const p = await ctx.newPage();
      watch(p, 'portal');
      await p.goto(srv.base + '/employee');
      await p.waitForSelector('#empNum');
      assert.equal(await p.getAttribute('link[rel=manifest]', 'href'), '/employee.webmanifest');
      await p.fill('#empNum', 'EMP1001');
      await p.fill('#empPw', 'wrong-pass-1');
      await p.click('button[type=submit]');
      await p.waitForSelector('.form-error:not([hidden])');
      await p.fill('#empPw', 'Demo-Pass-2026');
      await p.click('button[type=submit]');
      log('portal: عرض تفعيل الدخول السريع بعد الدخول بكلمة المرور ثم «ليس الآن»');
      await p.waitForSelector('.quick-card .pin-pad');
      await shot(p, 'portal-quick-offer');
      await p.click('.quick-card >> text=ليس الآن');
      await p.waitForSelector('.emp-hello');
      await p.waitForSelector('.emp-tabs:not([hidden])');
      assert.ok(await p.isVisible('.emp-card >> text=طلباتي'));
      assert.equal(await p.$('text=عقدي الحالي'), null, 'العقد لا يظهر في البوابة');
      await shot(p, 'portal-home');
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'البوابة بلا تمرير أفقي');
      log('portal: الإشعارات وتعليمها كمقروءة');
      const unreadBefore = Number(await p.textContent('.emp-dot'));
      await p.click('.emp-tab[href="#/notifications"]');
      await p.waitForSelector('.emp-notif.unread');
      await p.click('.emp-notif.unread');
      await p.waitForSelector('.modal');
      await p.keyboard.press('Escape');
      await p.waitForFunction((n) => { const d = document.querySelector('.emp-dot'); return (d ? Number(d.textContent) : 0) === n - 1; }, unreadBefore);
      for (const r of ['requests', 'attendance', 'profile']) {
        log('portal: ' + r);
        await p.click(`.emp-tab[href="#/${r}"]`);
        await p.waitForFunction((rr) => location.hash === '#/' + rr && document.querySelector('.emp-hello') && !document.querySelector('.loading-screen'), r);
        await shot(p, 'portal-' + r);
      }
      log('portal: المستندات من «حسابي»');
      await p.click('a.emp-doc-link');
      await p.waitForFunction(() => location.hash === '#/documents' && document.querySelector('.emp-hello h1') && !document.querySelector('.loading-screen'));
      assert.ok(await p.isVisible('.emp-tab.active[href="#/profile"]'), 'المستندات ضمن تبويب حسابي');

      log('portal: عهدتي والإقرار بالاستلام');
      await p.goto(srv.base + '/employee#/profile');
      await p.waitForSelector('a[href="#/custody"]');
      await p.click('a[href="#/custody"]');
      await p.waitForSelector('.emp-hello >> text=عهدتي');
      assert.ok(await p.isVisible('.emp-tab.active[href="#/profile"]'), 'عهدتي ضمن تبويب حسابي');
      await p.waitForSelector('.emp-row >> text=بانتظار إقرارك');
      await shot(p, 'portal-custody');
      const pending = await p.$$('.emp-row >> text=أقرّ بالاستلام');
      await p.click('.emp-row .btn-primary');
      await p.waitForSelector('.modal');
      await p.click('.modal-foot .btn-primary');
      await p.waitForFunction((n) => document.querySelectorAll('.emp-row .btn-primary').length === n - 1, pending.length);

      log('portal: تسجيل الحضور بالرمز من شاشة الفرع');
      await srv.db.prepare("DELETE FROM hr_attendance WHERE employee_id = (SELECT id FROM employees WHERE employee_number = 'EMP1001')").run();
      const kiosk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      watch(kiosk, 'kiosk');
      await kiosk.goto(srv.base + '/attendance-screen#k=demo-kiosk-screen-key-2026');
      await kiosk.waitForSelector('#qr:not([hidden])');
      assert.equal(new URL(kiosk.url()).hash, '', 'المفتاح يُزال من شريط العنوان');
      await shot(kiosk, 'kiosk');
      const kcode = (await kiosk.textContent('#code')).replace(/\s/g, '');
      assert.match(kcode, /^\d{6}$/);
      await kiosk.close();
      await p.click('.emp-tab[href="#/attendance"]');
      await p.waitForSelector('.emp-punch .emp-punch-grid');
      await p.click('.emp-punch-btn');
      await p.waitForSelector('.emp-code');
      await p.fill('.emp-code', kcode);
      await p.click('.emp-code-form button');
      await p.waitForSelector('.emp-punched');
      assert.ok(await p.isVisible('text=سُجّل حضورك'));
      await shot(p, 'portal-punched');
      assert.match(p.url(), /#\/attendance$/, 'الرابط لا يحتفظ بالرمز');
      log('portal: تقديم طلب إجازة');
      await p.click('.emp-tab[href="#/requests"]');
      await p.waitForSelector('.emp-seg');
      await p.click('a[href="#/requests/new"]');
      await p.waitForSelector('.emp-types');
      await shot(p, 'portal-request-types');
      await p.click('a[href="#/requests/new/leave"]');
      await p.waitForSelector('#rq_leave_type');
      const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
      await p.click('button[type=submit]');
      await p.waitForSelector('.form-error:not([hidden])');
      await p.selectOption('#rq_leave_type', 'sick');
      await p.fill('#rq_start_date', day(50));
      await p.fill('#rq_end_date', day(52));
      await p.dispatchEvent('#rq_end_date', 'change');
      await p.waitForSelector('.emp-form .alert-info:not([hidden])');
      await p.setInputFiles('#rq_file', { name: 'report.png', mimeType: 'image/png', buffer: makePng() });
      await shot(p, 'portal-request-form');
      await p.click('button[type=submit]');
      await p.waitForSelector('.emp-timeline');
      assert.match(p.url(), /#\/requests\/\d+$/);
      const reqId = Number(p.url().split('/').pop());
      await shot(p, 'portal-request-detail');
      log('portal: الرد على الطلب');
      await p.fill('.emp-reply textarea', 'سأرسل التقرير الأصلي غداً');
      await p.click('.emp-reply button[type=submit]');
      await p.waitForSelector('.emp-timeline li.mine');
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
      await ctx.close();

      log('portal: كلمة مؤقتة تفرض التغيير');
      const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ar' });
      const q = await c2.newPage();
      watch(q, 'portal-temp');
      // بصمة افتراضية (WebAuthn) لاختبار تفعيل البصمة والدخول بها فعلياً
      const cdp = await c2.newCDPSession(q);
      await cdp.send('WebAuthn.enable');
      await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
      // البصمة لا تعمل على عنوان IP — نفتح نفس الخادم باسم localhost (كما في الموقع الفعلي باسم نطاق)
      await q.goto(srv.base.replace('127.0.0.1', 'localhost') + '/employee');
      await q.waitForSelector('#empNum');
      await q.fill('#empNum', 'EMP1002');
      await q.fill('#empPw', 'TEMP2026');
      await q.click('button[type=submit]');
      await q.waitForSelector('#newPw');
      assert.equal(await q.isVisible('.emp-tabs'), false, 'لا تنقل قبل تغيير الكلمة المؤقتة');
      await q.fill('#curPw', 'TEMP2026');
      await q.fill('#newPw', 'MyNewPass2026');
      await q.fill('#newPw2', 'MyNewPass2026');
      await q.click('button[type=submit]');
      log('portal: بعد تغيير الكلمة المؤقتة يُعرض تفعيل الدخول السريع، ثم الدخول بالرمز');
      await q.waitForSelector('.quick-card >> text=فعّل الدخول السريع');
      const tap = async (pin) => { for (const d of pin) await q.click(`.pin-key.num:text-is("${d}")`); await q.click('.pin-ok'); };
      await tap('2580');
      await q.waitForSelector('text=أعد إدخال الرمز للتأكيد');
      await tap('2580');
      await q.waitForSelector('.quick-card >> text=تم تفعيل الرمز السري');
      await q.click('.quick-card .btn-primary');
      await q.waitForFunction(() => document.querySelector('.emp-hello') || (document.querySelector('.quick-card .form-error:not([hidden])')), null, { timeout: 15000 });
      const bioErr = await q.locator('.quick-card .form-error:not([hidden])').textContent().catch(() => null);
      assert.equal(bioErr, null, 'خطأ تفعيل البصمة: ' + bioErr);
      await q.waitForSelector('.emp-tabs:not([hidden])');
      assert.equal(Number((await srv.db.prepare("SELECT COUNT(*) AS n FROM employee_passkeys p JOIN employees e ON e.id = p.employee_id WHERE e.employee_number = 'EMP1002'").get()).n), 1, 'سُجّلت البصمة');
      assert.equal(await q.locator('.emp-quick-cta').count(), 0, 'لا بطاقة تفعيل بعد التفعيل');
      // انتهاء الجلسة: يظهر الدخول السريع بالرمز
      await c2.clearCookies({ name: 'hs_portal' }).catch(async () => {
        const keep = (await c2.cookies()).filter((c) => c.name !== 'hs_portal'); await c2.clearCookies(); await c2.addCookies(keep);
      });
      await q.reload();
      await q.waitForSelector('.quick-card .pin-pad');
      await q.waitForSelector('.quick-bio-row .pin-bio');
      await shot(q, 'portal-quick-pin-bio');
      await tap('2580');
      await q.waitForSelector('.emp-hello');
      log('portal: الدخول بالبصمة');
      {
        const keep = (await c2.cookies()).filter((c) => c.name !== 'hs_portal'); await c2.clearCookies(); await c2.addCookies(keep);
      }
      await q.reload();
      await q.waitForSelector('.quick-bio-row .pin-bio');
      await q.click('.quick-bio-row .pin-bio');
      await q.waitForSelector('.emp-hello');
      await c2.close();

      log('hr: معالجة الطلب من لوحة التحكم');
      const ac = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
      const a = await ac.newPage();
      watch(a, 'hr-requests');
      await a.goto(srv.base + '/');
      await a.waitForSelector('#username');
      await a.fill('#username', 'hrofficer');
      await a.fill('#password', 'Demo-Pass-2026');
      await a.click('button[type=submit]');
      await a.waitForSelector('#page .hr-req-kpi');
      await a.waitForSelector('.nav-item[data-route="hr-requests"] .nav-badge:not([hidden])');
      await a.click('#page .hr-req-kpi');
      await a.waitForSelector('#page tbody tr');
      await shot(a, 'hr-requests');
      await a.locator('#page tbody tr', { hasText: 'مرضية' }).first().click();
      await a.waitForSelector('.req-timeline');
      assert.ok(await a.isVisible('text=سأرسل التقرير الأصلي غداً'));
      await shot(a, 'hr-request-drawer');
      await a.click('.req-actions .btn-primary');
      await a.waitForSelector('.modal');
      await a.click('.modal-foot .btn-primary');
      await a.waitForSelector('.drawer .badge-success');
      await a.click('.drawer [aria-label="إغلاق"]');
      await a.waitForSelector('.drawer', { state: 'detached' });

      log('hr: جدول الدوام والحضور');
      await a.click('.nav-item[data-route="hr-schedule"]');
      await a.waitForSelector('.att-grid .att-cell select');
      const nextWeek = a.locator('button[aria-label="الأسبوع التالي"]');
      await nextWeek.click(); await nextWeek.click();
      await a.waitForSelector('.att-weekbar >> text=غير منشور');
      await a.click('text=تعبئة الأسبوع');
      await a.waitForSelector('.modal');
      await a.click('.modal-foot .btn-primary');
      await a.waitForSelector('.att-cell.dirty');
      await shot(a, 'hr-schedule');
      await a.click('.page-actions .btn-primary');
      await a.waitForSelector('.att-cell.dirty', { state: 'detached' });
      await a.click('.page-actions >> text=نشر للموظفين');
      await a.click('.modal-foot .btn-primary');
      await a.waitForSelector('.att-weekbar >> text=منشور');
      await a.goto(srv.base + '/#/hr-attendance');
      await a.waitForSelector('#page tbody tr');
      assert.ok(await a.isVisible('#page tbody >> text=نور الشامي'));
      await shot(a, 'hr-attendance');
      await a.goto(srv.base + '/#/hr-shifts');
      await a.waitForSelector('.att-shift');
      await shot(a, 'hr-shifts');
      await ac.close();
      const after = await srv.db.prepare('SELECT status FROM hr_requests WHERE id = ?').get(reqId);
      assert.equal(after.status, 'approved');
    }

    // ───────── حسابات البوابة، صفحة الأقسام في الموارد البشرية، مسيّر الرواتب ─────────
    {
      log('owner: صفحة الأقسام ورموز الاستبيان ضمن الموارد البشرية');
      const oc = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
      const o = await oc.newPage();
      watch(o, 'payroll');
      await o.goto(srv.base + '/');
      await o.waitForSelector('#username');
      await o.fill('#username', 'owner');
      await o.fill('#password', 'Demo-Pass-2026');
      await o.click('button[type=submit]');
      await o.waitForSelector('.ws-tab');
      await o.goto(srv.base + '/#/employees');
      await o.waitForSelector('#page tbody tr');
      await o.waitForSelector('.ws-tab.active[data-ws="hr"]');
      assert.ok(await o.isVisible('.nav-item[data-route="employees"]'));
      assert.ok(await o.isVisible('#page th >> text=حساب البوابة'));
      await o.click('.ws-tab[data-ws="surveys"]');
      await o.waitForURL(/#\/overview/);
      assert.equal(await o.isVisible('.nav-item[data-route="employees"]'), false, 'لم تعد في مساحة الاستبيانات');

      log('owner: إنشاء حسابات البوابة دفعة واحدة');
      await o.goto(srv.base + '/#/hr-employees');
      await o.waitForSelector('#page tbody tr');
      await o.click('#page .alert-warning >> text=إنشاء حساباتهم الآن');
      await o.waitForSelector('.modal');
      await o.click('.modal-foot .btn-primary');
      await o.waitForSelector('.modal >> text=حسابات بوابة الموظف');
      assert.ok((await o.$$('.modal tbody tr')).length >= 2);
      await shot(o, 'portal-accounts-bulk');
      await o.click('.modal-foot >> text=إغلاق');
      await o.waitForSelector('.modal', { state: 'detached' });
      await o.waitForSelector('#page .alert-warning', { state: 'detached' });

      log('owner: مسيّر الرواتب');
      await o.click('.nav-item[data-route="hr-payroll"]');
      await o.waitForSelector('#page >> text=مسيّر جديد');
      await o.click('#page >> text=مسيّر جديد');
      await o.waitForSelector('.modal select');
      await o.click('.modal-foot .btn-primary');
      await o.waitForURL(/hr-payroll\?run=/);
      await o.waitForSelector('#page tbody tr');
      await shot(o, 'hr-payroll-run');
      await o.click('#page tbody tr');
      await o.waitForSelector('.modal .form-grid');
      const inputs = await o.$$('.modal .form-grid input');
      await inputs[2].fill('5000');
      await o.fill('.modal textarea', 'مكافأة أداء');
      await o.click('.modal-foot .btn-primary');
      await o.waitForSelector('#page >> text=تعديل يدوي');
      await o.click('.page-actions >> text=اعتماد');
      await o.waitForSelector('.modal');
      await o.click('.modal-foot .btn-primary');
      await o.waitForSelector('#page .badge-success >> text=معتمد');
      assert.ok(await o.isVisible('.page-actions >> text=تصدير Excel'));
      await shot(o, 'hr-payroll-approved');
      await o.click('.page-actions >> text=كل المسيّرات');
      await o.waitForSelector('#page tbody tr >> text=معتمد');
      await shot(o, 'hr-payroll-list');
      await oc.close();
    }

    // ───────── العهد والأصول الثابتة (أمين العهد) ─────────
    {
      log('custodian: لوحة العهد والأصول');
      const cc = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
      const c = await cc.newPage();
      watch(c, 'assets');
      await c.goto(srv.base + '/');
      await c.waitForSelector('#username');
      await c.fill('#username', 'custodian');
      await c.fill('#password', 'Demo-Pass-2026');
      await c.click('button[type=submit]');
      await c.waitForSelector('#page .kpis');
      assert.equal(await c.$('.ws-tab'), null, 'نطاق العهد فقط: لا تبديل لمساحات أخرى');
      assert.equal(await c.isVisible('.nav-item[data-route="hr-employees"]'), false);
      assert.ok(await c.isVisible('#page >> text=تنبيهات تحتاج متابعة'));
      await shot(c, 'assets-home');

      log('custodian: سجل الأصول وإضافة أصل');
      await c.click('.nav-item[data-route="assets"]');
      await c.waitForSelector('#page tbody tr');
      await c.click('.page-actions >> text=أصل جديد');
      await c.waitForSelector('.modal .form-grid');
      await c.fill('.modal .form-grid input >> nth=0', 'طابعة ملصقات باركود');
      await c.selectOption('.modal .form-grid select >> nth=0', 'printer');
      await c.fill('.modal input[type=date] >> nth=0', '2026-01-15');
      await c.fill('.modal .form-grid input >> nth=7', '120000');
      await c.click('.modal-foot .btn-primary');
      await c.waitForSelector('#page tbody tr >> text=طابعة ملصقات باركود');
      await shot(c, 'assets-register');
      await c.click('#page tbody tr >> text=طابعة ملصقات باركود');
      await c.waitForSelector('.drawer >> text=القيمة والإهلاك');
      await shot(c, 'assets-drawer');

      log('custodian: تسليم الأصل كعهدة');
      await c.click('.drawer >> text=تسليم كعهدة');
      await c.waitForSelector('.modal .form-grid');
      await c.selectOption('.modal .form-grid select >> nth=1', { index: 1 });
      await c.click('.modal-foot .btn-primary');
      await c.waitForSelector('.modal >> text=طباعة إيصال التسليم؟');
      await c.click('.modal-foot .btn-ghost');
      await c.waitForSelector('.drawer >> text=العهدة الحالية');
      await c.keyboard.press('Escape');
      await c.waitForSelector('.drawer', { state: 'detached' });

      log('custodian: العهد لدى الموظفين والإيصال');
      await c.click('.nav-item[data-route="custody"]');
      await c.waitForSelector('#page tbody tr >> text=طابعة ملصقات باركود');
      await shot(c, 'custody-list');
      await c.click('#page tbody tr >> text=طابعة ملصقات باركود');
      await c.waitForSelector('.drawer >> text=استلام العهدة');
      const [rp] = await Promise.all([cc.waitForEvent('page'), c.click('.drawer >> text=إيصال التسليم')]);
      watch(rp, 'receipt');
      await rp.waitForSelector('.pg .ct-sign');
      assert.ok(await rp.isVisible('#printBtn'));
      await shot(rp, 'custody-receipt');
      await rp.close();

      log('custodian: استلام العهدة');
      await c.click('.drawer >> text=استلام العهدة');
      await c.waitForSelector('.modal .form-grid');
      await c.click('.modal-foot .btn-primary');
      await c.waitForSelector('.drawer .badge >> text=مُسترجعة');
      await cc.close();
    }



    // ───────── إدارة المناديب: تنفيذ العمليات (المرحلة الثالثة) ─────────
    {
      log('owner: ربط مشرف المناديب بحساب إدارة');
      const oc2 = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
      const o2 = await oc2.newPage();
      watch(o2, 'agents-owner');
      await o2.goto(srv.base + '/');
      await o2.waitForSelector('#username');
      await o2.fill('#username', 'owner');
      await o2.fill('#password', 'Demo-Pass-2026');
      await o2.click('button[type=submit]');
      await o2.waitForSelector('#page .kpis');
      await o2.goto(srv.base + '/#/agents-operators');
      await o2.waitForSelector('#page tbody tr >> text=dispatcher');
      const row = o2.locator('#page tbody tr', { hasText: 'dispatcher' });
      await row.locator('select').selectOption({ index: 1 });
      await row.locator('button >> text=حفظ').click();
      await o2.waitForSelector('#page tbody tr:has-text("dispatcher") .badge >> text=مربوط');
      await shot(o2, 'agents-operators');
      await oc2.close();

      log('dispatcher: اعتماد عملية معلّقة');
      const dc = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
      const d = await dc.newPage();
      watch(d, 'agents-ops');
      await d.goto(srv.base + '/');
      await d.waitForSelector('#username');
      await d.fill('#username', 'dispatcher');
      await d.fill('#password', 'Demo-Pass-2026');
      await d.click('button[type=submit]');
      await d.waitForSelector('#page .kpis');
      await d.goto(srv.base + '/#/agents-tx?status=pending');
      await d.waitForSelector('#page .ag-note-op');
      await d.waitForSelector('#page tbody tr .ag-actions >> text=اعتماد');
      await shot(d, 'agents-tx-pending');
      await d.click('#page tbody tr .ag-actions >> text=اعتماد');
      await d.waitForSelector('.modal >> text=اعتماد العملية');
      await shot(d, 'agents-approve-dialog');
      await d.click('.modal-foot .btn-primary');
      await d.waitForSelector('.modal', { state: 'detached' });
      await d.waitForSelector('#page >> text=لا توجد عمليات');

      log('dispatcher: قبول طلب عهدة ومعالجة إيداع فاشل');
      await d.goto(srv.base + '/#/agents-issues?tab=transfers');
      await d.waitForSelector('#page tbody tr .ag-actions >> text=قبول');
      const nBefore = await d.locator('#page tbody tr').count();
      await d.click('#page tbody tr >> nth=0 >> .ag-actions >> text=قبول');
      await d.waitForSelector('.modal >> text=قبول طلب العهدة');
      await d.click('.modal-foot .btn-primary');
      await d.waitForSelector('.modal', { state: 'detached' });
      await d.waitForFunction((n) => document.querySelectorAll('#page tbody tr').length === n - 1, nBefore);
      await d.click('#page .status-tabs >> text=الإيداعات الفاشلة');
      await d.waitForSelector('#page tbody tr .ag-actions button');
      await shot(d, 'agents-failed-actions');
      await d.click('#page tbody tr .ag-actions >> text=إجراءات البنك');
      await d.waitForSelector('.modal >> text=إيداع فاشل');
      await d.click('.modal-foot .btn-primary');
      await d.waitForSelector('.modal', { state: 'detached' });
      await d.waitForSelector('#page tbody tr .ag-actions >> text=مُستردّ');
      await d.click('#page tbody tr .ag-actions >> text=مُستردّ');
      await d.waitForSelector('.modal input[type=number]');
      await shot(d, 'agents-refund-dialog');
      await d.click('.modal-foot .btn-primary');
      await d.waitForSelector('.modal', { state: 'detached' });
      await dc.close();
    }

    // ───────── الدخول السريع: رمز سري على جهاز موثوق ─────────
    {
      log('quick login: تفعيل الرمز السري بعد الدخول بكلمة المرور');
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ar' });
      const p = await ctx.newPage();
      watch(p, 'quick-login');
      await p.goto(srv.base + '/employee');
      await p.waitForSelector('#empNum');
      await p.fill('#empNum', 'EMP1001');
      await p.fill('#empPw', 'Demo-Pass-2026');
      await p.click('button[type=submit]');
      await p.waitForSelector('.quick-card .pin-pad');
      const tap = async (pin) => { for (const d of pin) await p.click(`.pin-key:text-is("${d}")`); await p.click('.pin-ok'); };
      await tap('1234');
      await p.waitForSelector('.quick-card .form-error:not([hidden]) >> text=متسلسل');
      await tap('2580');
      await p.waitForSelector('text=أعد إدخال الرمز للتأكيد');
      await tap('2580');
      await p.waitForSelector('.emp-tabs:not([hidden])');
      log('quick login: الدخول بالرمز بعد انتهاء الجلسة');
      const keep = (await ctx.cookies()).filter((c) => c.name !== 'hs_portal');
      await ctx.clearCookies(); await ctx.addCookies(keep);
      await p.goto(srv.base + '/employee');
      await p.waitForSelector('.quick-card .pin-pad');
      assert.match(await p.textContent('.quick-card h2'), /نور/);
      await shot(p, 'quick-login');
      await tap('9999');
      await p.waitForSelector('.quick-card .form-error:not([hidden]) >> text=المتبقي');
      await p.keyboard.type('2580'); await p.keyboard.press('Enter');
      await p.waitForSelector('.emp-tabs:not([hidden])');
      log('quick login: قائمة الأجهزة في حسابي');
      await p.goto(srv.base + '/employee#/profile');
      await p.waitForSelector('.emp-dev >> text=(هذا الجهاز)');
      await shot(p, 'quick-devices');
      log('quick login: «ليس حسابي» يلغي الدخول السريع');
      await ctx.clearCookies(); await ctx.addCookies(keep);
      await p.goto(srv.base + '/employee');
      await p.click('.quick-card >> text=ليس حسابي');
      await p.click('.modal-foot .btn-danger');
      await p.waitForSelector('#empNum');
      await p.reload();
      await p.waitForSelector('#empNum');
      assert.equal(await p.$('.quick-card'), null, 'لم يعد الجهاز موثوقاً');
      await ctx.close();
    }

    // ───────── بوابة المندوب (المرحلة الرابعة) ─────────
    {
      log('agent portal: ربط موظف بمندوب لديه طلب عهدة وارد');
      const req = await srv.db.prepare("SELECT r.id, r.to_user_id FROM ag_transfer_requests r JOIN ag_users u ON u.id = r.to_user_id WHERE r.status = 'pending' AND u.is_active = TRUE LIMIT 1").get();
      const emp = await srv.db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1001'").get();
      await srv.db.prepare('DELETE FROM agent_links WHERE employee_id = ?').run(emp.id);
      await srv.db.prepare('INSERT INTO agent_links (agent_id, employee_id) VALUES (?, ?)').run(req.to_user_id, emp.id);
      const balOf = async () => (await srv.db.prepare('SELECT balance FROM ag_balances WHERE account_id = ?').get('AGT_' + req.to_user_id)).balance;
      for (const [label, viewport] of [['mobile', { width: 390, height: 844 }], ['desktop', { width: 1366, height: 900 }]]) {
        const ctx = await browser.newContext({ viewport, locale: 'ar' });
        await ctx.addInitScript(() => localStorage.setItem('emp.quick.skip', String(Date.now())));
        const p = await ctx.newPage();
        watch(p, 'agent-portal-' + label);
        await p.goto(srv.base + '/employee');
        await p.waitForSelector('#empNum');
        await p.fill('#empNum', 'EMP1001');
        await p.fill('#empPw', 'Demo-Pass-2026');
        await p.click('button[type=submit]');
        await p.waitForSelector('.emp-tabs:not([hidden]) .emp-tab[href="#/agent"]');
        await p.click('.emp-tab[href="#/agent"]');
        await p.waitForSelector('.ag-hero');
        if (label === 'mobile') {
          log('agent portal: إدخال الرصيد الافتتاحي قبل أي عملية');
          await p.waitForSelector('.modal >> text=رصيد افتتاحي في صندوقك على مجموعة الواتس اب');
          await shot(p, 'agent-opening-dialog');
          await p.click('.modal-foot .btn-primary');
          await p.waitForSelector('.modal', { state: 'detached' });
          await p.waitForSelector('#ag-open-amount');
          assert.ok(await p.locator('.ag-action[data-action="collection"]').isDisabled(), 'العمليات معطّلة قبل الرصيد الافتتاحي');
          const openBefore = await balOf();
          await p.fill('#ag-open-amount', 'abc');
          await p.click('#ag-open-save');
          await p.waitForSelector('.ag-notice .form-error:not([hidden])');
          await p.fill('#ag-open-amount', '١٥٠٠');
          await shot(p, 'agent-opening-card');
          await p.click('#ag-open-save');
          await p.waitForSelector('.modal >> text=تأكيد الرصيد الافتتاحي');
          await p.click('.modal-foot .btn-primary');
          await p.waitForSelector('.ag-notice', { state: 'detached' });
          await p.waitForFunction(() => { const b = document.querySelector('.ag-action[data-action="collection"]'); return b && !b.disabled; });
          assert.equal(Math.round((await balOf() - openBefore) * 100) / 100, 1500, 'أُضيف الرصيد الافتتاحي للعهدة');
        }
        await p.waitForSelector('.ag-subtabs [data-sub="today"].active');
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'بوابة المندوب بلا تمرير أفقي');
        await shot(p, 'agent-portal-' + label);
        if (label !== 'mobile') { await ctx.close(); continue; }

        log('agent portal: تسجيل تحصيل لصالح شركة');
        const before = await balOf();
        await p.click('.ag-action[data-action="collection"]');
        await p.waitForSelector('.modal #agf-kind');
        await p.selectOption('#agf-kind', 'company');
        // البحث الذكي: جزء من الاسم بلا «ال» وبهمزة مختلفة يجد الشركة
        const comp = await srv.db.prepare('SELECT id, name FROM ag_companies ORDER BY name LIMIT 1').get();
        const part = comp.name.split(/\s+/).map((w) => w.replace(/^ال/, '')).sort((a, b) => b.length - a.length)[0].slice(0, 3).replace(/ا/g, 'أ');
        await p.fill('#agf-company_id', part);
        await p.waitForSelector('#agp-list-company_id .ag-pick-opt');
        await shot(p, 'agent-portal-search');
        // المفضلة: النجمة تحفظ في الخادم
        await p.locator('#agp-list-company_id .ag-pick-opt', { hasText: comp.name }).first().locator('.ag-pick-star').click();
        await p.waitForFunction(() => document.querySelector('.ag-pick-star.on'));
        const emp1 = await srv.db.prepare("SELECT employee_id FROM agent_links WHERE agent_id = ?").get(req.to_user_id);
        for (let i = 0; i < 20 && !(await srv.db.prepare("SELECT 1 AS x FROM agent_favorites WHERE employee_id = ? AND kind = 'company' AND ref_id = ?").get(emp1.employee_id, comp.id)); i++) await p.waitForTimeout(150);
        assert.ok(await srv.db.prepare("SELECT 1 AS x FROM agent_favorites WHERE employee_id = ? AND kind = 'company' AND ref_id = ?").get(emp1.employee_id, comp.id), 'حُفظت المفضلة');
        await p.locator('#agp-list-company_id .ag-pick-opt', { hasText: comp.name }).first().click();
        await p.waitForSelector('.field:not([hidden]) .ag-pick-sel:not([hidden])');
        assert.equal(await p.inputValue('#agf-company_id-v'), comp.id);
        await p.fill('#agf-customer_name', 'عميل تجريبي');
        await p.fill('#agf-amount', '1500');
        await shot(p, 'agent-portal-collection');
        await p.click('.modal-foot .btn-primary');
        log('agent portal: إيصال العملية للنسخ والمشاركة عبر واتساب');
        const closeReceipt = async () => {
          await p.waitForSelector('.modal .ag-receipt-dlg');
          const t = await p.inputValue('.modal .ag-receipt-dlg .ag-share-text');
          await p.click('.modal-foot .btn-ghost');
          await p.waitForSelector('.modal', { state: 'detached' });
          return t;
        };
        await p.waitForSelector('.modal .ag-receipt-dlg');
        const rt = await p.inputValue('.modal .ag-receipt-dlg .ag-share-text');
        assert.match(rt, /✅ تمت العملية بنجاح/);
        assert.match(rt, /نوع العملية: تحصيل لصالح شركة/);
        assert.match(rt, /المبلغ: 1,500 ر\.س/);
        assert.ok(rt.includes('الشركة: ' + comp.name), 'اسم الشركة في الإيصال');
        assert.match(rt, /العميل: عميل تجريبي/);
        assert.match(rt, /رقم السند: V\d+/);
        assert.match(rt, /التاريخ: \d{4}-\d{2}-\d{2}/);
        assert.match(rt, /رصيد عهدتك بعد العملية: /);
        const wa = await p.getAttribute('.modal [data-share-wa]', 'href');
        assert.ok(wa.startsWith('https://wa.me/?text=') && decodeURIComponent(wa.slice(20)) === rt, 'رابط واتساب يحمل نص الإيصال');
        await p.waitForTimeout(500); if (process.env.UI_SHOTS_DIR) await p.screenshot({ path: path.join(process.env.UI_SHOTS_DIR, 'agent-portal-receipt-share.png') });
        await p.click('.modal [data-share-copy]');
        await p.waitForSelector('.toast >> text=نُسخ النص');
        await closeReceipt();
        await p.waitForSelector('.ag-receipt >> text=سُجّلت العملية بنجاح');
        // إعادة فتح الإيصال من البطاقة، ومشاركة عملية من «عمليات اليوم»
        await p.click('.ag-receipt [data-receipt-share]');
        await closeReceipt();
        await p.locator('.ag-op', { hasText: 'عميل تجريبي' }).locator('[data-op-share]').first().click();
        await p.waitForSelector('.modal .ag-share-text');
        assert.match(await p.inputValue('.modal .ag-share-text'), /🧾 تحصيل[\s\S]*المبلغ: 1,500/);
        await p.click('.modal-foot .btn-ghost');
        await p.waitForSelector('.modal', { state: 'detached' });
        await shot(p, 'agent-portal-receipt');
        await p.click('.ag-subtab[data-sub="statement"]');
        await p.waitForSelector('.ag-line >> text=تحصيل من عميل: عميل تجريبي — لصالح الشركة');
        await shot(p, 'agent-portal-statement');
        await p.click('.ag-seg-btn[data-mode="out"]');
        assert.equal(await p.locator('.ag-line >> text=تحصيل من عميل: عميل تجريبي — لصالح الشركة').count(), 0, 'تصفية الصادر تخفي التحصيل');
        log('agent portal: إخفاء الرصيد');
        await p.click('.ag-hero .ag-eye[aria-label="إخفاء الرصيد"]');
        assert.match(await p.textContent('.ag-hero-amount'), /•/);
        await p.click('.ag-hero .ag-eye[aria-label="إظهار الرصيد"]');
        assert.match(await p.textContent('.ag-hero-amount'), /\d/);
        log('agent portal: الإشعارات في تبويبها');
        await p.click('.ag-subtab[data-sub="notifs"]');
        await p.waitForSelector('.ag-notif, .emp-empty');
        await p.click('.ag-subtab[data-sub="today"]');
        assert.equal(Math.round((await balOf()) * 100), Math.round((before + 1500) * 100), 'أُضيف التحصيل للعهدة');

        log('agent portal: تعديل التحصيل ثم إلغاؤه من «عمليات اليوم»');
        await p.locator('.ag-op [data-op-edit]').first().click();
        await p.waitForSelector('.modal >> text=تعديل تحصيل');
        await p.fill('#agf-amount', '1200');
        await shot(p, 'agent-portal-edit');
        await p.click('.modal-foot .btn-primary');
        assert.match(await closeReceipt(), /تعديل تحصيل[\s\S]*المبلغ الجديد: 1,200[\s\S]*المبلغ السابق: 1,500/);
        await p.waitForSelector('.ag-op.is-cancelled');
        assert.equal(Math.round((await balOf()) * 100), Math.round((before + 1200) * 100), 'عُدّل المبلغ');
        await p.locator('.ag-op [data-op-cancel]').first().click();
        await p.waitForSelector('.modal >> text=إلغاء العملية');
        await p.click('.modal-foot .btn-danger');
        assert.match(await closeReceipt(), /إلغاء تحصيل/);
        await p.waitForFunction(() => document.querySelectorAll('.ag-op.is-cancelled').length === 2);
        assert.equal(Math.round((await balOf()) * 100), Math.round(before * 100), 'أُلغي التحصيل');
        await shot(p, 'agent-portal-ops');

        log('agent portal: مشاركة ملخص اليوم');
        await p.click('[data-share]');
        await p.waitForSelector('.modal .ag-share-text');
        assert.match(await p.inputValue('.modal .ag-share-text'), /ملخص يوم .*\n[\s\S]*العهدة الحالية/);
        assert.match(await p.getAttribute('.modal a[href^="https://wa.me/"]', 'href'), /^https:\/\/wa\.me\/\?text=/);
        await shot(p, 'agent-portal-share');
        await p.click('.modal-foot .btn-ghost');
        await p.waitForSelector('.modal', { state: 'detached' });

        log('agent portal: إيداع يتجاوز السقف يطلب تأكيداً');
        await p.click('.ag-action[data-action="deposit"]');
        await p.waitForSelector('.modal #agf-bank_account_id');
        // آخر أرقام الحساب بالأرقام العربية تكفي للعثور عليه
        const bank = await srv.db.prepare("SELECT id, account_number FROM ag_bank_accounts WHERE company_id IS NOT NULL AND account_number IS NOT NULL AND length(account_number) >= 4 ORDER BY name LIMIT 1").get();
        const last4 = String(bank.account_number).slice(-4).replace(/\d/g, (d) => String.fromCharCode(1632 + Number(d)));
        await p.fill('#agf-bank_account_id', last4);
        await p.waitForSelector('#agp-list-bank_account_id .ag-pick-opt');
        await p.keyboard.press('Enter');
        await p.waitForSelector('.ag-pick-sel:not([hidden])');
        assert.equal(await p.inputValue('#agf-bank_account_id-v'), bank.id);
        await p.fill('#agf-amount', '999999');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('.modal .ag-warn:not([hidden])');
        await shot(p, 'agent-portal-ceiling');
        await p.click('.modal-foot .btn-ghost');
        await p.waitForSelector('.modal', { state: 'detached' });

        log('agent portal: قبول طلب عهدة وارد');
        await p.click('.emp-card >> text=طلبات عهدة بانتظار ردك >> xpath=ancestor::section >> .btn-primary');
        await p.waitForSelector('.modal >> text=قبول طلب العهدة');
        await p.click('.modal-foot .btn-primary');
        assert.match(await closeReceipt(), /قبول طلب عهدة[\s\S]*المبلغ المحوَّل/);
        await p.waitForSelector('.ag-hero');
        assert.equal((await srv.db.prepare('SELECT status FROM ag_transfer_requests WHERE id = ?').get(req.id)).status, 'approved');
        await ctx.close();
      }
    }

    // ───────── المرحلة التكميلية: تسجيل عملية لمندوب، تعديلها، الكشوف ─────────
    {
      log('admin: تسجيل عملية لمندوب ثم تعديلها');
      const own = await srv.db.prepare("SELECT id FROM admin_users WHERE username = 'owner'").get();
      const adm = await srv.db.prepare("SELECT id FROM ag_users WHERE role = 'admin' AND is_active = TRUE LIMIT 1").get();
      await srv.db.prepare('DELETE FROM agent_operators WHERE admin_id = ? OR ag_user_id = ?').run(own.id, adm.id);
      await srv.db.prepare('INSERT INTO agent_operators (admin_id, ag_user_id) VALUES (?, ?)').run(own.id, adm.id);
      for (const [label, viewport] of [['desktop', { width: 1366, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
        const ctx = await browser.newContext({ viewport, locale: 'ar', acceptDownloads: true });
        const p = await ctx.newPage();
        watch(p, 'agents-p5b-' + label);
        await p.goto(srv.base + '/');
        await p.waitForSelector('#username');
        await p.fill('#username', 'owner');
        await p.fill('#password', 'Demo-Pass-2026');
        await p.click('button[type=submit]');
        await p.waitForSelector('#page .kpis');
        await p.goto(srv.base + '/#/agents-statements');
        await p.waitForSelector('#page .kpis .kpi');
        await p.waitForSelector('#page tbody tr');
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'الكشوف بلا تمرير أفقي');
        await shot(p, 'agents-company-statement-' + label);
        await p.click('#page [data-tab=custody]');
        await p.waitForSelector('#page >> text=إجمالي عهدة الشركات لدى المناديب');
        await shot(p, 'agents-custody-' + label);
        if (label === 'mobile') { await ctx.close(); continue; }
        await p.click('#page [data-tab=bank]');
        await p.waitForSelector('#page .panel tbody tr');
        await shot(p, 'agents-bank-statement');

        await p.goto(srv.base + '/#/agents-tx');
        await p.waitForSelector('[data-admin-entry]');
        await p.click('[data-admin-entry]');
        await p.waitForSelector('.modal >> text=تسجيل عملية لمندوب');
        await p.locator('.modal select[aria-label="المندوب"]').selectOption({ index: 1 });
        await p.locator('.modal select[aria-label="نوع العملية"]').selectOption('expense');
        await p.fill('.modal input[aria-label="المبلغ"]', '75');
        await p.fill('.modal textarea[aria-label="التفاصيل"]', 'مصروف من فحص الواجهة');
        await shot(p, 'agents-admin-entry');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('.modal', { state: 'detached' });
        await p.waitForSelector('#page tbody tr >> text=مصروف من فحص الواجهة');
        await p.locator('#page tbody tr:has-text("مصروف من فحص الواجهة") [data-tx-edit]').first().click();
        await p.waitForSelector('.modal >> text=تعديل العملية');
        await p.fill('.modal input[aria-label="المبلغ الجديد"]', '65');
        await shot(p, 'agents-admin-edit');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('.modal', { state: 'detached' });
        await p.waitForSelector('#page tbody tr.is-muted >> text=مصروف من فحص الواجهة');
        const last = await srv.db.prepare("SELECT amount FROM ag_transactions WHERE details = 'مصروف من فحص الواجهة' AND (is_reversed IS NULL OR NOT is_reversed)").all();
        assert.deepEqual(last.map((x) => Math.round(Number(x.amount))), [65]);
        await ctx.close();
      }
    }

    // ───────── البيانات الأساسية والقيود والإقفال (المرحلة الخامسة) ─────────
    {
      log('owner: تفعيل التنفيذ لحسابه بنقرة من بطاقة التفعيل');
      const own = await srv.db.prepare("SELECT id FROM admin_users WHERE username = 'owner'").get();
      const adm = await srv.db.prepare("SELECT id FROM ag_users WHERE role = 'admin' AND is_active = TRUE LIMIT 1").get();
      await srv.db.prepare('DELETE FROM agent_operators WHERE admin_id = ? OR ag_user_id = ?').run(own.id, adm.id);
      {
        const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'ar' });
        const p = await ctx.newPage();
        watch(p, 'agents-activate');
        await p.goto(srv.base + '/');
        await p.waitForSelector('#username');
        await p.fill('#username', 'owner');
        await p.fill('#password', 'Demo-Pass-2026');
        await p.click('button[type=submit]');
        await p.waitForSelector('#page .kpis');
        await p.goto(srv.base + '/#/agents-home');
        await p.waitForSelector('#page .ag-activate #ag-activate-go');
        await shot(p, 'agents-activate-card');
        await p.selectOption('#ag-activate-sel', adm.id);
        await p.click('#ag-activate-go');
        await p.waitForSelector('#page .ag-note-op');
        await p.waitForSelector('#ag-notify');

        log('owner: إرسال إشعار لكل المناديب');
        await p.click('#ag-notify');
        await p.waitForSelector('.modal >> text=إرسال إشعار للمناديب');
        await p.fill('#nt-title', 'تنبيه من فحص الواجهة');
        await p.fill('#nt-body', 'نص الإشعار');
        await shot(p, 'agents-notify-dialog');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('.modal', { state: 'detached' });
        assert.ok(await srv.db.prepare("SELECT 1 AS ok FROM ag_demo_notifications WHERE title = 'تنبيه من فحص الواجهة'").get(), 'وصل الإشعار');

        log('owner: إضافة إيداع فاشل ثم حذفه');
        await p.goto(srv.base + '/#/agents-issues');
        await p.waitForSelector('#fd-add');
        await p.click('#fd-add');
        await p.waitForSelector('.modal >> text=إيداع فاشل جديد');
        await p.selectOption('#fd-agent', { index: 1 });
        await p.selectOption('#fd-bank', { index: 1 });
        await p.fill('#fd-amount', '432');
        await shot(p, 'agents-fd-form');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('.modal', { state: 'detached' });
        const fdRow = await srv.db.prepare('SELECT id FROM ag_failed_deposits WHERE amount = 432').get();
        assert.ok(fdRow, 'أُضيف الإيداع');
        await p.waitForSelector(`[data-fd-del="${fdRow.id}"]`);
        await p.click(`[data-fd-del="${fdRow.id}"]`);
        await p.waitForSelector('.modal >> text=حذف الإيداع الفاشل');
        await p.click('.modal-foot .btn-danger');
        await p.waitForSelector(`[data-fd-del="${fdRow.id}"]`, { state: 'detached' });
        assert.equal(await srv.db.prepare('SELECT 1 AS ok FROM ag_failed_deposits WHERE id = ?').get(fdRow.id), undefined);
        await ctx.close();
      }
      let ycFile = null;
      for (const [label, viewport] of [['desktop', { width: 1366, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
        const ctx = await browser.newContext({ viewport, locale: 'ar', acceptDownloads: true });
        const p = await ctx.newPage();
        watch(p, 'agents-md-' + label);
        await p.goto(srv.base + '/');
        await p.waitForSelector('#username');
        await p.fill('#username', 'owner');
        await p.fill('#password', 'Demo-Pass-2026');
        await p.click('button[type=submit]');
        await p.waitForSelector('#page .kpis');
        await p.goto(srv.base + '/#/agents-master');
        await p.waitForSelector('#page .ag-note-op');
        await p.waitForSelector('#page tbody tr');
        await shot(p, 'agents-master-' + label);
        if (label === 'mobile') { await ctx.close(); continue; }

        log('master: إنشاء حساب مندوب جديد');
        await p.click('#md-add');
        await p.waitForSelector('.modal >> text=حساب مندوب جديد');
        await p.fill('.modal .field:has-text("اسم المندوب") input', 'مندوب واجهة');
        await p.fill('.modal .field:has-text("الرصيد الافتتاحي") input', '150');
        await p.locator('.modal .ag-check').first().click();
        await shot(p, 'agents-master-agent-form');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('.modal', { state: 'detached' });
        await p.waitForSelector('#page tbody tr >> text=مندوب واجهة');

        log('master: البنوك بلا بيانات البطاقة');
        await p.click('#page [data-tab=banks]');
        await p.waitForSelector('#page tbody tr');
        await p.locator('#page tbody tr').first().locator('[aria-label^="تعديل"]').click();
        await p.waitForSelector('.modal >> text=تعديل الحساب البنكي');
        assert.equal(await p.locator('.modal input').evaluateAll((els) => els.filter((e) => /card|pin/i.test(e.name + e.id)).length), 0, 'لا حقول بطاقة');
        await shot(p, 'agents-master-bank-form');
        await p.click('.modal-foot .btn-secondary');
        await p.waitForSelector('.modal', { state: 'detached' });

        log('journal: ترحيل قيد متوازن');
        await p.goto(srv.base + '/#/agents-journal');
        await p.waitForSelector('#jr-post');
        const accs = await p.locator('.jr-line >> nth=0 >> .jr-acc option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
        await p.locator('.jr-line >> nth=0 >> .jr-acc').selectOption(accs.find((a) => a === 'GENERAL_FUND') || accs[0]);
        await p.locator('.jr-line >> nth=0 >> .jr-dr').fill('40');
        await p.locator('.jr-line >> nth=1 >> .jr-acc').selectOption(accs.find((a) => a.startsWith('AGT_')));
        await p.locator('.jr-line >> nth=1 >> .jr-cr').fill('30');
        await p.waitForSelector('.jr-balance.is-bad');
        await p.locator('.jr-line >> nth=1 >> .jr-cr').fill('40');
        await p.waitForSelector('.jr-balance.is-ok');
        await p.fill('#jr-desc', 'تسوية من فحص الواجهة');
        await shot(p, 'agents-journal-form');
        await p.click('#jr-post');
        await p.waitForSelector('.modal >> text=ترحيل القيد');
        await p.click('.modal-foot .btn-primary');
        await p.waitForSelector('#page tbody tr >> text=تسوية من فحص الواجهة');

        log('journal: الإقفال اليومي بتأكيد التاريخ');
        await p.click('#jr-close');
        await p.waitForSelector('#jr-confirm');
        await p.click('.modal-foot .btn-danger');
        await p.waitForSelector('.modal .ag-op-err >> text=/تأكيد|التاريخ/');
        const day = await p.locator('.modal input[type=date]').inputValue();
        await p.fill('#jr-confirm', day);
        await shot(p, 'agents-close-dialog');
        await p.click('.modal-foot .btn-danger');
        await p.waitForSelector('.modal', { state: 'detached' });
        await p.waitForSelector('#page >> text=آخر يوم مُقفل: ' + day);
        await shot(p, 'agents-journal-' + label);

        if (label === 'desktop') {
          log('year-close: تنزيل الأرشيف والتحقق منه ثم الإقفال');
          await p.goto(srv.base + '/#/agents-yearclose');
          await p.waitForSelector('#yc-download');
          assert.ok(await p.locator('#yc-execute').isDisabled(), 'الإقفال معطّل قبل الأرشيف');
          await shot(p, 'agents-yearclose');
          const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#yc-download')]);
          ycFile = path.join(os.tmpdir(), 'yc-' + Date.now() + '-' + dl.suggestedFilename());
          await dl.saveAs(ycFile);
          assert.match(dl.suggestedFilename(), /^agents-archive-\d{4}-\d+\.json\.gz$/);
          await p.locator('.yc-step >> nth=1 >> input[type=file]').setInputFiles(ycFile);
          await p.waitForSelector('.yc-ok');
          const yr = (await p.locator('#yc-confirm').getAttribute('placeholder')).trim();
          await p.fill('#yc-confirm', yr);
          assert.ok(!(await p.locator('#yc-execute').isDisabled()));
          await shot(p, 'agents-yearclose-ready');
          await p.click('#yc-execute');
          await p.click('.modal-foot .btn-danger');
          await p.waitForSelector('.yc-done');
          assert.equal((await srv.db.prepare('SELECT COUNT(*) AS n FROM ag_transactions WHERE date < ?').get(yr.replace(/\D/g, '') * 1 + 1 + '-01-01')).n * 1, 0);
          await shot(p, 'agents-yearclose-done');
        }
        log('archive viewer: فتح الملف محلياً');
        await p.goto(srv.base + '/#/agents-archive');
        await p.locator('.yc-open input[type=file]').setInputFiles(ycFile);
        await p.waitForSelector('.yc-head');
        await p.waitForSelector('#page tbody tr');
        const rows = await p.locator('#page tbody tr').count();
        assert.ok(rows > 0);
        await p.click('.yc-tabs [data-tab=ledger]');
        await p.waitForSelector('#page tbody tr');
        await shot(p, 'agents-archive-' + label);
        await ctx.close();
      }
    }

    assert.deepEqual(errors, [], 'لا أخطاء في وحدة التحكم');
    console.log('\n✔ فحص الواجهات نجح (سطح المكتب والجوال).');
  } catch (e) {
    if (SHOTS) for (const c of browser.contexts()) for (const pg of c.pages()) await pg.screenshot({ path: path.join(SHOTS, 'fail-' + Math.random().toString(36).slice(2, 6) + '.png') }).catch(() => {});
    console.error('\n✘ فشل عند: ' + step + '\n', e.message, errors.length ? '\nأخطاء المتصفح: ' + errors.join(' | ') : '');
    process.exitCode = 1;
  } finally {
    await browser.close();
    await srv.close();
  }
})();
