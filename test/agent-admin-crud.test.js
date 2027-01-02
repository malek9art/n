'use strict';
/* إدارة المناديب — الدفعة الثانية: الإشعارات، الإيداعات الفاشلة (إضافة/تعديل/حذف آمن)، تعديل نوع المصروف،
   الحذف الآمن لحساب المندوب، كلمة مرور التطبيق القديم، وتفعيل التنفيذ الذاتي للمالك (الوضع التجريبي). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin } = require('./helpers');

test('وظائف الإدارة الناقصة (الدفعة الثانية)', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const owner = await adminLogin(srv.base, 'owner');
  const disp = await adminLogin(srv.base, 'dispatcher');
  const analyst = await adminLogin(srv.base, 'analyst');
  const ops = (await owner.get('/api/admin/agents/operators')).body;
  const admAcc = ops.candidates.find((c) => c.role === 'admin' && c.is_active);
  const asstAcc = ops.candidates.find((c) => c.role === 'admin_assistant' && c.is_active);
  const ownerId = ops.admins.find((a) => a.username === 'owner').id;
  const dispId = ops.admins.find((a) => a.username === 'dispatcher').id;
  const meta = (await owner.get('/api/admin/agents/meta')).body;
  const agents = meta.users.filter((u) => u.role === 'agent' && u.is_active);
  const bank = meta.banks[0];
  const audits = async (action) => (await db.prepare('SELECT details FROM admin_activity_logs WHERE action = ? ORDER BY id DESC').all(action)).map((r) => r.details || '');

  await t.test('بلا ربط: كل الكتابة مرفوضة برسالة واضحة', async () => {
    for (const [m, p, b] of [['post', '/api/admin/agents/notify', { title: 'x', body: 'y', target: 'all' }],
      ['post', '/api/admin/agents/failed', { agent_id: agents[0].id, bank_account_id: bank.id, amount: 10, date: meta.today }]]) {
      const r = await owner[m](p, b);
      assert.equal(r.status, 403, p); assert.match(r.body.error, /غير مربوط/);
    }
    assert.equal((await analyst.post('/api/admin/agents/notify', { title: 'x', body: 'y', target: 'all' })).status, 403, 'بلا نطاق');
  });

  await t.test('المالك يفعّل التنفيذ لنفسه', async () => {
    assert.equal((await disp.put(`/api/admin/agents/operators/${dispId}`, { ag_user_id: asstAcc.id })).status, 403, 'غير المالك لا يربط');
    assert.equal((await owner.put(`/api/admin/agents/operators/${ownerId}`, { ag_user_id: admAcc.id })).status, 200);
    const st = (await owner.get('/api/admin/agents/ops/status')).body;
    assert.equal(st.operator.valid, true); assert.equal(st.operator.role, 'admin');
    assert.equal((await owner.put(`/api/admin/agents/operators/${dispId}`, { ag_user_id: asstAcc.id })).status, 200);
  });

  await t.test('إرسال إشعار للكل ولمحددين', async () => {
    let r = await owner.post('/api/admin/agents/notify', { title: 'اجتماع صباحي', body: 'الساعة 9 في الفرع الرئيسي', type: 'warning', target: 'all' });
    assert.equal(r.status, 201, r.text);
    const n = await db.prepare('SELECT * FROM ag_demo_notifications WHERE id = ?').get(r.body.result.id);
    assert.equal(n.title, 'اجتماع صباحي'); assert.equal(n.type, 'warning'); assert.equal(JSON.parse(n.target), 'all');
    r = await disp.post('/api/admin/agents/notify', { title: 'لك', body: 'نص', target: [agents[0].id, agents[1].id] });
    assert.equal(r.status, 201, r.text); assert.equal(r.body.result.recipients, 2);
    assert.deepEqual(JSON.parse((await db.prepare('SELECT target FROM ag_demo_notifications WHERE id = ?').get(r.body.result.id)).target).sort(), [agents[0].id, agents[1].id].sort());
    for (const bad of [{ title: '', body: 'y', target: 'all' }, { title: 'x', body: '', target: 'all' }, { title: 'x', body: 'y', target: [] }, { title: 'x', body: 'y', target: ['bad id!'] }]) {
      assert.equal((await owner.post('/api/admin/agents/notify', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await owner.post('/api/admin/agents/notify', { title: 'x', body: 'y', target: ['00000000-0000-0000-0000-000000000999'] })).status, 400, 'مندوب غير موجود');
    // يصل للمندوب في بوابة الموظف عبر محرك الإشعارات التجريبي
    assert.ok((await audits('agent_notification_sent')).length >= 2);
  });

  let fd;
  await t.test('الإيداع الفاشل: إضافة وتعديل وحذف آمن', async () => {
    const body = { agent_id: agents[0].id, bank_account_id: bank.id, amount: 750, date: meta.today, time: '10:15', branch_name: 'صراف العليا', region: 'الرياض' };
    let r = await disp.post('/api/admin/agents/failed', body);
    assert.equal(r.status, 201, r.text); fd = r.body.result.id;
    let row = await db.prepare('SELECT * FROM ag_failed_deposits WHERE id = ?').get(fd);
    assert.equal(row.status, 'pending'); assert.equal(Number(row.amount), 750); assert.equal(row.region, 'الرياض');
    assert.equal(row.account_number, bank.account_number || null, 'رقم الحساب من البنك');
    r = await disp.put('/api/admin/agents/failed/' + fd, { ...body, amount: 800, region: 'جدة' });
    assert.equal(r.status, 200, r.text);
    row = await db.prepare('SELECT * FROM ag_failed_deposits WHERE id = ?').get(fd);
    assert.equal(Number(row.amount), 800); assert.equal(row.region, 'جدة');
    // تحقق
    assert.equal((await disp.post('/api/admin/agents/failed', { ...body, amount: 0 })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/failed', { ...body, date: '2999-01-01' })).status, 400, 'تاريخ مستقبلي');
    assert.equal((await disp.post('/api/admin/agents/failed', { ...body, bank_account_id: '' })).status, 400);
    assert.equal((await disp.post('/api/admin/agents/failed', { ...body, agent_id: '00000000-0000-0000-0000-000000000999' })).status, 400);
    // بعد الاسترداد الجزئي: لا تعديل ولا حذف
    await db.prepare("UPDATE ag_failed_deposits SET status = 'claimed' WHERE id = ?").run(fd);
    assert.equal((await disp.post(`/api/admin/agents/failed/${fd}/status`, { status: 'bank_processing' })).status, 200);
    r = await disp.post(`/api/admin/agents/failed/${fd}/status`, { status: 'partial_refund', refund: 300 });
    assert.equal(r.status, 200, r.text);
    r = await disp.put('/api/admin/agents/failed/' + fd, { ...body, amount: 900 });
    assert.equal(r.status, 400); assert.match(r.body.error, /بدأ استرداده/);
    r = await disp.del('/api/admin/agents/failed/' + fd);
    assert.equal(r.status, 400); assert.match(r.body.error, /استرداد/);
    assert.ok(await db.prepare('SELECT 1 AS ok FROM ag_failed_deposits WHERE id = ?').get(fd), 'باقٍ في السجل');
    // إيداع بلا استرداد يُحذف
    r = await disp.post('/api/admin/agents/failed', body);
    const fd2 = r.body.result.id;
    assert.equal((await disp.del('/api/admin/agents/failed/' + fd2)).status, 200);
    assert.equal(await db.prepare('SELECT 1 AS ok FROM ag_failed_deposits WHERE id = ?').get(fd2), undefined);
    assert.equal((await disp.del('/api/admin/agents/failed/' + fd2)).status, 404);
  });

  await t.test('تعديل اسم نوع المصروف دون تغيير رمزه', async () => {
    const r = await owner.post('/api/admin/agents/md/expenses', { name: 'قرطاسية الدفعة' });
    assert.equal(r.status, 201, r.text);
    const { id, code } = r.body.result;
    assert.equal((await owner.put('/api/admin/agents/md/expenses/' + id, { name: 'قرطاسية ومطبوعات' })).status, 200);
    const row = await db.prepare('SELECT name, code FROM ag_expense_accounts WHERE id = ?').get(id);
    assert.equal(row.name, 'قرطاسية ومطبوعات'); assert.equal(row.code, code);
    assert.equal((await owner.post('/api/admin/agents/md/expenses', { name: 'ضيافة الدفعة' })).status, 201);
    const other = 'ضيافة الدفعة';
    assert.equal((await owner.put('/api/admin/agents/md/expenses/' + id, { name: other })).status, 400, 'اسم مكرر');
    assert.equal((await owner.put('/api/admin/agents/md/expenses/' + id, { name: ' ' })).status, 400);
  });

  await t.test('حذف حساب مندوب: آمن فقط بلا أثر، وللمدير فقط', async () => {
    let r = await owner.post('/api/admin/agents/md/agents', { display_name: 'مندوب تجربة الحذف' });
    assert.equal(r.status, 201, r.text);
    const fresh = r.body.result.id;
    // المساعد (حساب admin_assistant) لا يحذف
    r = await disp.del('/api/admin/agents/md/agents/' + fresh);
    assert.equal(r.status, 403); assert.match(r.body.error, /مدير النظام/);
    // مندوب له عمليات: مرفوض ويبقى
    r = await owner.del('/api/admin/agents/md/agents/' + agents[0].id);
    assert.equal(r.status, 400); assert.match(r.body.error, /أوقف الحساب/);
    assert.ok(await db.prepare('SELECT 1 AS ok FROM ag_users WHERE id = ?').get(agents[0].id));
    // مُعيَّن لمدين: مرفوض
    const d = await owner.post('/api/admin/agents/md/debtors', { name: 'مدين الحذف', debt_amount: 100, assigned_agents: [fresh] });
    assert.equal(d.status, 201, d.text);
    r = await owner.del('/api/admin/agents/md/agents/' + fresh);
    assert.equal(r.status, 400); assert.match(r.body.error, /مُعيَّن لعملاء/);
    assert.equal((await owner.put('/api/admin/agents/md/debtors/' + d.body.result.id, { name: 'مدين الحذف', debt_amount: 100, assigned_agents: [] })).status, 200);
    // زميل في قائمة مندوب آخر: يُزال من القائمة عند الحذف
    const lim = await owner.put('/api/admin/agents/md/agents/' + agents[1].id, { display_name: agents[1].name, allowed_users: [fresh] });
    assert.equal(lim.status, 200, lim.text);
    r = await owner.del('/api/admin/agents/md/agents/' + fresh);
    assert.equal(r.status, 200, r.text);
    assert.equal(await db.prepare('SELECT 1 AS ok FROM ag_users WHERE id = ?').get(fresh), undefined);
    assert.equal(await db.prepare('SELECT 1 AS ok FROM ag_balances WHERE account_id = ?').get('AGT_' + fresh), undefined);
    const l = await db.prepare('SELECT allowed_users FROM ag_user_limits WHERE id = ?').get(agents[1].id);
    assert.ok(!String(l.allowed_users || '').includes(fresh));
    assert.equal((await owner.del('/api/admin/agents/md/agents/' + fresh)).status, 404);
  });

  await t.test('كلمة مرور المندوب في التطبيق القديم', async () => {
    const target = agents[0].id;
    let r = await disp.post(`/api/admin/agents/md/agents/${target}/password`, { password: 'Agent#2027x', password_confirm: 'Agent#2027x' });
    assert.equal(r.status, 403, 'للمدير فقط');
    for (const [p, c] of [['short1', 'short1'], ['onlyletters', 'onlyletters'], ['Agent#2027x', 'Agent#2027y']]) {
      assert.equal((await owner.post(`/api/admin/agents/md/agents/${target}/password`, { password: p, password_confirm: c })).status, 400, p);
    }
    r = await owner.post(`/api/admin/agents/md/agents/${target}/password`, { password: 'Agent#2027x', password_confirm: 'Agent#2027x' });
    assert.equal(r.status, 200, r.text);
    const logs = await audits('agent_password_reset');
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].includes('Agent#2027x'), 'كلمة المرور لا تُسجَّل');
  });

  await t.test('لا تسرّب بيانات البطاقات ولا كلمات المرور في أي رد', async () => {
    const r = await owner.get('/api/admin/agents/md');
    const s = JSON.stringify(r.body);
    assert.ok(!s.includes('card_pin') && !s.includes('card_number') && !s.includes('Agent#2027x'));
  });
});
