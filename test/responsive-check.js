'use strict';
/* فحص التجاوب: كل صفحات لوحة التحكم والبوابة والنماذج العامة على 9 عروض شاشة.
   يفشل عند وجود تمرير أفقي أو أخطاء في وحدة التحكم.
   التشغيل: npm run test:responsive  (UI_SHOTS_DIR=… لحفظ صور الحالات الفاشلة) */
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer, PASSWORD } = require('./helpers');

const WIDTHS = [320, 375, 390, 414, 768, 1024, 1280, 1440, 1920];
const SHOTS = process.env.UI_SHOTS_DIR || null;
const ADMIN_ROUTES = ['overview', 'analytics', 'responses', 'nominations', 'food', 'challenges', 'insights', 'manage', 'links',
  'customers', 'customer-links', 'hr-home', 'hr-requests', 'hr-notify', 'hr-employees', 'employees', 'hr-contracts', 'hr-links',
  'hr-attendance', 'hr-schedule', 'hr-shifts', 'hr-payroll', 'hr-settings', 'assets-home', 'assets', 'custody', 'admins', 'logs', 'settings'];
const PORTAL_ROUTES = ['', 'attendance', 'requests', 'notifications', 'profile', 'documents', 'custody', 'requests/new'];

/** يعيد العناصر التي تتجاوز عرض الصفحة (للتشخيص). */
function overflowProbe() {
  const vw = document.documentElement.clientWidth;
  const doc = document.documentElement.scrollWidth;
  if (doc <= vw + 1) return null;
  const bad = [];
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (!r.width || getComputedStyle(e).position === 'fixed') continue;
    if (r.left < -1 || r.right > vw + 1) {
      // يكفي أعلى عنصر متجاوز (لا داعي لكل أبنائه)
      if (e.parentElement && bad.some((b) => b.el.contains(e))) continue;
      if (e.closest('.table-wrap, .chips-scroll, [data-scroll-x]')) continue;
      bad.push({ el: e, d: `${e.tagName.toLowerCase()}.${String(e.className).split(' ').join('.')} [${Math.round(r.left)}→${Math.round(r.right)}]` });
    }
  }
  return { doc, vw, els: bad.slice(0, 5).map((b) => b.d) };
}

(async () => {
  const srv = await startServer({ customers: true });
  const browser = await chromium.launch();
  const problems = [];
  const errors = [];
  const watch = (p, tag) => {
    p.on('console', (m) => {
      if (m.type() !== 'error') return;
      // صفحة «غير موجود» التي نزورها عمداً تُرجع 404 — متوقع وليس خطأ
      if (/status of 404/.test(m.text()) && /\/nope$/.test((m.location() || {}).url || '')) return;
      errors.push(`${tag}: ${m.text()}`);
    });
    p.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  };
  async function check(p, label, width) {
    await p.waitForTimeout(150);
    const o = await p.evaluate(overflowProbe);
    if (o) {
      problems.push(`${label} @${width}: scrollWidth ${o.doc} > ${o.vw} — ${o.els.join(' | ')}`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `overflow-${label.replace(/[^a-z0-9-]/gi, '_')}-${width}.png`) });
    }
  }
  try {
    for (const width of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ar' });
      const p = await ctx.newPage();
      watch(p, 'w' + width);
      // الصفحات العامة
      for (const [label, url, sel] of [['survey', '/survey', '.card'], ['open-account', '/open-account', 'form'], ['employee-login', '/employee', '#empNum'], ['admin-login', '/', '#username'], ['404', '/nope', 'body']]) {
        await p.goto(srv.base + url);
        await p.waitForSelector(sel);
        await check(p, label, width);
      }
      // لوحة التحكم (المالك)
      await p.goto(srv.base + '/');
      await p.fill('#username', 'owner');
      await p.fill('#password', PASSWORD);
      await p.click('button[type=submit]');
      await p.waitForSelector('#page');
      for (const r of ADMIN_ROUTES) {
        await p.goto(srv.base + '/#/' + r);
        await p.waitForFunction(() => document.querySelector('#page') && !document.querySelector('#page .loading, #page .spinner'), null, { timeout: 15000 }).catch(() => {});
        await check(p, 'admin-' + r, width);
      }
      await p.goto(srv.base + '/admin/report.html?scope=customers');
      await p.waitForTimeout(800);
      // بوابة الموظف
      await ctx.addInitScript(() => localStorage.setItem('emp.quick.skip', String(Date.now())));
      const e = await ctx.newPage();
      watch(e, 'portal' + width);
      await e.goto(srv.base + '/employee');
      await e.fill('#empNum', 'EMP1001');
      await e.fill('#empPw', PASSWORD);
      await e.click('button[type=submit]');
      await e.waitForSelector('.emp-hello');
      for (const r of PORTAL_ROUTES) {
        await e.goto(srv.base + '/employee#/' + r);
        await e.waitForFunction(() => document.querySelector('.emp-hello') && !document.querySelector('.loading-screen'), null, { timeout: 15000 }).catch(() => {});
        await check(e, 'portal-' + (r || 'home').replace('/', '-'), width);
      }
      await ctx.close();
      console.log(`• ${width}px`);
    }
  } finally {
    await browser.close();
    await srv.close();
  }
  const uniqueErrors = [...new Set(errors)];
  if (problems.length) console.log('\nتجاوز أفقي:\n' + problems.join('\n'));
  if (uniqueErrors.length) console.log('\nأخطاء وحدة التحكم:\n' + uniqueErrors.join('\n'));
  if (problems.length || uniqueErrors.length) { process.exitCode = 1; return; }
  console.log('\n✔ لا تمرير أفقي ولا أخطاء على ' + WIDTHS.length + ' عروض.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
