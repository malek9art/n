'use strict';
/* فحص تنزيل PDF الحقيقي: سجل العملاء (جدول وملفات كاملة)، ملف عميل، عقد عمل، إيصال عهدة — على سطح المكتب والجوال.
   يتحقق من أن الملف صالح، وعدد صفحاته صحيح، وأن كل صفحة صورة A4 كاملة الأبعاد (لا قصّ ولا تصغير).
   التشغيل: npm run test:pdf */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('playwright');
const { startServer, PASSWORD } = require('./helpers');

/** يقرأ عدد الصفحات وأبعاد الصور المضمّنة من ملف PDF (بدون مكتبات). */
function inspectPdf(buf) {
  const s = buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-'), 'ترويسة PDF');
  assert.ok(/%%EOF\s*$/.test(s), 'نهاية PDF');
  const pages = (s.match(/\/Type\s*\/Page[^s]/g) || []).length;
  const images = [];
  const re = /\/Subtype\s*\/Image[\s\S]*?>>/g;
  let m;
  while ((m = re.exec(s))) {
    const w = /\/Width\s+(\d+)/.exec(m[0]); const h = /\/Height\s+(\d+)/.exec(m[0]);
    if (w && h) images.push({ w: Number(w[1]), h: Number(h[1]) });
  }
  void zlib;
  return { pages, images, size: buf.length };
}

(async () => {
  const srv = await startServer({ customers: true });
  const browser = await chromium.launch();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-'));
  const errors = [];
  try {
    for (const vp of [{ width: 1366, height: 900, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: 'ar', acceptDownloads: true });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(vp.label + ': ' + e.message));
      await p.goto(srv.base + '/');
      await p.fill('#username', 'owner'); await p.fill('#password', PASSWORD); await p.click('button[type=submit]');
      await p.waitForSelector('#page');
      const cust = await srv.db.prepare('SELECT id FROM customer_applications ORDER BY id LIMIT 1').get();
      const contract = await srv.db.prepare('SELECT id FROM hr_contracts ORDER BY id LIMIT 1').get();
      const custody = await srv.db.prepare('SELECT id FROM asset_custody ORDER BY id LIMIT 1').get();
      const agent = await srv.db.prepare("SELECT id FROM ag_users WHERE role = 'agent' ORDER BY id LIMIT 1").get();
      const cases = [
        ['customers-table', '/admin/report.html?customers=all&download=1'],
        ['customers-full', '/admin/report.html?customers=all&full=1&download=1'],
        ['customer', '/admin/report.html?customer=' + cust.id + '&download=1'],
        ['contract', '/contract.html?id=' + contract.id + '&download=1'],
        ['custody', '/custody-receipt.html?id=' + custody.id + '&download=1'],
        ['agent-statement', '/agent-statement.html?id=' + agent.id + '&from=2000-01-01&download=1'],
      ];
      for (const [name, url] of cases) {
        const r = await p.context().newPage();
        r.on('pageerror', (e) => errors.push(`${vp.label}/${name}: ${e.message}`));
        const [dl] = await Promise.all([r.waitForEvent('download', { timeout: 120000 }), r.goto(srv.base + url)]);
        const file = path.join(dir, `${vp.label}-${name}.pdf`);
        await dl.saveAs(file);
        const domPages = await r.$$eval('.pg', (x) => x.length);
        const info = inspectPdf(fs.readFileSync(file));
        assert.equal(info.pages, domPages, `${vp.label}/${name}: عدد صفحات PDF = صفحات المعاينة`);
        assert.equal(info.images.length >= domPages, true, `${vp.label}/${name}: صورة لكل صفحة`);
        // كل صفحة تُرسم كاملة: نسبة A4 وعرض كافٍ للوضوح
        const pageImgs = info.images.filter((im) => Math.abs(im.h / im.w - 297 / 210) < 0.02);
        assert.ok(pageImgs.length >= domPages, `${vp.label}/${name}: صور الصفحات بنسبة A4 (${JSON.stringify(info.images.slice(0, 3))})`);
        for (const im of pageImgs) assert.ok(im.w >= 1000, `${vp.label}/${name}: دقة الصفحة ${im.w}px منخفضة`);
        console.log(`• ${vp.label}/${name}: ${info.pages} صفحة، ${(info.size / 1024).toFixed(0)} ك.ب، صورة ${pageImgs[0].w}×${pageImgs[0].h}`);
        await r.close();
      }
      await ctx.close();
    }
    assert.deepEqual(errors, [], 'لا أخطاء JavaScript');
    console.log('\n✔ تنزيل PDF سليم على سطح المكتب والجوال.');
  } catch (e) {
    console.error('\n✘ ' + e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
