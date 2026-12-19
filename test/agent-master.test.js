'use strict';
/* إدارة المناديب — المرحلة الخامسة: البيانات الأساسية، القيود اليدوية، الإقفال اليومي، الأرشيف (الوضع التجريبي). */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, adminLogin } = require('./helpers');

const key = () => crypto.randomUUID();

test('البيانات الأساسية والقيود والإقفال', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const owner = await adminLogin(srv.base, 'owner');
  const disp = await adminLogin(srv.base, 'dispatcher');
  const analyst = await adminLogin(srv.base, 'analyst');
  const net = async () => Math.round(((await db.prepare('SELECT SUM(debit) - SUM(credit) AS n FROM ag_ledger').get()).n || 0) * 100) / 100;
  const bal = async (acc) => Math.round(Number(((await db.prepare('SELECT balance FROM ag_balances WHERE account_id = ?').get(acc)) || {}).balance || 0) * 100) / 100;
  const ops = (await owner.get('/api/admin/agents/operators')).body;
  const admAcc = ops.candidates.find((c) => c.role === 'admin');
  const asstAcc = ops.candidates.find((c) => c.role === 'admin_assistant');
  const dispId = ops.admins.find((a) => a.username === 'dispatcher').id;
  const ownerId = ops.admins.find((a) => a.username === 'owner').id;
  let newAgent, company, bank, debtor, expense;

  await t.test('بلا ربط مشغّل: عرض فقط', async () => {
    const r = (await disp.get('/api/admin/agents/md')).body;
    assert.equal(r.mode, 'demo'); assert.equal(r.can_edit, false);
    assert.ok(r.agents.length > 0 && r.banks.length > 0 && r.companies.length > 0 && r.debtors.length > 0);
    assert.ok(JSON.stringify(r).indexOf('card_pin') === -1 && JSON.stringify(r).indexOf('card_number') === -1, 'لا بيانات بطاقات');
    const w = await disp.post('/api/admin/agents/md/companies', { name: 'شركة' });
    assert.equal(w.status, 403); assert.match(w.body.error, /غير مربوط/);
    // المحلل بلا نطاق المناديب لا يصل
    assert.equal((await analyst.post('/api/admin/agents/md/companies', { name: 'x' })).status, 403);
    assert.equal((await analyst.get('/api/admin/agents/md')).status, 403, 'بلا نطاق المناديب');
    // القيود نطاق مستقل: المشرف (نطاق المناديب فقط) لا يصل
    assert.equal((await disp.get('/api/admin/agents/journal')).status, 403);
    assert.equal((await disp.post('/api/admin/agents/journal', {})).status, 403);
    assert.equal((await disp.post('/api/admin/agents/close', {})).status, 403);
    assert.ok(!(await disp.get('/api/admin/me')).body.user.permissions.includes('journal_agents'));
    assert.ok((await owner.get('/api/admin/me')).body.user.permissions.includes('journal_agents'));
  });

  await t.test('نطاق القيود يتطلب نطاق المناديب', async () => {
    const r = await owner.post('/api/admin/admins', { username: 'jr_only', full_name: 'قيود فقط', role: 'manager', password: 'Strong#Pass2026', scopes: ['agent_journal'] });
    assert.equal(r.status, 400); assert.match(r.body.error, /يتطلب نطاق إدارة المناديب/);
  });

  await t.test('الشركات والبنوك (بلا بيانات بطاقات)', async () => {
    assert.equal((await owner.put(`/api/admin/agents/operators/${dispId}`, { ag_user_id: asstAcc.id })).status, 200);
    assert.equal((await disp.get('/api/admin/agents/md')).body.can_edit, true);
    let r = await disp.post('/api/admin/agents/md/companies', { name: 'شركة المرحلة الخامسة' });
    assert.equal(r.status, 201, r.text); company = r.body.result;
    assert.match(company.account_number, /^COM\d{6}$/);
    assert.equal(await bal('COMP_' + company.id), 0);
    assert.equal((await disp.post('/api/admin/agents/md/companies', { name: ' شركة المرحلة الخامسة ' })).status, 400, 'اسم مكرر');
    assert.equal((await disp.put(`/api/admin/agents/md/companies/${company.id}`, { name: 'شركة م٥' })).status, 200);
    r = await disp.post('/api/admin/agents/md/banks', { name: 'بنك م٥', account_number: 'SA-P5-001', company_id: company.id, financial_ceiling: 25000, reset_time: '06:00', card_pin: '1234', card_number: '4111111111111111' });
    assert.equal(r.status, 201, r.text); bank = r.body.result;
    const row = await db.prepare('SELECT * FROM ag_bank_accounts WHERE id = ?').get(bank.id);
    assert.equal(row.card_last4, null, 'بيانات البطاقة لا تُكتب');
    assert.equal(row.reset_time, '06:00:00'); assert.equal(Number(row.financial_ceiling), 25000);
    assert.equal((await disp.post('/api/admin/agents/md/banks', { name: 'مكرر', account_number: 'SA-P5-001', financial_ceiling: 10 })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/md/banks', { name: 'بلا سقف' })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/md/banks', { name: 'وقت', financial_ceiling: 10, reset_time: '25:00' })).status, 400);
    assert.equal((await disp.put(`/api/admin/agents/md/banks/${bank.id}`, { name: 'بنك م٥ المعدّل', account_number: 'SA-P5-001', company_id: company.id, financial_ceiling: 30000 })).status, 200);
    // لا يُحذف شركة مرتبطة ببنك
    r = await disp.del(`/api/admin/agents/md/companies/${company.id}`);
    assert.equal(r.status, 400); assert.match(r.body.error, /مرتبطة بحسابات بنكية/);
  });

  await t.test('حساب مندوب جديد: رقم حساب، رصيد افتتاحي، ربط بالموظف، قيود', async () => {
    const emp = (await disp.get('/api/admin/agents/md')).body.employees.find((e) => e.is_active);
    const peer = (await disp.get('/api/admin/agents/md')).body.agents.find((a) => a.is_active);
    const before = await net();
    const r = await disp.post('/api/admin/agents/md/agents', { display_name: 'مندوب المرحلة الخامسة', opening_balance: 750.5, employee_id: emp.id,
      allowed_companies: [company.id], allowed_banks: [bank.id], allowed_users: [peer.id] });
    assert.equal(r.status, 201, r.text); newAgent = r.body.result;
    assert.match(newAgent.account_number, /^AGT\d{6}$/);
    assert.match(newAgent.username, /@agents\.hudhaifa\.local$/);
    assert.equal(await bal('AGT_' + newAgent.id), 750.5);
    assert.equal(await bal('CAPITAL_OPENING'), -750.5);
    assert.equal(await net(), before, 'القيد متوازن');
    const led = await db.prepare('SELECT description FROM ag_ledger WHERE account_id = ?').all('AGT_' + newAgent.id);
    assert.deepEqual(led.map((l) => l.description), ['رصيد افتتاحي — مندوب المرحلة الخامسة']);
    const link = await db.prepare('SELECT employee_id FROM agent_links WHERE agent_id = ?').get(newAgent.id);
    assert.equal(link.employee_id, emp.id);
    const lim = await db.prepare('SELECT * FROM ag_user_limits WHERE id = ?').get(newAgent.id);
    assert.equal(lim.allowed_companies, company.id); assert.equal(lim.allowed_users, peer.id);
    // تكرار الموظف واسم الدخول
    const dup = await disp.post('/api/admin/agents/md/agents', { display_name: 'آخر', employee_id: emp.id });
    assert.equal(dup.status, 400); assert.match(dup.body.error, /مربوط بحساب مندوب آخر/);
    assert.equal((await disp.post('/api/admin/agents/md/agents', { display_name: 'آخر', username: newAgent.username })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/md/agents', { display_name: 'آخر', username: 'bad' })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/md/agents', { display_name: 'آخر', allowed_companies: ['nope'] })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/md/agents', { display_name: 'آخر', opening_balance: -5 })).status, 400);
    // تعديل: إيقاف، ولا يكون زميل نفسه
    assert.equal((await disp.put(`/api/admin/agents/md/agents/${newAgent.id}`, { display_name: 'م٥', allowed_users: [newAgent.id] })).status, 400);
    assert.equal((await disp.put(`/api/admin/agents/md/agents/${newAgent.id}`, { display_name: 'مندوب م٥', is_active: false })).status, 200);
    const u = await db.prepare('SELECT display_name, is_active FROM ag_users WHERE id = ?').get(newAgent.id);
    assert.equal(u.display_name, 'مندوب م٥'); assert.ok(!u.is_active || u.is_active === 0);
    // لا يمكن تعديل حساب إدارة كمندوب
    assert.equal((await disp.put(`/api/admin/agents/md/agents/${admAcc.id}`, { display_name: 'xyz' })).status, 404);
    assert.equal((await disp.put(`/api/admin/agents/md/agents/${newAgent.id}`, { display_name: 'مندوب م٥', is_active: true })).status, 200);
  });

  await t.test('المدينون: إشعار التعيين وإشعار يومي واحد لتحديث الأرصدة', async () => {
    const n0 = Number((await db.prepare('SELECT COUNT(*) AS n FROM ag_demo_notifications').get()).n);
    let r = await disp.post('/api/admin/agents/md/debtors', { name: 'مدين م٥', debt_amount: 1200, region: 'جدة', phone: '0500000000', assigned_agents: [newAgent.id] });
    assert.equal(r.status, 201, r.text); debtor = r.body.result;
    assert.equal(debtor.notified, 1);
    assert.equal(await bal('CUST_' + debtor.id), 1200);
    const n = await db.prepare('SELECT title, body, target FROM ag_demo_notifications ORDER BY created_at DESC LIMIT 1').get();
    assert.equal(n.title, 'تم تعيينك لعميل مدين: مدين م٥');
    assert.equal(n.body, 'لديك عميل مدين جديد مُعيَّن لك: مدين م٥ — المنطقة: جدة');
    assert.deepEqual(JSON.parse(n.target), [newAgent.id]);
    r = await disp.put(`/api/admin/agents/md/debtors/${debtor.id}`, { name: 'مدين م٥', debt_amount: 900, region: 'جدة', assigned_agents: [newAgent.id] });
    assert.equal(r.status, 200); assert.equal(r.body.result.notified, 0);
    r = await disp.put(`/api/admin/agents/md/debtors/${debtor.id}`, { name: 'مدين م٥', debt_amount: 800, region: 'جدة', assigned_agents: [newAgent.id] });
    const daily = (await db.prepare('SELECT metadata FROM ag_demo_notifications').all()).filter((x) => String(x.metadata || '').includes('debtors_daily_update'));
    assert.equal(daily.length, 1, 'إشعار يومي واحد فقط');
    assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM ag_demo_notifications').get()).n), n0 + 2);
    assert.equal((await disp.post('/api/admin/agents/md/debtors', { name: 'سالب', debt_amount: -1 })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/md/debtors', { name: 'خطأ', assigned_agents: [admAcc.id] })).status, 400, 'حساب إدارة ليس مندوباً');
  });

  await t.test('أنواع المصروفات', async () => {
    const r = await disp.post('/api/admin/agents/md/expenses', { name: 'وقود السيارات' });
    assert.equal(r.status, 201, r.text); expense = r.body.result;
    assert.match(expense.code, /^وقود_السيارات_[0-9a-f]{4}$/);
    assert.equal(await bal(expense.account_id), 0);
    assert.equal((await disp.post('/api/admin/agents/md/expenses', { name: 'وقود السيارات' })).status, 400);
    const md = (await disp.get('/api/admin/agents/md')).body;
    assert.ok(md.expenses.some((e) => e.id === expense.id));
  });

  await t.test('القيد اليدوي: توازن، منع التكرار، تحقق الحسابات والتاريخ', async () => {
    assert.equal((await owner.put(`/api/admin/agents/operators/${ownerId}`, { ag_user_id: admAcc.id })).status, 200);
    const j = (await owner.get('/api/admin/agents/journal')).body;
    assert.equal(j.can_post, true); assert.equal(j.can_close, true);
    assert.ok(j.accounts.some((a) => a.account_id === 'AGT_' + newAgent.id && a.group === 'agent'));
    assert.ok(j.accounts.some((a) => a.account_id === expense.account_id && a.name === 'وقود السيارات'));
    assert.ok(j.accounts.some((a) => a.account_id === 'GENERAL_FUND' && a.name === 'الصندوق العام'));
    const before = await net(); const a0 = await bal('AGT_' + newAgent.id); const e0 = await bal(expense.account_id);
    const k = key();
    const body = { key: k, description: 'تسوية مصروف وقود', lines: [{ account_id: expense.account_id, debit: 120 }, { account_id: 'AGT_' + newAgent.id, credit: 120 }] };
    let r = await owner.post('/api/admin/agents/journal', body);
    assert.equal(r.status, 201, r.text); assert.match(r.body.result.voucher, /^V\d+/);
    assert.equal(await bal('AGT_' + newAgent.id), Math.round((a0 - 120) * 100) / 100);
    assert.equal(await bal(expense.account_id), e0 + 120);
    assert.equal(await net(), before);
    const tx = await db.prepare('SELECT type, amount, agent_id, details FROM ag_transactions WHERE id = ?').get(k);
    assert.deepEqual({ ...tx, amount: Number(tx.amount) }, { type: 'journal_entry', amount: 120, agent_id: newAgent.id, details: 'تسوية مصروف وقود' });
    r = await owner.post('/api/admin/agents/journal', body);
    assert.equal(r.status, 200); assert.equal(r.body.result.duplicate, true);
    assert.equal(await bal('AGT_' + newAgent.id), Math.round((a0 - 120) * 100) / 100, 'لا ترحيل مزدوج');
    const bad = async (b, re) => { const x = await owner.post('/api/admin/agents/journal', { key: key(), ...b }); assert.equal(x.status, 400, x.text); if (re) assert.match(x.body.error, re); };
    await bad({ lines: [{ account_id: 'GENERAL_FUND', debit: 10 }, { account_id: expense.account_id, credit: 9 }] }, /غير متوازن/);
    await bad({ lines: [{ account_id: 'GENERAL_FUND', debit: 10 }] }, /سطرين/);
    await bad({ lines: [{ account_id: 'GENERAL_FUND', debit: 10, credit: 10 }, { account_id: expense.account_id, credit: 10 }] }, /ليس كليهما/);
    await bad({ lines: [{ account_id: 'GENERAL_FUND', debit: 10 }, { account_id: 'GENERAL_FUND', credit: 10 }] }, /الحساب نفسه/);
    await bad({ lines: [{ account_id: 'NOPE_X', debit: 10 }, { account_id: 'GENERAL_FUND', credit: 10 }] }, /غير موجود في دليل الحسابات/);
    await bad({ date: '2999-01-01', lines: [{ account_id: 'GENERAL_FUND', debit: 10 }, { account_id: expense.account_id, credit: 10 }] }, /مستقبلي/);
    assert.equal((await owner.post('/api/admin/agents/journal', { lines: [] })).status, 400, 'المفتاح مطلوب');
    const list = (await owner.get('/api/admin/agents/journal')).body.journals;
    const mine = list.find((x) => x.id === k);
    assert.equal(mine.lines.length, 2); assert.equal(mine.lines.find((l) => l.debit > 0).name, 'وقود السيارات');
  });

  await t.test('الحذف: فقط بلا حركة', async () => {
    let r = await disp.del(`/api/admin/agents/md/expenses/${expense.id}`);
    assert.equal(r.status, 400); assert.match(r.body.error, /قيود محاسبية/);
    const e2 = (await disp.post('/api/admin/agents/md/expenses', { name: 'نوع للحذف' })).body.result;
    assert.equal((await disp.del(`/api/admin/agents/md/expenses/${e2.id}`)).status, 200);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM ag_balances WHERE account_id = ?').get(e2.account_id)).n, 0);
    r = await disp.del(`/api/admin/agents/md/debtors/${debtor.id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM ag_balances WHERE account_id = ?').get('CUST_' + debtor.id)).n, 0);
    const used = (await db.prepare("SELECT bank_account_id FROM ag_transactions WHERE bank_account_id IS NOT NULL LIMIT 1").get()).bank_account_id;
    r = await disp.del(`/api/admin/agents/md/banks/${used}`);
    assert.equal(r.status, 400); assert.match(r.body.error, /عليه عمليات/);
    assert.equal((await disp.del(`/api/admin/agents/md/banks/${bank.id}`)).status, 200);
    assert.equal((await disp.del(`/api/admin/agents/md/companies/${company.id}`)).status, 200);
    assert.equal((await disp.del(`/api/admin/agents/md/widgets/${company.id}`)).status, 400);
  });

  await t.test('الإقفال اليومي: مدير النظام فقط، تأكيد بالتاريخ، ومنع القيود في يوم مُقفل', async () => {
    const j = (await owner.get('/api/admin/agents/journal')).body;
    const yesterday = new Date(Date.parse(j.today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    let r = await owner.post('/api/admin/agents/close', { date: yesterday });
    assert.equal(r.status, 400); assert.match(r.body.error, /للتأكيد/);
    r = await owner.post('/api/admin/agents/close', { date: '2999-01-01', confirm: '2999-01-01' });
    assert.equal(r.status, 400); assert.match(r.body.error, /لم ينتهِ/);
    r = await owner.post('/api/admin/agents/close', { date: yesterday, confirm: yesterday });
    assert.equal(r.status, 200, r.text);
    r = await owner.post('/api/admin/agents/close', { date: yesterday, confirm: yesterday });
    assert.equal(r.status, 400); assert.match(r.body.error, /مسبقاً/);
    const j2 = (await owner.get('/api/admin/agents/journal')).body;
    assert.equal(j2.last_closed, yesterday);
    assert.ok(j2.closings[0].accounts > 0);
    r = await owner.post('/api/admin/agents/journal', { key: key(), date: yesterday, lines: [{ account_id: 'GENERAL_FUND', debit: 5 }, { account_id: 'CAPITAL_OPENING', credit: 5 }] });
    assert.equal(r.status, 400); assert.match(r.body.error, /يوم مُقفل/);
    // مساعد إداري (مشغّل) لا يُقفل — حتى مع صلاحية القيود
    await owner.put(`/api/admin/agents/operators/${ownerId}`, { ag_user_id: null });
    await owner.put(`/api/admin/agents/operators/${dispId}`, { ag_user_id: null });
    await owner.put(`/api/admin/agents/operators/${ownerId}`, { ag_user_id: asstAcc.id });
    const j3 = (await owner.get('/api/admin/agents/journal')).body;
    assert.equal(j3.can_post, true); assert.equal(j3.can_close, false);
    r = await owner.post('/api/admin/agents/close', { date: j.today, confirm: j.today });
    assert.equal(r.status, 403); assert.match(r.body.error, /مدير النظام/);
  });

  await t.test('أرشيف الفترة Excel وسجل التدقيق', async () => {
    const r = await owner.get('/api/admin/agents/archive.xlsx', { raw: true });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /spreadsheetml/);
    assert.equal((await analyst.get('/api/admin/agents/archive.xlsx', { raw: true })).status, 403);
    assert.equal((await owner.get('/api/admin/agents/archive.xlsx?from=2020-01-01&to=2026-01-01', { raw: true })).status, 400, 'أكثر من سنة');
    const acts = (await db.prepare("SELECT action FROM admin_activity_logs WHERE action LIKE 'agent_%' OR action = 'agents_archive_export'").all()).map((a) => a.action);
    for (const a of ['agent_company_created', 'agent_bank_created', 'agent_account_created', 'agent_debtor_updated', 'agent_journal_posted', 'agent_master_deleted', 'agent_daily_close', 'agents_archive_export']) {
      assert.ok(acts.includes(a), a);
    }
  });
});
