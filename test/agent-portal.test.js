'use strict';
/* إدارة المناديب — المرحلة الرابعة: بوابة المندوب داخل بوابة الموظف (الوضع التجريبي بنفس قواعد النظام القديم). */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');
const { hashPassword } = require('../server/lib/security');

async function portalLogin(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  assert.equal(r.status, 200, r.text);
  c.setCsrf(r.body.csrf);
  return c;
}
const key = () => crypto.randomUUID();

test('بوابة المندوب', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const disp = await adminLogin(srv.base, 'dispatcher');
  const e1 = await db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1001'").get();
  const e3 = await db.prepare("SELECT id, employee_number FROM employees WHERE id NOT IN (SELECT employee_id FROM employee_accounts) ORDER BY id LIMIT 1").get();
  await db.prepare('INSERT INTO employee_accounts (employee_id, password_hash, must_change) VALUES (?, ?, 0)').run(e3.id, hashPassword(PASSWORD));
  const agents = await db.prepare("SELECT id, display_name FROM ag_users WHERE role = 'agent' AND is_active = TRUE ORDER BY display_name").all();
  const hadi = await db.prepare("SELECT id FROM ag_users WHERE username = 'hadi'").get();
  const A = agents[0]; const B = agents[1];
  const bal = async (id) => Math.round(((await db.prepare('SELECT balance FROM ag_balances WHERE account_id = ?').get('AGT_' + id)) || { balance: 0 }).balance * 100) / 100;

  const p1 = await portalLogin(srv.base, 'EMP1001', PASSWORD);
  const p3 = await portalLogin(srv.base, e3.employee_number, PASSWORD);

  await t.test('غير مربوط: لا تبويب ولا عمليات', async () => {
    assert.equal((await p1.get('/api/portal/me')).body.agent, false);
    assert.deepEqual((await p1.get('/api/portal/agent')).body, { linked: false });
    const r = await p1.post('/api/portal/agent/tx', { type: 'expense', amount: 10, key: key(), expense_type: 'GENERAL' });
    assert.equal(r.status, 403);
    assert.equal((await p1.get('/api/portal/agent/notifications')).status, 403);
  });

  await t.test('الربط من اللوحة يفتح بوابة المندوب', async () => {
    assert.equal((await disp.put(`/api/admin/agents/users/${A.id}/link`, { employee_id: e1.id })).status, 200);
    assert.equal((await disp.put(`/api/admin/agents/users/${B.id}/link`, { employee_id: e3.id })).status, 200);
    assert.equal((await p1.get('/api/portal/me')).body.agent, true);
    const s = (await p1.get('/api/portal/agent')).body;
    assert.equal(s.linked, true); assert.equal(s.active, true); assert.equal(s.mode, 'demo');
    assert.equal(s.agent.id, A.id);
    assert.equal(s.balance, await bal(A.id));
    assert.ok(s.statement.length > 0 && s.banks.length > 0 && s.companies.length > 0);
    assert.ok(s.debtors.every((d) => typeof d.debt === 'number'));
    assert.ok(!s.users.some((u) => u.id === A.id), 'لا يظهر نفسه');
    assert.ok(!s.users.some((u) => u.id === hadi.id), 'لا يظهر الموقوف');
    assert.ok(JSON.stringify(s).indexOf('card_') === -1, 'لا بيانات بطاقات');
  });

  await t.test('الرصيد الافتتاحي: لا عمليات قبل تسجيله، ويُسجَّل مرة واحدة كقيد', async () => {
    const s = (await p1.get('/api/portal/agent')).body;
    assert.equal(s.notice.key, 'opening-2027');
    assert.match(s.notice.text, /رصيد افتتاحي في صندوقك على مجموعة الواتس اب/);
    const r = await p1.post('/api/portal/agent/tx', { type: 'expense', amount: 10, key: key(), expense_type: 'GENERAL' });
    assert.equal(r.status, 409); assert.match(r.body.error, /رصيد افتتاحي/);
    assert.equal((await p1.post('/api/portal/agent/failed', {})).status, 409);
    assert.equal((await p1.post('/api/portal/agent/requests', {})).status, 409);
    assert.equal((await p1.post('/api/portal/agent/opening', { key: 'opening-2027', amount: -5 })).status, 400);
    let u = (await disp.get('/api/admin/agents/users')).body.items.find((x) => x.id === A.id);
    assert.equal(u.opening_ack, null);
    const before = await bal(A.id);
    const capBefore = Number(((await db.prepare("SELECT balance FROM ag_balances WHERE account_id = 'CAPITAL_OPENING'").get()) || { balance: 0 }).balance);
    const ok = await p1.post('/api/portal/agent/opening', { key: 'opening-2027', amount: '٢٬٥٠٠٫٥' });
    assert.equal(ok.status, 200, ok.text); assert.equal(ok.body.amount, 2500.5, 'أرقام عربية');
    assert.equal(await bal(A.id), Math.round((before + 2500.5) * 100) / 100, 'أُضيف إلى عهدته');
    const capAfter = Number((await db.prepare("SELECT balance FROM ag_balances WHERE account_id = 'CAPITAL_OPENING'").get()).balance);
    assert.equal(Math.round((capBefore - capAfter) * 100) / 100, 2500.5, 'دائن الأرصدة الافتتاحية');
    const txRow = await db.prepare("SELECT type, amount, agent_id FROM ag_transactions WHERE id = ?").get(ok.body.result.transaction_id);
    assert.equal(txRow.type, 'journal_entry'); assert.equal(txRow.agent_id, A.id);
    const again = await p1.post('/api/portal/agent/opening', { key: 'opening-2027', amount: 100 });
    assert.equal(again.status, 400); assert.match(again.body.error, /من قبل/);
    assert.equal(await bal(A.id), Math.round((before + 2500.5) * 100) / 100, 'لا تسجيل مزدوج');
    assert.equal((await p1.get('/api/portal/agent')).body.notice, null);
    u = (await disp.get('/api/admin/agents/users')).body.items.find((x) => x.id === A.id);
    assert.equal(u.opening_ack.amount, 2500.5); assert.ok(u.opening_ack.at);
    // صفر مسموح (لا قيد)
    assert.equal((await p3.post('/api/portal/agent/opening', { key: 'other', amount: 5 })).status, 400);
    assert.equal((await p3.post('/api/portal/agent/opening', { key: 'opening-2027' })).status, 400, 'المبلغ مطلوب');
    const z = await p3.post('/api/portal/agent/opening', { key: 'opening-2027', amount: 0 });
    assert.equal(z.status, 200); assert.equal(z.body.result.transaction_id, null);
  });

  await t.test('تحصيل لشركة / لمدين مسند + منع غير المسند + منع التكرار', async () => {
    const s = (await p1.get('/api/portal/agent')).body;
    const before = await bal(A.id);
    const k = key();
    const r = await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 1234.5, key: k, company_id: s.companies[0].id, customer_name: 'زبون' });
    assert.equal(r.status, 201, r.text);
    assert.equal(await bal(A.id), Math.round((before + 1234.5) * 100) / 100);
    const led = await db.prepare('SELECT account_id, debit, credit, description FROM ag_ledger WHERE reference_id = ? ORDER BY debit DESC').all(k);
    assert.deepEqual(led.map((l) => l.description), ['تحصيل من عميل: زبون — لصالح الشركة', 'تحصيل من عميل لصالح الشركة']);
    assert.equal(led[1].account_id, 'COMP_' + s.companies[0].id);
    const dup = await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 1234.5, key: k, company_id: s.companies[0].id });
    assert.equal(dup.status, 201); assert.equal(dup.body.duplicate, true);
    assert.equal(await bal(A.id), Math.round((before + 1234.5) * 100) / 100, 'التكرار لا يُرحَّل مرتين');

    const mine = s.debtors[0];
    if (mine) {
      const k2 = key();
      assert.equal((await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 100, key: k2, debtor_id: mine.id })).status, 201);
      const d = await db.prepare('SELECT debt_amount FROM ag_debtors WHERE id = ?').get(mine.id);
      assert.equal(d.debt_amount, Math.max(0, mine.debt - 100));
      const l = await db.prepare("SELECT description FROM ag_ledger WHERE reference_id = ? AND account_id = 'DEBTOR_SETTLEMENT'").get(k2);
      assert.equal(l.description, 'تسوية دين العميل: ' + mine.name);
    }
    const other = await db.prepare('SELECT id FROM ag_debtors WHERE assigned_agents NOT LIKE ?').get('%' + A.id + '%');
    const r3 = await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 10, key: key(), debtor_id: other.id });
    assert.equal(r3.status, 403); assert.match(r3.body.error, /غير مسند/);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 10, key: key() })).status, 400);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'collection', amount: -5, key: key(), company_id: s.companies[0].id })).status, 400);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 5, key: 'x', company_id: s.companies[0].id })).status, 400);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'journal_entry', amount: 5, key: key() })).status, 400);
  });

  await t.test('إيداع (تحذير السقف) وسحب ومصروف وتسليم خارجي', async () => {
    const s = (await p1.get('/api/portal/agent')).body;
    const b = s.banks.find((x) => x.has_company && x.ceiling > 0);
    const before = await bal(A.id);
    const over = b.ceiling - b.used_today + 1;
    const dep = await p1.post('/api/portal/agent/tx', { type: 'deposit', amount: over, key: key(), bank_account_id: b.id });
    assert.equal(dep.status, 201, dep.text);
    assert.ok(dep.body.result.ceiling_warning, 'تحذير تجاوز السقف');
    const wd = await p1.post('/api/portal/agent/tx', { type: 'bank_withdrawal', amount: 200, key: key(), bank_account_id: b.id });
    assert.equal(wd.status, 201);
    const ek = key();
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'expense', amount: 50, key: ek, expense_type: 'TRANSPORT' })).status, 201);
    const el = await db.prepare("SELECT description FROM ag_ledger WHERE reference_id = ? AND account_id = 'EXP_GENERAL'").get(ek);
    assert.equal(el.description, `عليكم مصروفات نوع TRANSPORT بواسطة ${A.display_name}`);
    const hk = key();
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'external_handover', amount: 40, key: hk, destination: 'general_fund', party: 'الإدارة' })).status, 201);
    const hl = await db.prepare("SELECT description FROM ag_ledger WHERE reference_id = ? AND account_id = 'GENERAL_FUND'").get(hk);
    assert.equal(hl.description, 'تسليم عهدة إلى الصندوق الرئيسي — الإدارة');
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'external_handover', amount: 40, key: key() })).status, 400, 'الجهة مطلوبة');
    assert.equal(await bal(A.id), Math.round((before - over + 200 - 50 - 40) * 100) / 100);
    const net = await db.prepare('SELECT SUM(debit) - SUM(credit) AS n FROM ag_ledger').get();
    assert.ok(Math.abs(net.n) < 0.001, 'الدفتر متوازن');
  });

  await t.test('القيود: بنوك/شركات/مستخدمون مسموحون فقط', async () => {
    const s = (await p1.get('/api/portal/agent')).body;
    const [b1, b2] = s.banks; const [c1, c2] = s.companies;
    await db.prepare('INSERT INTO ag_user_limits (id, allowed_companies, allowed_banks, allowed_users) VALUES (?, ?, ?, ?)').run(A.id, c1.id, b1.id, B.id);
    const s2 = (await p1.get('/api/portal/agent')).body;
    assert.deepEqual(s2.banks.map((x) => x.id), [b1.id]);
    assert.deepEqual(s2.companies.map((x) => x.id), [c1.id]);
    assert.deepEqual(s2.users.map((x) => x.id), [B.id]);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'deposit', amount: 5, key: key(), bank_account_id: b2.id })).status, 403);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'collection', amount: 5, key: key(), company_id: c2.id })).status, 403);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'delivery', amount: 5, key: key(), to_user_id: agents[2].id })).status, 403);
    assert.equal((await p1.post('/api/portal/agent/failed', { bank_account_id: b2.id, amount: 5, date: s.date })).status, 403);
  });

  await t.test('تسليم مباشر + إشعار المستلم', async () => {
    const aB = await bal(A.id); const bB = await bal(B.id);
    const k = key();
    const r = await p1.post('/api/portal/agent/tx', { type: 'delivery', amount: 300, key: k, to_user_id: B.id, details: 'دفعة' });
    assert.equal(r.status, 201, r.text);
    assert.equal(await bal(A.id), Math.round((aB - 300) * 100) / 100);
    assert.equal(await bal(B.id), Math.round((bB + 300) * 100) / 100);
    const l = await db.prepare('SELECT account_id, description FROM ag_ledger WHERE reference_id = ? ORDER BY debit DESC').all(k);
    assert.equal(l[0].description, `عليكم تسليم عهدة من حساب ${A.display_name} (دفعة)`);
    assert.equal(l[1].description, `لكم تسليم عهدة من حسابكم إلى حساب ${B.display_name} (دفعة)`);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'delivery', amount: 5, key: key(), to_user_id: A.id })).status, 400, 'لا تسليم للنفس');
    const n = (await p3.get('/api/portal/agent/notifications')).body.items;
    assert.ok(n.some((x) => x.title === '💰 تسليم عهدة وارد' && /بمبلغ 300 ر\.س/.test(x.body) && !x.read));
    assert.ok((await p3.post('/api/portal/agent/notifications/read', {})).body.marked >= 1);
    assert.ok((await p3.get('/api/portal/agent/notifications')).body.items.every((x) => x.read));
  });

  await t.test('طلب عهدة: الإنشاء والرد من المطلوب منه فقط', async () => {
    const r = await p1.post('/api/portal/agent/requests', { to_user_id: B.id, amount: 250, reason: 'نقص سيولة' });
    assert.equal(r.status, 201, r.text);
    const id = r.body.result.request_id;
    assert.equal((await p1.post(`/api/portal/agent/requests/${id}/respond`, { accept: true })).status, 403, 'الطالب لا يقبل طلبه');
    const inB = (await p3.get('/api/portal/agent')).body.transfers.find((x) => x.id === id);
    assert.equal(inB.direction, 'in'); assert.equal(inB.status, 'pending');
    const aB = await bal(A.id); const bB = await bal(B.id);
    const acc = await p3.post(`/api/portal/agent/requests/${id}/respond`, { accept: true });
    assert.equal(acc.status, 200, acc.text);
    assert.equal(await bal(A.id), Math.round((aB + 250) * 100) / 100, 'الطالب يستلم');
    assert.equal(await bal(B.id), Math.round((bB - 250) * 100) / 100, 'المطلوب منه يدفع');
    assert.equal((await p3.post(`/api/portal/agent/requests/${id}/respond`, { accept: true })).status, 400, 'لا قبول مرتين');
    const n = (await p1.get('/api/portal/agent/notifications')).body.items;
    assert.ok(n.some((x) => x.title === '✅ تم قبول طلب العهدة'));
    // رفض بسبب
    const r2 = await p3.post('/api/portal/agent/requests', { to_user_id: A.id, amount: 70 });
    assert.equal(r2.status, 201, r2.text);
    const rej = await p1.post(`/api/portal/agent/requests/${r2.body.result.request_id}/respond`, { accept: false, reason: 'لا يوجد' });
    assert.equal(rej.status, 200);
    const q = await db.prepare('SELECT status, rejection_reason FROM ag_transfer_requests WHERE id = ?').get(r2.body.result.request_id);
    assert.deepEqual({ ...q }, { status: 'rejected', rejection_reason: 'لا يوجد' });
  });

  await t.test('بلاغ إيداع فاشل يظهر للمندوب وفي اللوحة', async () => {
    const s = (await p1.get('/api/portal/agent')).body;
    assert.equal((await p1.post('/api/portal/agent/failed', { bank_account_id: s.banks[0].id, amount: 500, date: '2999-01-01' })).status, 400);
    const r = await p1.post('/api/portal/agent/failed', { bank_account_id: s.banks[0].id, amount: 500, date: s.date, time: '10:30', branch_name: 'العليا' });
    assert.equal(r.status, 201, r.text);
    const s2 = (await p1.get('/api/portal/agent')).body;
    assert.ok(s2.failed.some((f) => f.id === r.body.result.id && f.status === 'pending' && f.amount === 500));
    const issues = (await disp.get('/api/admin/agents/issues')).body;
    assert.ok(JSON.stringify(issues).includes(r.body.result.id));
  });

  await t.test('الإيقاف وفك الربط يغلقان البوابة', async () => {
    await db.prepare('UPDATE ag_users SET is_active = FALSE WHERE id = ?').run(B.id);
    const s = (await p3.get('/api/portal/agent')).body;
    assert.equal(s.active, false); assert.equal(s.statement, undefined);
    assert.equal((await p3.post('/api/portal/agent/tx', { type: 'expense', amount: 5, key: key(), expense_type: 'GENERAL' })).status, 403);
    assert.equal((await p3.get('/api/portal/me')).body.agent, false);
    await db.prepare('UPDATE ag_users SET is_active = TRUE WHERE id = ?').run(B.id);
    assert.equal((await disp.put(`/api/admin/agents/users/${A.id}/link`, { employee_id: null })).status, 200);
    assert.equal((await p1.post('/api/portal/agent/tx', { type: 'expense', amount: 5, key: key(), expense_type: 'GENERAL' })).status, 403);
  });

  await t.test('CSRF مطلوب للكتابة', async () => {
    const c = client(srv.base);
    const r = await c.post('/api/portal/agent/tx', { type: 'expense', amount: 5, key: key(), expense_type: 'GENERAL' });
    assert.equal(r.status, 401);
  });
});
