'use strict';
/* التخزين المؤقت للملفات الثابتة (بصمة المحتوى) وفحص الجلسة دون أخطاء 401. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, adminLogin } = require('./helpers');

test('HTML بلا تخزين وروابطه مُبصَّمة؛ الملفات المُبصَّمة تُخزَّن سنة، وغيرها يُعاد التحقق منه', async () => {
  const srv = await startServer({ seed: false });
  try {
    const page = await fetch(srv.base + '/');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const html = await page.text();
    const m = html.match(/src="\/admin\/admin\.js\?v=([0-9a-f]{12})"/);
    assert.ok(m, 'admin.js يحمل بصمة المحتوى');
    assert.match(html, /href="\/assets\/base\.css\?v=[0-9a-f]{12}"/);
    assert.match(html, /src="\/vendor\/chart\.umd\.min\.js\?v=[0-9a-f]{12}"/);

    const versioned = await fetch(srv.base + '/admin/admin.js?v=' + m[1]);
    assert.equal(versioned.status, 200);
    assert.equal(versioned.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(versioned.headers.get('etag'), `"${m[1]}"`);

    const plain = await fetch(srv.base + '/admin/admin.js');
    assert.equal(plain.headers.get('cache-control'), 'no-cache');
    const again = await fetch(srv.base + '/admin/admin.js', { headers: { 'if-none-match': plain.headers.get('etag') } });
    assert.equal(again.status, 304);

    // بصمة قديمة (من صفحة قديمة) لا تُخزَّن طويلاً
    const stale = await fetch(srv.base + '/admin/admin.js?v=000000000000');
    assert.equal(stale.headers.get('cache-control'), 'no-cache');

    // صفحات HTML الثابتة الأخرى (التقرير) تُبصَّم أيضاً
    const report = await (await fetch(srv.base + '/admin/report.html')).text();
    assert.match(report, /src="\/assets\/pdf-export\.js\?v=[0-9a-f]{12}"/);

    // لا خروج من مجلد public
    const trav = await fetch(srv.base + '/assets/..%2f..%2fpackage.json');
    assert.notEqual(trav.status, 200);

    const font = await fetch(srv.base + '/vendor/fonts/ibm-plex-sans-arabic-latin-700-normal.woff2');
    assert.equal(font.status, 200);
    assert.match(font.headers.get('cache-control'), /max-age=2592000/);

    const missing = await fetch(srv.base + '/nope-file.js');
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
  } finally { await srv.close(); }
});

test('فحص الجلسة يرد 200 دائماً (لا 401 في وحدة التحكم قبل الدخول)', async () => {
  const srv = await startServer();
  try {
    const anon = client(srv.base);
    const r1 = await anon.get('/api/admin/session');
    assert.equal(r1.status, 200);
    assert.equal(r1.body.authenticated, false);
    assert.equal(r1.body.csrf, undefined);
    const p1 = await anon.get('/api/portal/session');
    assert.equal(p1.status, 200);
    assert.equal(p1.body.authenticated, false);

    const c = await adminLogin(srv.base, 'owner');
    const r2 = await c.get('/api/admin/session');
    assert.equal(r2.body.authenticated, true);
    assert.equal(r2.body.user.username, 'owner');
    assert.ok(r2.body.csrf);
  } finally { await srv.close(); }
});
