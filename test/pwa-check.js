'use strict';
/* فحص تجربة تثبيت التطبيق (PWA) في بوابة الموظف ولوحة التحكم:
   - المانيفست صالح ومرتبط بالصفحة.
   - Chromium (أندرويد/حاسوب): نافذة التثبيت الأصلية عند وصول beforeinstallprompt، وإلا تعليمات القائمة بعد مهلة.
   - مثبّت سابقاً من المتصفح: لا تذكير؛ وإن أُزيل يعود.
   - آيفون: يظهر الزر/الشريط ويفتح تعليمات «إضافة إلى الشاشة الرئيسية».
   - الوضع المثبّت (standalone): لا يظهر أي زر أو شريط.
   - «ليس الآن» يؤجّل الشريط 3 أيام ثم يعود.
   npm run test:pwa */
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const { startServer, PASSWORD } = require('./helpers');

const FAKE_PROMPT = () => {
  window.__prompted = 0;
  setTimeout(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = () => { window.__prompted++; return Promise.resolve(); };
    e.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
    window.dispatchEvent(e);
  }, 300);
};

(async () => {
  const srv = await startServer();
  const browser = await chromium.launch();
  const errors = [];
  const track = (p, tag) => { p.on('pageerror', (e) => errors.push(tag + ': ' + e.message)); p.on('console', (m) => { if (m.type() === 'error') errors.push(tag + ': ' + m.text()); }); };
  try {
    for (const m of ['/employee.webmanifest', '/admin.webmanifest']) {
      const r = await fetch(srv.base + m);
      assert.equal(r.status, 200, m);
      assert.match(r.headers.get('content-type'), /manifest\+json/);
      const j = await r.json();
      for (const k of ['id', 'name', 'short_name', 'start_url', 'scope', 'display', 'icons']) assert.ok(j[k], m + ' ' + k);
      assert.equal(j.dir, 'rtl'); assert.equal(j.lang, 'ar');
    }

    // 1) أندرويد/Chromium: الزر يظهر فقط بعد beforeinstallprompt ويستدعي prompt()
    {
      const ctx = await browser.newContext({ ...devices['Pixel 7'] });
      await ctx.addInitScript(FAKE_PROMPT);
      await ctx.addInitScript(() => localStorage.setItem('emp.quick.skip', String(Date.now())));
      const p = await ctx.newPage(); track(p, 'android');
      await p.goto(srv.base + '/employee');
      assert.equal(await p.getAttribute('link[rel=manifest]', 'href'), '/employee.webmanifest');
      await p.fill('#empNum', 'EMP1001'); await p.fill('#empPw', PASSWORD); await p.click('button[type=submit]');
      await p.waitForSelector('.emp-tabs:not([hidden])');
      const btn = p.locator('#topbarActions button[aria-label^="تثبيت"]');
      await btn.waitFor({ state: 'visible', timeout: 5000 });
      await btn.click();
      await p.waitForFunction(() => window.__prompted === 1);
      await p.waitForFunction(() => !document.querySelector('#topbarActions button[aria-label^="تثبيت"]:not([hidden])'));
      console.log('✓ أندرويد: زر التثبيت يظهر بعد beforeinstallprompt ويفتح نافذة التثبيت الأصلية، ثم يختفي');
      await ctx.close();
    }

    // 2) Chromium على الحاسوب بلا beforeinstallprompt: بعد مهلة قصيرة تظهر تعليمات التثبيت من قائمة المتصفح
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const p = await ctx.newPage(); track(p, 'desktop');
      await p.goto(srv.base + '/');
      await p.fill('#username', 'owner'); await p.fill('#password', PASSWORD); await p.click('button[type=submit]');
      await p.waitForSelector('.sidebar');
      assert.equal(await p.getAttribute('link[rel=manifest]', 'href'), '/admin.webmanifest');
      await p.locator('.install-banner.show').waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(await p.evaluate(() => window.PwaInstall.method()), 'desktop-menu');
      await p.click('.install-banner .btn-primary');
      const modal = p.locator('.modal[role=dialog]');
      await modal.waitFor();
      assert.match(await modal.innerText(), /تثبيت الصفحة كتطبيق/);
      console.log('✓ حاسوب بلا نافذة تثبيت: يظهر الشريط مع تعليمات التثبيت من قائمة المتصفح');
      await ctx.close();
    }

    // 2ب) سبق تثبيته من هذا المتصفح (ولم يصل beforeinstallprompt): لا تذكير
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addInitScript(() => localStorage.setItem('pwa_installed_admin', '1'));
      const p = await ctx.newPage(); track(p, 'desktop-installed');
      await p.goto(srv.base + '/');
      await p.fill('#username', 'owner'); await p.fill('#password', PASSWORD); await p.click('button[type=submit]');
      await p.waitForSelector('.sidebar');
      await p.waitForTimeout(8000);
      assert.equal(await p.locator('.install-banner').count(), 0);
      assert.equal(await p.locator('.install-btn:not([hidden])').count(), 0);
      console.log('✓ مثبّت سابقاً: لا يظهر شريط ولا زر');
      await ctx.close();
    }

    // 2ج) أُزيل التطبيق (وصل beforeinstallprompt رغم علامة التثبيت السابقة): يعود التذكير
    {
      const ctx = await browser.newContext({ ...devices['Pixel 7'] });
      await ctx.addInitScript(() => localStorage.setItem('pwa_installed_emp', '1'));
      await ctx.addInitScript(FAKE_PROMPT);
      const p = await ctx.newPage(); track(p, 'android-reinstall');
      await p.goto(srv.base + '/employee');
      await p.locator('.install-banner.show').waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(await p.evaluate(() => localStorage.getItem('pwa_installed_emp')), null);
      console.log('✓ بعد إزالة التطبيق: يعود شريط التثبيت');
      await ctx.close();
    }

    // 3) آيفون: شريط هادئ + تعليمات، والإغلاق يُحفظ
    {
      const ctx = await browser.newContext({ ...devices['iPhone 13'] });
      const p = await ctx.newPage(); track(p, 'ios');
      await p.goto(srv.base + '/employee');
      const banner = p.locator('.install-banner.show');
      await banner.waitFor({ state: 'visible', timeout: 8000 });
      const box = await banner.boundingBox();
      const vw = p.viewportSize().width;
      assert.ok(box.x >= 0 && box.x + box.width <= vw, 'الشريط داخل عرض الشاشة');
      await banner.locator('.btn-primary').click();
      const modal = p.locator('.modal[role=dialog]');
      await modal.waitFor();
      assert.match(await modal.innerText(), /إضافة إلى الشاشة الرئيسية/);
      await p.keyboard.press('Escape');
      // إغلاق «ليس الآن» يُحفظ
      await p.evaluate(() => { localStorage.removeItem('pwa_dismiss_emp'); });
      await p.reload();
      await banner.waitFor({ state: 'visible', timeout: 8000 });
      await p.click('.install-banner button[aria-label="إغلاق"]');
      await p.reload();
      await p.waitForTimeout(5000);
      assert.equal(await p.locator('.install-banner').count(), 0, 'لا يعود الشريط فور إغلاقه');
      // بعد 3 أيام يعود التذكير ما دام غير مثبّت
      await p.evaluate(() => localStorage.setItem('pwa_dismiss_emp', String(Date.now() - 4 * 86400000)));
      await p.reload();
      await banner.waitFor({ state: 'visible', timeout: 8000 });
      console.log('✓ آيفون: شريط + تعليمات «إضافة إلى الشاشة الرئيسية»، «ليس الآن» يؤجّله 3 أيام ثم يعود');
      await ctx.close();
    }

    // 4) مثبّت (standalone على آيفون): لا شيء
    {
      const ctx = await browser.newContext({ ...devices['iPhone 13'] });
      await ctx.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }); });
      const p = await ctx.newPage(); track(p, 'ios-standalone');
      await p.goto(srv.base + '/employee');
      await p.waitForTimeout(5000);
      assert.equal(await p.locator('.install-banner').count(), 0);
      assert.equal(await p.evaluate(() => window.PwaInstall.isInstalled()), true);
      console.log('✓ التطبيق المثبّت: لا يظهر زر ولا شريط');
      await ctx.close();
    }
    const real = errors.filter((e) => !/favicon/.test(e));
    assert.deepEqual(real, [], 'أخطاء في وحدة التحكم:\n' + real.join('\n'));
    console.log('\n✔ تجربة التثبيت سليمة.');
  } finally { await browser.close(); await srv.close(); }
})().catch((e) => { console.error('✘', e.message); process.exit(1); });
