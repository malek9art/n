'use strict';
/* العهد والأصول الثابتة: النطاق والصلاحيات، سجل الأصول والإهلاك، التسليم والاسترجاع والفقد، إقرار الموظف في البوابة، والتنبيهات. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');
const AS = require('../server/lib/assets');

async function portalLogin(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  if (r.status === 200) c.setCsrf(r.body.csrf);
  return c;
}

test('العهد والأصول: الإهلاك بالقسط الثابت', () => {
  const a = { purchase_cost: 120000, salvage_value: 0, purchase_date: '2025-01-15', useful_life_months: 12, status: 'available' };
  assert.equal(AS.depreciation(a, '2025-07-15').book_value, 60000);
  assert.equal(AS.depreciation(a, '2025-07-14').months_used, 5, 'الشهر الكامل فقط');
  assert.equal(AS.depreciation(a, '2030-01-01').book_value, 0);
  assert.equal(AS.depreciation({ ...a, salvage_value: 20000 }, '2030-01-01').book_value, 20000, 'لا ينزل عن قيمة الخردة');
  assert.equal(AS.depreciation({ ...a, purchase_cost: null }, '2026-01-01').book_value, null);
});

test('العهد والأصول', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const owner = await adminLogin(srv.base, 'owner');
  const cust = await adminLogin(srv.base, 'custodian');
  const hr = await adminLogin(srv.base, 'hrofficer');
  const analyst = await adminLogin(srv.base, 'analyst');
  const emp1 = await srv.db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1001'").get();
  let assetId; let custodyId; let cashId;

  await t.test('نطاق مستقل: أمين العهد لا يرى الموارد البشرية، وغيره لا يرى العهد', async () => {
    assert.deepEqual(cust.user.scopes, ['assets']);
    assert.ok(cust.user.permissions.includes('manage_assets'));
    assert.equal((await cust.get('/api/admin/hr/employees')).status, 403);
    assert.equal((await hr.get('/api/admin/assets')).status, 403);
    assert.equal((await analyst.get('/api/admin/assets')).status, 403, 'المحلل بلا نطاق العهد');
    const meta = (await cust.get('/api/admin/assets/meta')).body;
    assert.ok(meta.employees.length > 5 && meta.categories.safe && meta.can_manage);
    const ov = (await cust.get('/api/admin/assets/overview')).body;
    assert.ok(ov.total >= 7 && ov.custody.active >= 5);
    assert.ok(ov.alerts.some((a) => a.type === 'warranty'), 'ضمان ينتهي خلال 30 يوماً');
    assert.ok(ov.alerts.some((a) => a.type === 'unacknowledged'));
    assert.equal(ov.custody.cash[0].amount, 50000);
  });

  await t.test('تسجيل أصل برقم تلقائي وعمر افتراضي، وتعديله', async () => {
    assert.equal((await cust.post('/api/admin/assets', { name: '', category: 'computer' })).status, 400);
    assert.equal((await cust.post('/api/admin/assets', { name: 'x', category: 'spaceship' })).status, 400);
    assert.equal((await cust.post('/api/admin/assets', { name: 'x', category: 'safe', purchase_cost: 100, salvage_value: 200 })).status, 400, 'الخردة أكبر من التكلفة');
    const r = await cust.post('/api/admin/assets', { name: 'حاسوب جديد', category: 'computer', serial_number: 'SN-1', purchase_date: '2026-01-01', purchase_cost: '360,000' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.code, 'AS-0008');
    assetId = r.body.id;
    const d = (await cust.get('/api/admin/assets/' + assetId)).body;
    assert.equal(d.asset.useful_life_months, 36);
    assert.equal(d.asset.purchase_cost, 360000);
    assert.equal(d.asset.status, 'available');
    assert.equal(d.events[0].kind, 'created');
    assert.equal((await cust.post('/api/admin/assets', { name: 'y', category: 'other', code: 'AS-0008' })).status, 400, 'رقم مكرر');
    assert.equal((await cust.patch('/api/admin/assets/' + assetId, { location_note: 'شباك 2' })).status, 200);
    assert.equal((await hr.patch('/api/admin/assets/' + assetId, { location_note: 'x' })).status, 403);
  });

  await t.test('تسليم الأصل كعهدة يشعر الموظف ويمنع تسليمه مرتين', async () => {
    const r = await cust.post('/api/admin/custody', { kind: 'asset', asset_id: assetId, employee_id: emp1.id, expected_return_date: '2099-01-01' });
    assert.equal(r.status, 201, r.text);
    custodyId = r.body.id;
    assert.equal(r.body.notified, 1);
    assert.equal((await cust.get('/api/admin/assets/' + assetId)).body.asset.status, 'assigned');
    assert.equal((await cust.post('/api/admin/custody', { kind: 'asset', asset_id: assetId, employee_id: emp1.id })).status, 400, 'مسلّم مسبقاً');
    assert.equal((await cust.post(`/api/admin/assets/${assetId}/status`, { action: 'maintenance' })).status, 400, 'استرجعه أولاً');
    assert.equal((await cust.del('/api/admin/assets/' + assetId)).status, 400, 'له سجل عهد');
    // عهدة نقدية وغرض آخر
    assert.equal((await cust.post('/api/admin/custody', { kind: 'cash', employee_id: emp1.id })).status, 400, 'المبلغ مطلوب');
    const cash = await cust.post('/api/admin/custody', { kind: 'cash', employee_id: emp1.id, amount: 30000, currency: 'YER', description: 'نثريات' });
    assert.equal(cash.status, 201);
    cashId = cash.body.id;
    assert.equal((await cust.post('/api/admin/custody', { kind: 'item', employee_id: emp1.id })).status, 400, 'الوصف مطلوب');
    const list = (await cust.get('/api/admin/custody?employee=' + emp1.id)).body.items;
    assert.ok(list.find((c) => c.id === custodyId).reference.startsWith('CU-'));
  });

  await t.test('البوابة: الموظف يرى عهدته ويُقرّ باستلامها فقط', async () => {
    const p = await portalLogin(srv.base, 'EMP1001', PASSWORD);
    const items = (await p.get('/api/portal/custody')).body.items;
    const mine = items.find((c) => c.id === custodyId);
    assert.ok(mine && mine.status === 'active' && !mine.acknowledged_at);
    assert.ok(!('purchase_cost' in mine), 'لا تكلفة الأصل في البوابة');
    const notes = (await p.get('/api/portal/notifications')).body.items;
    assert.ok(notes.some((n) => n.kind === 'custody' && n.link === '#/custody'));
    assert.equal((await p.post(`/api/portal/custody/${custodyId}/acknowledge`)).status, 200);
    const other = await srv.db.prepare("SELECT c.id FROM asset_custody c JOIN employees e ON e.id = c.employee_id WHERE e.employee_number = 'EMP1002'").get();
    assert.equal((await p.post(`/api/portal/custody/${other.id}/acknowledge`)).status, 404, 'عهدة موظف آخر');
    const d = (await cust.get('/api/admin/assets/' + assetId)).body;
    assert.ok(d.custody[0].acknowledged_at);
    assert.ok(d.events.some((e) => e.kind === 'acknowledged'));
  });

  await t.test('الاسترجاع: الأصل التالف يذهب للصيانة، والنقدية تتطلب تسوية', async () => {
    const r = await cust.post(`/api/admin/custody/${custodyId}/return`, { condition_in: 'damaged', note: 'الشاشة مكسورة' });
    assert.equal(r.status, 200, r.text);
    const a = (await cust.get('/api/admin/assets/' + assetId)).body.asset;
    assert.equal(a.status, 'maintenance');
    assert.equal(a.condition, 'damaged');
    assert.equal((await cust.post(`/api/admin/custody/${custodyId}/return`, {})).status, 400, 'مغلقة');
    assert.equal((await cust.post(`/api/admin/custody/${cashId}/return`, { returned_amount: 40000 })).status, 400, 'أكبر من العهدة');
    assert.equal((await cust.post(`/api/admin/custody/${cashId}/return`, { returned_amount: 10000 })).status, 400, 'بيان المصروف مطلوب');
    assert.equal((await cust.post(`/api/admin/custody/${cashId}/return`, { returned_amount: 10000, note: 'فواتير 20,000' })).status, 200);
    // الصيانة ← متاح ← استبعاد بسبب
    assert.equal((await cust.post(`/api/admin/assets/${assetId}/status`, { action: 'repaired', condition: 'good' })).status, 200);
    assert.equal((await cust.post(`/api/admin/assets/${assetId}/status`, { action: 'disposed' })).status, 400, 'السبب مطلوب');
    assert.equal((await cust.post(`/api/admin/assets/${assetId}/status`, { action: 'disposed', note: 'بيع كخردة' })).status, 200);
    const d = (await cust.get('/api/admin/assets/' + assetId)).body.asset;
    assert.equal(d.status, 'disposed');
    assert.equal(d.disposal_reason, 'بيع كخردة');
  });

  await t.test('الفقد، وتنبيه عهدة لدى موظف موقوف، ومنع حذف موظف له عهد', async () => {
    const free = (await cust.get('/api/admin/assets')).body.items.find((a) => a.status === 'available');
    const emp = await srv.db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1010'").get();
    const c = await cust.post('/api/admin/custody', { kind: 'asset', asset_id: free.id, employee_id: emp.id, notify: false });
    assert.equal(c.status, 201);
    await srv.db.prepare('UPDATE employees SET is_active = 0 WHERE id = ?').run(emp.id);
    const ov = (await cust.get('/api/admin/assets/overview')).body;
    assert.ok(ov.alerts.some((a) => a.type === 'inactive_holder' && a.custody_id === c.body.id));
    assert.equal((await cust.post('/api/admin/custody', { kind: 'item', description: 'x', employee_id: emp.id })).status, 400, 'موظف موقوف');
    assert.equal((await owner.del('/api/admin/employees/' + emp.id)).status, 400, 'له سجل عهد');
    assert.equal((await cust.post(`/api/admin/custody/${c.body.id}/lost`, {})).status, 400);
    assert.equal((await cust.post(`/api/admin/custody/${c.body.id}/lost`, { note: 'فُقد أثناء النقل' })).status, 200);
    assert.equal((await cust.get('/api/admin/assets/' + free.id)).body.asset.status, 'lost');
    const x = await cust.get('/api/admin/assets/export.xlsx', { raw: true });
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    const logs = await srv.db.prepare("SELECT COUNT(*) c FROM admin_activity_logs WHERE action IN ('custody_issued','custody_returned','custody_lost','asset_created')").get();
    assert.ok(Number(logs.c) >= 6);
  });
});
