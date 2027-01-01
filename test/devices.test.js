'use strict';
/* الدخول السريع لبوابة الموظف: الأجهزة الموثوقة، الرمز السري، البصمة (خيارات WebAuthn)، الإلغاء. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, PASSWORD } = require('./helpers');
const { hashPassword } = require('../server/lib/security');
const { pinProblem, deviceName } = require('../server/lib/devices');

async function login(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  assert.equal(r.status, 200, r.text);
  c.setCsrf(r.body.csrf);
  return c;
}
/** عميل جديد يحمل كوكي الجهاز فقط (كأن الجلسة انتهت) */
function deviceOnly(base, c) {
  const n = client(base);
  if (c.jar.hs_dev) n.jar.hs_dev = c.jar.hs_dev;
  return n;
}

test('وحدات: قواعد الرمز السري واسم الجهاز', () => {
  assert.ok(pinProblem('12'));
  assert.ok(pinProblem('1234567'));
  assert.ok(pinProblem('1111'));
  assert.ok(pinProblem('1234'));
  assert.ok(pinProblem('9876'));
  assert.ok(pinProblem('12a4'));
  assert.equal(pinProblem('2580'), null);
  assert.equal(pinProblem('739164'), null);
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1'), 'iPhone · Safari');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14) AppleWebKit Chrome/120.0 Mobile Safari/537.36'), 'Android · Chrome');
});

test('الدخول السريع', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const e = await db.prepare("SELECT id, employee_number FROM employees WHERE id NOT IN (SELECT employee_id FROM employee_accounts) ORDER BY id LIMIT 1").get();
  await db.prepare('INSERT INTO employee_accounts (employee_id, password_hash, must_change) VALUES (?, ?, 0)').run(e.id, hashPassword(PASSWORD));

  const c = await login(srv.base, e.employee_number, PASSWORD);

  await t.test('جهاز غير موثوق قبل التفعيل', async () => {
    assert.deepEqual((await client(srv.base).get('/api/portal/device')).body, { trusted: false });
    assert.deepEqual((await c.get('/api/portal/device')).body, { trusted: false });
    assert.equal((await c.get('/api/portal/devices')).body.items.length, 0);
  });

  await t.test('التفعيل يتطلب كلمة المرور ورمزاً قوياً', async () => {
    assert.equal((await c.post('/api/portal/devices/enroll', { password: 'wrong', pin: '2580' })).status, 400);
    const weak = await c.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '1234' });
    assert.equal(weak.status, 400); assert.match(weak.body.error, /متسلسل/);
    assert.equal((await client(srv.base).post('/api/portal/devices/enroll', { password: PASSWORD, pin: '2580' })).status, 401, 'بلا جلسة');
    const r = await c.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '2580' });
    assert.equal(r.status, 201, r.text);
    assert.ok(c.jar.hs_dev, 'كوكي الجهاز');
    const row = await db.prepare('SELECT token_hash, pin_hash FROM employee_devices WHERE employee_id = ?').get(e.id);
    assert.ok(!c.jar.hs_dev.includes(row.token_hash), 'الرمز المميز مخزّن مجزّأً');
    assert.ok(!String(row.pin_hash).includes('2580'));
    const st = (await deviceOnly(srv.base, c).get('/api/portal/device')).body;
    assert.equal(st.trusted, true); assert.equal(st.has_pin, true); assert.equal(st.has_passkey, false);
    assert.ok(st.first_name.length > 0);
    assert.ok(!('employee_number' in st), 'لا يكشف الرقم الوظيفي قبل الدخول');
  });

  await t.test('الدخول بالرمز من جلسة منتهية', async () => {
    const n = deviceOnly(srv.base, c);
    assert.equal((await n.get('/api/portal/session')).body.authenticated, false);
    const r = await n.post('/api/portal/quick-login', { pin: '2580' });
    assert.equal(r.status, 200, r.text);
    n.setCsrf(r.body.csrf);
    const s = (await n.get('/api/portal/session')).body;
    assert.equal(s.authenticated, true); assert.equal(s.employee.id, e.id);
    assert.equal((await client(srv.base).post('/api/portal/quick-login', { pin: '2580' })).status, 401, 'بلا كوكي جهاز');
    const forged = client(srv.base); forged.jar.hs_dev = c.jar.hs_dev.replace(/\.(.)/, (m, x) => '.' + (x === 'A' ? 'B' : 'A'));
    assert.equal((await forged.post('/api/portal/quick-login', { pin: '2580' })).status, 401, 'كوكي مزوّر');
  });

  await t.test('تغيير الرمز على نفس الجهاز لا يضيف جهازاً', async () => {
    const r = await c.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '7391' });
    assert.equal(r.status, 200); assert.equal(r.body.updated, true);
    assert.equal((await c.get('/api/portal/devices')).body.items.length, 1);
    assert.equal((await deviceOnly(srv.base, c).post('/api/portal/quick-login', { pin: '2580' })).status, 401);
    assert.equal((await deviceOnly(srv.base, c).post('/api/portal/quick-login', { pin: '7391' })).status, 200);
  });

  await t.test('5 محاولات خاطئة تلغي الرمز على الجهاز', async () => {
    const n = deviceOnly(srv.base, c);
    for (let i = 1; i <= 4; i++) {
      const r = await n.post('/api/portal/quick-login', { pin: '0000' });
      assert.equal(r.status, 401); assert.match(r.body.error, /المتبقي/);
    }
    const r5 = await n.post('/api/portal/quick-login', { pin: '0000' });
    assert.equal(r5.status, 423); assert.equal(r5.body.reset, true);
    assert.equal((await n.post('/api/portal/quick-login', { pin: '7391' })).status, 401, 'حتى الرمز الصحيح');
    assert.equal((await n.get('/api/portal/device')).body.has_pin, false);
    assert.equal((await c.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '7391' })).status, 200, 'يعاد التفعيل بكلمة المرور');
  });

  await t.test('البصمة: الخيارات والرفض', async () => {
    const n = deviceOnly(srv.base, c);
    assert.equal((await n.post('/api/portal/passkey/login-options', {})).status, 400, 'لا بصمة مسجّلة');
    assert.equal((await client(srv.base).post('/api/portal/devices/passkey-options', {})).status, 401);
    const o = await c.post('/api/portal/devices/passkey-options', {});
    assert.equal(o.status, 200, o.text);
    assert.ok(o.body.challenge && o.body.rp && o.body.user);
    assert.equal(o.body.authenticatorSelection.userVerification, 'required');
    assert.ok(c.jar.hs_wa, 'التحدي في كوكي موقّع');
    const bad = await c.post('/api/portal/devices/passkey', { response: { id: 'x', rawId: 'x', type: 'public-key', response: {} } });
    assert.equal(bad.status, 400);
    assert.equal((await c.post('/api/portal/devices/passkey', { response: {} })).status, 400, 'التحدي يُستهلك مرة واحدة');
    assert.equal((await n.post('/api/portal/passkey/login', { response: { id: 'x' } })).status, 401);
  });

  await t.test('تغيير كلمة المرور يُبقي هذا الجهاز ويلغي غيره', async () => {
    const other = await login(srv.base, e.employee_number, PASSWORD);
    assert.equal((await other.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '4826' })).status, 201);
    assert.equal((await c.get('/api/portal/devices')).body.items.length, 2);
    const np = 'NewPass-2027';
    const r = await c.post('/api/portal/password', { current_password: PASSWORD, new_password: np });
    assert.equal(r.status, 200, r.text); c.setCsrf(r.body.csrf);
    assert.equal((await deviceOnly(srv.base, other).post('/api/portal/quick-login', { pin: '4826' })).status, 401, 'الجهاز الآخر أُلغي');
    assert.equal((await deviceOnly(srv.base, c).post('/api/portal/quick-login', { pin: '7391' })).status, 200, 'هذا الجهاز باقٍ');
    const list = (await c.get('/api/portal/devices')).body;
    assert.equal(list.items.length, 1); assert.equal(list.items[0].current, true);
    await db.prepare('UPDATE employee_accounts SET password_hash = ? WHERE employee_id = ?').run(hashPassword(PASSWORD), e.id);
  });

  await t.test('إيقاف الحساب من الموارد البشرية يلغي الدخول السريع', async () => {
    await db.prepare('UPDATE employee_accounts SET session_version = session_version + 1 WHERE employee_id = ?').run(e.id);
    assert.equal((await deviceOnly(srv.base, c).post('/api/portal/quick-login', { pin: '7391' })).status, 401);
    assert.equal((await deviceOnly(srv.base, c).get('/api/portal/device')).body.trusted, false);
  });

  await t.test('إزالة جهاز ونسيانه عند الخروج', async () => {
    const a = await login(srv.base, e.employee_number, PASSWORD);
    assert.equal((await a.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '5917' })).status, 201);
    const id = (await a.get('/api/portal/devices')).body.items.find((d) => d.current).id;
    assert.equal((await a.del('/api/portal/devices/nope')).status, 404);
    const b = await login(srv.base, e.employee_number, PASSWORD);
    assert.equal((await b.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '3164' })).status, 201);
    assert.equal((await b.del('/api/portal/devices/' + id)).status, 200, 'إزالة جهاز آخر');
    assert.equal((await deviceOnly(srv.base, a).post('/api/portal/quick-login', { pin: '5917' })).status, 401);
    const bid = (await b.get('/api/portal/devices')).body.items.find((d) => d.current).id;
    assert.equal((await b.post('/api/portal/logout', { forget: true })).status, 200);
    assert.ok(!b.jar.hs_dev, 'مُسح كوكي الجهاز');
    assert.equal((await b.get('/api/portal/devices')).status, 401);
    const left = await db.prepare('SELECT COUNT(*) AS n FROM employee_devices WHERE id IN (?, ?) AND revoked_at IS NULL').get(id, bid);
    assert.equal(Number(left.n), 0);
  });

  await t.test('لا يتجاوز الموظف 5 أجهزة', async () => {
    for (let i = 0; i < 7; i++) {
      const x = await login(srv.base, e.employee_number, PASSWORD);
      assert.equal((await x.post('/api/portal/devices/enroll', { password: PASSWORD, pin: '2580' })).status, 201);
    }
    const n = await db.prepare('SELECT COUNT(*) AS n FROM employee_devices WHERE employee_id = ? AND revoked_at IS NULL').get(e.id);
    assert.equal(Number(n.n), 5);
  });
});
