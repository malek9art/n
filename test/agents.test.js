'use strict';
/* إدارة المناديب (المرحلة الأولى): قراءة فقط من نسخة نظام المناديب + ربط المندوب بملفه الوظيفي. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin } = require('./helpers');

test('إدارة المناديب', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const owner = await adminLogin(srv.base, 'owner');
  const disp = await adminLogin(srv.base, 'dispatcher');
  const analyst = await adminLogin(srv.base, 'analyst');
  const clerk = await adminLogin(srv.base, 'clerk');

  await t.test('الصلاحيات: النطاق المستقل', async () => {
    const me = (await disp.get('/api/admin/me')).body;
    assert.ok(me.user.permissions.includes('view_agents'));
    assert.ok(me.user.permissions.includes('manage_agents'));
    assert.ok(!me.user.permissions.includes('view_customers'));
    assert.equal((await clerk.get('/api/admin/agents/overview')).status, 403, 'نطاق العملاء وحده لا يكفي');
    assert.equal((await analyst.get('/api/admin/agents/overview')).status, 403, 'المحلل بلا نطاق المناديب');
    assert.equal((await owner.get('/api/admin/agents/overview')).status, 200);
  });

  let agentId;
  await t.test('اللوحة: أرصدة مطابقة لدفتر الأستاذ', async () => {
    const r = await disp.get('/api/admin/agents/overview');
    assert.equal(r.status, 200, r.text);
    const o = r.body;
    assert.equal(o.currency, 'ر.س');
    assert.equal(o.kpis.agents_total, 6);
    assert.equal(o.kpis.agents_active, 5);
    assert.equal(o.trend.days.length, 14);
    const agent = o.users.find((u) => u.role === 'agent' && u.is_active);
    agentId = agent.id;
    const led = await srv.db.prepare("SELECT SUM(debit) - SUM(credit) AS b FROM ag_ledger WHERE account_id = ?").get('AGT_' + agentId);
    assert.equal(agent.balance, Math.round(led.b * 100) / 100);
    assert.ok(o.kpis.cash_with_agents > 0);
    assert.equal(o.kpis.approvals_pending.count, 1);
    assert.equal(o.kpis.unlinked, 6);
  });

  await t.test('كشف الحساب: الافتتاحي + الحركات = الرصيد الختامي', async () => {
    const all = await disp.get(`/api/admin/agents/users/${agentId}?from=2000-01-01`);
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.statement.opening, 0);
    assert.equal(all.body.statement.closing, all.body.user.balance, 'الختامي يطابق الرصيد');
    const to = all.body.statement.to;
    const mid = new Date(Date.parse(to) - 10 * 86400000).toISOString().slice(0, 10);
    const part = (await disp.get(`/api/admin/agents/users/${agentId}?from=${mid}&to=${to}`)).body.statement;
    assert.equal(Math.round((part.opening + part.debit - part.credit) * 100) / 100, part.closing);
    assert.equal(part.closing, all.body.user.balance);
    assert.ok(part.items.every((i) => i.date >= mid));
    assert.equal((await disp.get('/api/admin/agents/users/nope-404')).status, 404);
    assert.equal((await disp.get(`/api/admin/agents/users/${agentId}?from=2026-13-40`)).status, 400);
    assert.equal((await disp.get("/api/admin/agents/users/x'or'1")).status, 400);
  });

  await t.test('سجل العمليات والفلاتر والتصدير', async () => {
    const all = (await disp.get('/api/admin/agents/transactions')).body;
    assert.ok(all.total > 50);
    assert.equal(all.items.length, 50);
    const dep = (await disp.get(`/api/admin/agents/transactions?type=deposit&agent=${agentId}`)).body;
    assert.ok(dep.items.length > 0 && dep.items.every((x) => x.type === 'deposit' && x.agent_id === agentId));
    assert.ok(dep.items[0].bank_name && dep.items[0].company_name);
    const pend = (await disp.get('/api/admin/agents/transactions?status=pending')).body;
    assert.equal(pend.total, 1);
    assert.equal((await disp.get('/api/admin/agents/transactions?type=hack')).status, 400);
    const x = await disp.get('/api/admin/agents/transactions/export.xlsx?type=collection', { raw: true });
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    assert.ok(await srv.db.prepare("SELECT 1 FROM admin_activity_logs WHERE action = 'agents_export'").get());
  });

  await t.test('البنوك والشركات والمديونون والإيداعات الفاشلة', async () => {
    const b = (await disp.get('/api/admin/agents/banks')).body;
    assert.equal(b.banks.length, 6);
    assert.equal(b.companies.length, 3);
    const used = await srv.db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM ag_transactions WHERE bank_account_id = ? AND type = 'deposit' AND date = ? AND NOT is_reversed").get(b.banks[0].id, b.date);
    assert.equal(b.banks[0].used, Math.round(used.s * 100) / 100);
    assert.ok(!('card_pin' in b.banks[0]) && !('card_number' in b.banks[0]), 'لا يُعرض رمز البطاقة ولا رقمها');
    const d = (await disp.get('/api/admin/agents/debtors')).body;
    assert.equal(d.count, 18);
    assert.ok(d.items[0].debt_amount >= d.items[1].debt_amount);
    const i = (await disp.get('/api/admin/agents/issues')).body;
    assert.equal(i.failed.length, 5);
    assert.equal(i.transfers.filter((x) => x.status === 'pending').length, 2);
  });

  await t.test('ربط المندوب بملفه الوظيفي', async () => {
    const opts = (await disp.get('/api/admin/agents/link-options')).body.items;
    const emp = opts[0];
    assert.equal((await analyst.put(`/api/admin/agents/users/${agentId}/link`, { employee_id: emp.id })).status, 403);
    const r = await disp.put(`/api/admin/agents/users/${agentId}/link`, { employee_id: emp.id });
    assert.equal(r.status, 200, r.text);
    const u = (await disp.get('/api/admin/agents/users')).body.items.find((x) => x.id === agentId);
    assert.equal(u.employee.id, emp.id);
    // نفس الموظف لا يُربط بمندوبين
    const other = (await disp.get('/api/admin/agents/users')).body.items.find((x) => x.role === 'agent' && x.id !== agentId);
    const dup = await disp.put(`/api/admin/agents/users/${other.id}/link`, { employee_id: emp.id });
    assert.equal(dup.status, 400);
    assert.match(dup.body.error, /مربوط/);
    assert.ok(await srv.db.prepare("SELECT 1 FROM admin_activity_logs WHERE action = 'agent_linked'").get());
    const un = await disp.put(`/api/admin/agents/users/${agentId}/link`, { employee_id: null });
    assert.equal(un.status, 200);
    assert.equal((await srv.db.prepare('SELECT COUNT(*) AS n FROM agent_links').get()).n, 0);
  });

  await t.test('لا مسار يكتب على بيانات نظام المناديب', async () => {
    const before = (await srv.db.prepare('SELECT COUNT(*) AS n FROM ag_transactions').get()).n;
    for (const [m, p] of [['post', '/api/admin/agents/transactions'], ['del', `/api/admin/agents/users/${agentId}`], ['patch', `/api/admin/agents/users/${agentId}`]]) {
      assert.equal((await owner[m](p, {})).status, 404, `${m} ${p}`);
    }
    assert.equal((await srv.db.prepare('SELECT COUNT(*) AS n FROM ag_transactions').get()).n, before);
  });
});
