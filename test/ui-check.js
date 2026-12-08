'use strict';
/* فحص واجهات حقيقي بالمتصفح (Playwright): سطح المكتب والجوال، الوضع الداكن، ومسار إرسال كامل.
   التشغيل: npm run test:ui  — يستخدم قاعدة بيانات تجريبية مؤقتة ولا يلمس البيانات الحقيقية. */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { startServer, buildAnswers } = require('./helpers');

const SHOTS = process.env.UI_SHOTS_DIR || null;

(async () => {
  const srv = await startServer();
  const browser = await chromium.launch();
  const errors = [];
  const watch = (p, tag) => {
    p.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' && !/401|409/.test(m.text())) errors.push(`${tag}: ${m.text()}`); });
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
      const ctx = await browser.newContext({ viewport, locale: 'ar' });
      const p = await ctx.newPage();
      watch(p, label);

      log(`${label}: صفحة البداية`);
      await p.goto(srv.base + '/');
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
      const stored = srv.db.prepare('SELECT COUNT(*) c FROM survey_responses r JOIN employees e ON e.id = r.employee_id WHERE e.employee_number = ?').get(num).c;
      assert.equal(stored, 1, 'الإجابة محفوظة في قاعدة البيانات');
      assert.equal(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hs_draft_')).length), 0, 'المسودة حُذفت بعد الإرسال');

      log(`${label}: لوحة التحكم`);
      await p.goto(srv.base + '/admin/');
      await p.waitForSelector('#username');
      await p.fill('#username', 'owner');
      await p.fill('#password', 'Demo-Pass-2026');
      await p.click('button[type=submit]');
      await p.waitForSelector('.kpis');
      await p.waitForTimeout(700);
      const kpi = await p.$$eval('.kpi-value', (e) => e.map((x) => x.textContent));
      const participants = srv.db.prepare('SELECT COUNT(*) c FROM survey_participations').get().c;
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

        for (const r of ['analytics', 'nominations', 'food', 'challenges', 'insights', 'manage', 'employees', 'admins', 'logs', 'settings']) {
          log('desktop: صفحة ' + r);
          await p.goto(srv.base + '/admin/#/' + r);
          await p.waitForFunction(() => !document.querySelector('#page > .empty .spinner'));
          await p.waitForTimeout(300);
          assert.equal(await p.$('#page .alert-danger'), null, 'لا أخطاء في صفحة ' + r);
        }

        log('desktop: الوضع الداكن');
        await p.goto(srv.base + '/admin/#/overview');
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
      } else {
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'لوحة التحكم بلا تمرير أفقي على الجوال');
      }
      await ctx.close();
    }
    assert.deepEqual(errors, [], 'لا أخطاء في وحدة التحكم');
    console.log('\n✔ فحص الواجهات نجح (سطح المكتب والجوال).');
  } catch (e) {
    console.error('\n✘ فشل عند: ' + step + '\n', e.message, errors.length ? '\nأخطاء المتصفح: ' + errors.join(' | ') : '');
    process.exitCode = 1;
  } finally {
    await browser.close();
    await srv.close();
  }
})();
