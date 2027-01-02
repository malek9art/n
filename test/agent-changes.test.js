'use strict';
/* إدارة المناديب — المرحلة التكميلية: إلغاء العمليات وتعديلها، تسجيل الإدارة نيابة عن المندوب، الكشوف (الوضع التجريبي). */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');
const AG = require('../server/lib/agents');

const key = () => crypto.randomUUID();
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

async function portalLogin(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  assert.equal(r.status, 200, r.text);
  c.setCsrf(r.body.csrf);
  return c;
}

test('تعديل العمليات وإلغاؤها والكشوف', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const owner = await adminLogin(srv.base, 'owner');
  const disp = await adminLogin(srv.base, 'dispatcher');
  const analyst = await adminLogin(srv.base, 'analyst');
  const bal = async (id) => r2(((await db.prepare('SELECT balance FROM ag_balances WHERE account_id = ?').get(id)) || {}).balance);
  const notes = async (uid) => db.prepare('SELECT title, metadata FROM ag_demo_notifications WHERE target LIKE ? ORDER BY created_at DESC').all('%"' + uid + '"%');
  const net = async () => r2((await db.prepare('SELECT SUM(debit) - SUM(credit) AS n FROM ag_ledger').get()).n);
  const e1 = await db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1001'").get();
  const agents = await db.prepare("SELECT id, display_name FROM ag_users WHERE role = 'agent' AND is_active = TRUE ORDER BY display_name").all();
  const A = agents[0]; const B = agents[1];
  assert.equal((await disp.put(`/api/admin/agents/users/${A.id}/link`, { employee_id: e1.id })).status, 200);
  const p1 = await portalLogin(srv.base, 'EMP1001', PASSWORD);
  const snap = async () => (await p1.get('/api/portal/agent')).body;
  assert.equal((await p1.post('/api/portal/agent/opening', { key: 'opening-2027', amount: 0 })).status, 200);
  const ops = (await owner.get('/api/admin/agents/operators')).body;
  const admAcc = ops.candidates.find((c) => c.role === 'admin');
  const dispId = ops.admins.find((a) => a.username === 'dispatcher').id;

  await t.test('لقطة البوابة: عمليات اليوم والترتيب حسب الاستخدام', async () => {
    const s = await snap();
    assert.equal(s.changes, true);
    assert.ok(Array.isArray(s.ops));
    for (const f of ['banks', 'companies', 'users']) {
      for (let i = 1; i < s[f].length; i++) assert.ok(s[f][i - 1].uses >= s[f][i].uses, 'مرتبة حسب الاستخدام: ' + f);
    }
  });

  let colKey; let debtor; let debtBefore;
  await t.test('المندوب: إلغاء تحصيل مدين يعيد الدين ويعكس القيود', async () => {
    const s = await snap();
    debtor = s.debtors[0];
    assert.ok(debtor, 'يوجد مدين مسند');
    debtBefore = r2((await db.prepare('SELECT debt_amount FROM ag_debtors WHERE id = ?').get(debtor.id)).debt_amount);
    const before = await bal('AGT_' + A.id); const n0 = await net();
    colKey = key();
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 50, key: colKey, debtor_id: debtor.id })).status, 201);
    const op = (await snap()).ops.find((o) => o.id === colKey);
    assert.ok(op && op.can_change && op.status === 'ok');
    assert.equal((await p1.post(`/api/portal/agent/tx/${colKey}/cancel`, {})).status, 400, 'يلزم التأكيد');
    const r = await p1.post(`/api/portal/agent/tx/${colKey}/cancel`, { confirm: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(await bal('AGT_' + A.id), before);
    assert.equal(await net(), n0);
    assert.equal(r2((await db.prepare('SELECT debt_amount FROM ag_debtors WHERE id = ?').get(debtor.id)).debt_amount), debtBefore, 'عاد الدين');
    const rev = await db.prepare("SELECT COUNT(*) AS n FROM ag_ledger WHERE voucher_number = ?").get('REV_' + colKey);
    assert.ok(Number(rev.n) >= 2);
    const after = (await snap()).ops.find((o) => o.id === colKey);
    assert.equal(after.status, 'cancelled'); assert.equal(after.can_change, false);
    const again = await p1.post(`/api/portal/agent/tx/${colKey}/cancel`, { confirm: true });
    assert.equal(again.status, 400); assert.match(again.body.error, /ملغاة أو معكوسة/);
  });

  await t.test('المندوب: تعديل مبلغ مصروف = إلغاء + عملية جديدة، ومنع التكرار', async () => {
    const k = key();
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'expense', amount: 40, key: k, expense_type: 'GENERAL', details: 'وقود' })).status, 201);
    const before = await bal('AGT_' + A.id);
    const k2 = key();
    const r = await p1.post(`/api/portal/agent/tx/${k}/edit`, { amount: 25, key: k2 });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.result.replaced, k); assert.equal(r.body.result.old_amount, 40);
    assert.equal(await bal('AGT_' + A.id), r2(before + 15));
    const nt = await db.prepare('SELECT amount, expense_type, details, is_reversed FROM ag_transactions WHERE id = ?').get(k2);
    assert.equal(r2(nt.amount), 25); assert.equal(nt.expense_type, 'GENERAL'); assert.equal(nt.details, 'وقود');
    assert.ok(AG.truthy((await db.prepare('SELECT is_reversed FROM ag_transactions WHERE id = ?').get(k)).is_reversed));
    const dup = await p1.post(`/api/portal/agent/tx/${k}/edit`, { amount: 25, key: k2 });
    assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
    assert.equal(await bal('AGT_' + A.id), r2(before + 15), 'التكرار لا يُرحَّل');
    assert.equal((await p1.post(`/api/portal/agent/tx/${k2}/edit`, { amount: -1, key: key() })).status, 400);
  });

  await t.test('المندوب: عمليات غيره أو الأيام السابقة مرفوضة، وتسليمه يُشعر المستلم عند الإلغاء', async () => {
    const other = await db.prepare("SELECT id FROM ag_transactions WHERE agent_id <> ? AND type = 'expense' LIMIT 1").get(A.id);
    if (other) assert.equal((await p1.post(`/api/portal/agent/tx/${other.id}/cancel`, { confirm: true })).status, 403);
    const old = await db.prepare("SELECT id FROM ag_transactions WHERE agent_id = ? AND executed_by = ? AND date < ? AND type = 'expense' LIMIT 1").get(A.id, A.id, AG.today());
    if (old) {
      const r = await p1.post(`/api/portal/agent/tx/${old.id}/cancel`, { confirm: true });
      assert.equal(r.status, 400); assert.match(r.body.error, /عمليات اليوم فقط/);
    }
    const s = await snap();
    const to = s.users.find((u) => u.id === B.id) || s.users[0];
    const k = key();
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'delivery', amount: 30, key: k, to_user_id: to.id })).status, 201);
    const n0 = (await notes(to.id)).length;
    assert.equal((await p1.post(`/api/portal/agent/tx/${k}/cancel`, { confirm: true })).status, 200);
    const ns = await notes(to.id);
    assert.equal(ns.length, n0 + 1);
    assert.ok(ns.some((x) => x.title === '↩️ أُلغي تسليم عهدة'));
  });

  await t.test('الإدارة: بلا ربط مشغّل لا تسجيل ولا تعديل، والمحلل ممنوع', async () => {
    const r = await disp.post('/api/admin/agents/transactions', { agent_id: A.id, type: 'expense', amount: 10, key: key(), expense_type: 'GENERAL' });
    assert.equal(r.status, 403); assert.match(r.body.error, /غير مربوط/);
    assert.equal((await analyst.post('/api/admin/agents/transactions', { agent_id: A.id })).status, 403);
  });

  let adminKey;
  await t.test('الإدارة: تسجيل عملية نيابة عن مندوب بتاريخ سابق مع إشعار', async () => {
    assert.equal((await owner.put(`/api/admin/agents/operators/${dispId}`, { ag_user_id: admAcc.id })).status, 200);
    const before = await bal('AGT_' + A.id);
    adminKey = key();
    const d = AG.addDays(AG.today(), -1);
    const r = await disp.post('/api/admin/agents/transactions', { agent_id: A.id, type: 'expense', amount: 70, key: adminKey, expense_type: 'GENERAL', details: 'بالنيابة', date: d });
    assert.equal(r.status, 201, r.text);
    const row = await db.prepare('SELECT date, agent_id, executed_by FROM ag_transactions WHERE id = ?').get(adminKey);
    assert.equal(String(row.date).slice(0, 10), d); assert.equal(row.agent_id, A.id); assert.equal(row.executed_by, admAcc.id);
    assert.equal(await bal('AGT_' + A.id), r2(before - 70));
    assert.ok((await notes(A.id)).some((x) => x.title === '📝 عملية مسجّلة باسمك'));
    const log = await db.prepare("SELECT details FROM admin_activity_logs WHERE action = 'agent_tx_admin_entry' ORDER BY id DESC").get();
    assert.ok(log && /بالنيابة|GENERAL|expense/.test(log.details));
    // المندوب لا يستطيع إلغاء عملية سجّلتها الإدارة
    const c = await p1.post(`/api/portal/agent/tx/${adminKey}/cancel`, { confirm: true });
    assert.equal(c.status, 403);
    // تاريخ مستقبلي / مندوب غير موجود
    assert.equal((await disp.post('/api/admin/agents/transactions', { agent_id: A.id, type: 'expense', amount: 5, key: key(), expense_type: 'GENERAL', date: AG.addDays(AG.today(), 1) })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/transactions', { agent_id: admAcc.id, type: 'expense', amount: 5, key: key(), expense_type: 'GENERAL' })).status, 400);
  });

  await t.test('الإدارة: تعديل المبلغ والتاريخ مع إشعار المندوب', async () => {
    const before = await bal('AGT_' + A.id);
    const k2 = key();
    const r = await disp.post(`/api/admin/agents/transactions/${adminKey}/edit`, { amount: 60, date: AG.today(), key: k2 });
    assert.equal(r.status, 200, r.text);
    assert.equal(await bal('AGT_' + A.id), r2(before + 10));
    const row = await db.prepare('SELECT date, amount, details FROM ag_transactions WHERE id = ?').get(k2);
    assert.equal(String(row.date).slice(0, 10), AG.today()); assert.equal(r2(row.amount), 60); assert.equal(row.details, 'بالنيابة');
    assert.ok((await notes(A.id)).some((x) => x.title === '✏️ عُدّلت عملية باسمك'));
    assert.equal((await disp.post(`/api/admin/agents/transactions/${adminKey}/edit`, { amount: 60, key: key() })).status, 400, 'ملغاة مسبقاً');
  });

  await t.test('اليوم المُقفل يمنع الإلغاء والتعديل', async () => {
    const d = AG.addDays(AG.today(), -2);
    const k = key();
    assert.equal((await disp.post('/api/admin/agents/transactions', { agent_id: A.id, type: 'expense', amount: 9, key: k, expense_type: 'GENERAL', date: d })).status, 201);
    await db.prepare('INSERT INTO ag_daily_closings (id, date, closing_data, created_at) VALUES (?, ?, ?, ?)').run(key(), d, '{}', new Date().toISOString());
    const r = await disp.post(`/api/admin/agents/transactions/${k}/edit`, { amount: 8, key: key() });
    assert.equal(r.status, 400); assert.match(r.body.error, /يوم مُقفل/);
    assert.equal((await disp.post('/api/admin/agents/transactions', { agent_id: A.id, type: 'expense', amount: 9, key: key(), expense_type: 'GENERAL', date: d })).status, 400);
    assert.equal((await disp.post(`/api/admin/agents/transactions/${adminKey.replace(/.$/, '0')}/edit`, { amount: 8, key: key() })).status, 404);
  });

  await t.test('الكشوف وتوزيع العهدة', async () => {
    const md = (await disp.get('/api/admin/agents/meta')).body;
    const c = md.companies[0]; const b = md.banks.find((x) => x.company_id) || md.banks[0];
    const from = AG.addDays(AG.today(), -60); const to = AG.today();
    const cs = await disp.get(`/api/admin/agents/statements/company/${c.id}?from=${from}&to=${to}`);
    assert.equal(cs.status, 200, cs.text);
    assert.equal(cs.body.closing, r2(cs.body.opening + cs.body.debit - cs.body.credit));
    if (cs.body.items.length) assert.equal(cs.body.items[cs.body.items.length - 1].balance, cs.body.closing);
    const bs = await disp.get(`/api/admin/agents/statements/bank/${b.id}?from=${from}&to=${to}`);
    assert.equal(bs.status, 200, bs.text);
    assert.equal(bs.body.closing, r2(bs.body.opening + bs.body.debit - bs.body.credit));
    assert.ok(JSON.stringify(bs.body).indexOf('card_') === -1);
    assert.equal((await disp.get('/api/admin/agents/statements/bank/nope')).status, 404);
    assert.equal((await disp.get('/api/admin/agents/statements/other/x')).status, 404);
    assert.equal((await disp.get(`/api/admin/agents/statements/company/${c.id}?from=2020-01-01&to=${to}`)).status, 400, 'أكثر من سنة');
    const x = await owner.get(`/api/admin/agents/statements/company/${c.id}/export.xlsx?from=${from}&to=${to}`);
    assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheet/);
    const cu = (await disp.get('/api/admin/agents/companies/custody')).body;
    assert.ok(Array.isArray(cu.companies) && cu.companies.length === md.companies.length);
    for (const co of cu.companies) {
      assert.equal(co.net, r2(co.collections + co.withdrawals - co.deposits));
      for (const a of co.agents) assert.equal(a.net, r2(a.collections + a.withdrawals - a.deposits));
    }
    assert.equal((await analyst.get('/api/admin/agents/companies/custody')).status, 403);
  });

  await t.test('الدفتر متوازن', async () => {
    const rows = await db.prepare('SELECT account_id, SUM(debit) - SUM(credit) AS s FROM ag_ledger GROUP BY account_id').all();
    for (const r of rows) assert.equal(await bal(r.account_id), r2(r.s), 'رصيد ' + r.account_id);
  });
});
