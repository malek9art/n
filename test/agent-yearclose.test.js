'use strict';
/* إدارة المناديب — الإقفال السنوي مع أرشيف محلي (الوضع التجريبي). */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { startServer, adminLogin } = require('./helpers');
const AG = require('../server/lib/agents');

test('الإقفال السنوي', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const owner = await adminLogin(srv.base, 'owner');
  const disp = await adminLogin(srv.base, 'dispatcher');
  const year = Number(AG.today().slice(0, 4)) - 1;
  const end = `${year + 1}-01-01`;
  const n = async (sql, ...p) => Number((await db.prepare(sql).get(...p)).n);
  const ops = (await owner.get('/api/admin/agents/operators')).body;
  const admAcc = ops.candidates.find((c) => c.role === 'admin');
  const asstAcc = ops.candidates.find((c) => c.role === 'admin_assistant');
  const ownerId = ops.admins.find((a) => a.username === 'owner').id;
  const dispId = ops.admins.find((a) => a.username === 'dispatcher').id;

  // بيانات معروفة: عملية في السنة المُقفلة وأخرى في السنة الجديدة
  const agent = await db.prepare("SELECT id FROM ag_users WHERE role = 'agent' LIMIT 1").get();
  const addTx = async (id, date, amount) => {
    await db.prepare("INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, details, is_reversed, approval_status, created_at) VALUES (?, 'expense', ?, ?, '10:00', ?, 'اختبار', false, 'approved', ?)").run(id, amount, date, agent.id, date + 'T10:00:00Z');
    await db.prepare("INSERT INTO ag_ledger (id, voucher_number, date, account_id, debit, credit, description, reference_id, created_at) VALUES (?, 'V', ?, 'EXP_TEST', ?, 0, 'x', ?, ?)").run(id + '-d', date, amount, id, date + 'T10:00:00Z');
    await db.prepare("INSERT INTO ag_ledger (id, voucher_number, date, account_id, debit, credit, description, reference_id, created_at) VALUES (?, 'V', ?, ?, 0, ?, 'x', ?, ?)").run(id + '-c', date, 'AGT_' + agent.id, amount, id, date + 'T10:00:00Z');
  };
  await addTx('yc-old', `${year}-06-15`, 120);
  await addTx('yc-new', `${year + 1}-01-01`, 35);

  await t.test('الصلاحيات: المالك فقط وبحساب «مدير النظام»', async () => {
    assert.equal((await disp.get(`/api/admin/agents/year-close?year=${year}`)).status, 403, 'بلا صلاحية المالك');
    const r = await owner.get(`/api/admin/agents/year-close?year=${year}`);
    assert.equal(r.status, 403); assert.match(r.body.error, /غير مربوط/);
    assert.equal((await owner.put(`/api/admin/agents/operators/${ownerId}`, { ag_user_id: asstAcc.id })).status, 200);
    const r2 = await owner.get(`/api/admin/agents/year-close?year=${year}`);
    assert.equal(r2.status, 403); assert.match(r2.body.error, /مدير النظام/);
    assert.equal((await owner.put(`/api/admin/agents/operators/${ownerId}`, { ag_user_id: admAcc.id })).status, 200);
    assert.equal((await owner.get(`/api/admin/agents/year-close?year=${year + 1}`)).status, 400, 'سنة لم تنتهِ');
    void dispId;
  });

  let archive;
  await t.test('المعاينة والأرشيف', async () => {
    const r = await owner.get(`/api/admin/agents/year-close?year=${year}`);
    assert.equal(r.status, 200, r.text);
    const p = r.body.preview;
    assert.equal(p.transactions, await n('SELECT COUNT(*) AS n FROM ag_transactions WHERE date < ?', end));
    assert.ok(p.transactions >= 1 && p.transactions_kept >= 1);
    assert.equal(p.already_closed, false);
    // الإقفال بلا أرشيف مرفوض
    const bad = await owner.post('/api/admin/agents/year-close/execute', { year, archive_id: 'x', sha256: '0'.repeat(64), confirm: `إقفال ${year}` });
    assert.equal(bad.status, 400);

    const res = await owner.post('/api/admin/agents/year-close/archive', { year }, { raw: true });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/gzip');
    const buf = Buffer.from(await res.arrayBuffer());
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    assert.equal(res.headers.get('x-archive-sha256'), sha, 'البصمة تطابق الملف');
    const doc = JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
    assert.equal(doc.format, 'hudhaifa-agents-archive'); assert.equal(doc.year, year);
    assert.equal(doc.tables.transactions.length, p.transactions);
    assert.ok(doc.tables.transactions.some((x) => x.id === 'yc-old'));
    assert.ok(!doc.tables.transactions.some((x) => x.id === 'yc-new'), 'السنة الجديدة ليست في الأرشيف');
    assert.ok(doc.tables.balances.length > 0 && doc.tables.users.length > 0);
    const s = JSON.stringify(doc);
    assert.ok(s.indexOf('card_holder') === -1 && s.indexOf('card_last4') === -1 && s.indexOf('card_pin') === -1, 'لا بيانات بطاقات');
    archive = { id: res.headers.get('x-archive-id'), sha };
    assert.ok((await db.prepare('SELECT 1 AS x FROM ag_year_archives WHERE id = ? AND sha256 = ?').get(archive.id, sha)), 'البصمة مسجّلة');
  });

  await t.test('حمايات الإقفال', async () => {
    const base = { year, archive_id: archive.id, sha256: archive.sha, confirm: `إقفال ${year}` };
    let r = await owner.post('/api/admin/agents/year-close/execute', { ...base, confirm: 'نعم' });
    assert.equal(r.status, 400); assert.match(r.body.error, /اكتب/);
    r = await owner.post('/api/admin/agents/year-close/execute', { ...base, sha256: 'a'.repeat(64) });
    assert.equal(r.status, 400); assert.match(r.body.error, /غير مطابقة/);
    assert.equal((await disp.post('/api/admin/agents/year-close/execute', base)).status, 403);
    // تغيّر البيانات بعد الأرشيف ⇒ رفض
    await addTx('yc-late', `${year}-12-31`, 10);
    r = await owner.post('/api/admin/agents/year-close/execute', base);
    assert.equal(r.status, 400); assert.match(r.body.error, /تغيّرت/);
    // أرشيف جديد بعد التغيير
    const res = await owner.post('/api/admin/agents/year-close/archive', { year }, { raw: true });
    const buf = Buffer.from(await res.arrayBuffer());
    archive = { id: res.headers.get('x-archive-id'), sha: crypto.createHash('sha256').update(buf).digest('hex') };
  });

  await t.test('تنفيذ الإقفال: حذف السنة وتصفير الأرصدة وإبقاء السنة الجديدة', async () => {
    const r = await owner.post('/api/admin/agents/year-close/execute', { year, archive_id: archive.id, sha256: archive.sha, confirm: `إقفال ${year}`, options: { zero_debts: true } });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.result.transactions >= 2);
    assert.equal(await n('SELECT COUNT(*) AS n FROM ag_transactions WHERE date < ?', end), 0);
    assert.equal(await n('SELECT COUNT(*) AS n FROM ag_ledger WHERE date < ?', end), 0);
    assert.ok(await db.prepare("SELECT 1 AS x FROM ag_transactions WHERE id = 'yc-new'").get(), 'عمليات السنة الجديدة باقية');
    // كل رصيد = مجموع حركات السنة الجديدة فقط
    const bals = await db.prepare('SELECT account_id, balance FROM ag_balances').all();
    const net = Object.fromEntries((await db.prepare('SELECT account_id, SUM(debit - credit) AS s FROM ag_ledger GROUP BY account_id').all()).map((x) => [x.account_id, Number(x.s)]));
    for (const b of bals) assert.ok(Math.abs(Number(b.balance) - (net[b.account_id] || 0)) < 0.01, b.account_id);
    assert.ok(Math.abs(Number(bals.find((b) => b.account_id === 'EXP_TEST').balance) - 35) < 0.01);
    assert.equal(await n('SELECT COUNT(*) AS n FROM ag_debtors WHERE debt_amount >= 0.01 OR debt_amount <= -0.01'), 0, 'الديون صُفّرت');
    const log = await db.prepare("SELECT 1 AS x FROM admin_activity_logs WHERE action = 'agents_year_close' LIMIT 1").get();
    assert.ok(log, 'سُجّل في سجل العمليات');
    // لا يُعاد
    const again = await owner.post('/api/admin/agents/year-close/execute', { year, archive_id: archive.id, sha256: archive.sha, confirm: `إقفال ${year}` });
    assert.equal(again.status, 400);
    const pv = (await owner.get(`/api/admin/agents/year-close?year=${year}`)).body;
    assert.equal(pv.preview.already_closed, true);
    assert.equal((await owner.post('/api/admin/agents/year-close/archive', { year })).status, 400, 'لا أرشيف بعد الإقفال');
  });
});
