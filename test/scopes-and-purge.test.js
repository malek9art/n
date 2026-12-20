'use strict';
/* نطاقات المستخدمين (الاستبيانات / سجلات العملاء) + الحذف النهائي للموظف مع تحليلاته. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');
const { purgeSoftDeletedEmployees } = require('../server/lib/employees');

test('نطاقات الصلاحية: سجلات العملاء فقط / الاستبيانات فقط / كلاهما', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const owner = await adminLogin(srv.base, 'owner');
  const clerk = await adminLogin(srv.base, 'clerk');
  const analyst = await adminLogin(srv.base, 'analyst');
  const sid = (await owner.get('/api/admin/surveys')).body.items[0].id;

  await t.test('مستخدم العملاء فقط لا يصل إلى الاستبيانات أو الموظفين أو السجل', async () => {
    assert.deepEqual(clerk.user.scopes, ['customers']);
    assert.ok(clerk.user.permissions.includes('manage_customers'));
    assert.ok(!clerk.user.permissions.some((p) => ['view_analytics', 'view_responses', 'manage_employees', 'view_logs', 'export'].includes(p)));
    assert.equal((await clerk.get('/api/admin/customers')).status, 200);
    assert.equal((await clerk.get('/api/admin/customers/report')).status, 200);
    for (const p of ['/api/admin/surveys', `/api/admin/surveys/${sid}/analytics`, `/api/admin/surveys/${sid}/responses`, '/api/admin/employees', '/api/admin/departments', '/api/admin/logs', '/api/admin/admins']) {
      assert.equal((await clerk.get(p)).status, 403, p);
    }
  });

  await t.test('مستخدم الاستبيانات فقط لا يصل إلى العملاء', async () => {
    assert.deepEqual(analyst.user.scopes, ['surveys']);
    assert.equal((await analyst.get(`/api/admin/surveys/${sid}/analytics`)).status, 200);
    assert.equal((await analyst.get('/api/admin/customers')).status, 403);
  });

  await t.test('المالك ينشئ مستخدماً لسجلات العملاء فقط ويعدّل نطاقه', async () => {
    assert.equal((await owner.post('/api/admin/admins', { username: 'cs1', full_name: 'خدمة عملاء', role: 'manager', password: PASSWORD })).status, 400, 'النطاق مطلوب');
    assert.equal((await owner.post('/api/admin/admins', { username: 'cs1', full_name: 'خدمة عملاء', role: 'manager', scopes: ['payroll'], password: PASSWORD })).status, 400, 'الرواتب دون الموارد البشرية');
    assert.equal((await owner.post('/api/admin/admins', { username: 'cs0', full_name: 'خطأ', role: 'manager', scopes: ['finance'], password: PASSWORD })).status, 400);
    const r = await owner.post('/api/admin/admins', { username: 'cs1', full_name: 'خدمة عملاء', role: 'manager', scopes: ['customers'], password: PASSWORD });
    assert.equal(r.status, 201, r.text);
    const cs = await adminLogin(srv.base, 'cs1');
    assert.deepEqual(cs.user.scopes, ['customers']);
    assert.equal((await cs.get('/api/admin/surveys')).status, 403);
    const list = (await owner.get('/api/admin/admins')).body.items;
    assert.deepEqual(list.find((u) => u.username === 'cs1').scopes, ['customers']);
    assert.deepEqual(list.find((u) => u.username === 'owner').scopes, ['surveys', 'customers', 'hr', 'payroll', 'assets', 'agents', 'agent_journal'], 'المالك يملك كل النطاقات دائماً');
    // توسيع النطاق يسري فوراً في الجلسة القائمة (الصلاحيات تُقرأ من قاعدة البيانات مع كل طلب)
    assert.equal((await owner.patch('/api/admin/admins/' + r.body.id, { scopes: 'surveys,customers' })).status, 200);
    assert.equal((await cs.get('/api/admin/surveys')).status, 200);
    const me = (await cs.get('/api/admin/me')).body.user;
    assert.ok(me.permissions.includes('view_logs'));
    // نطاق المالك لا يُقيَّد (يبقى النطاقان)
    assert.equal((await owner.patch('/api/admin/admins/1', { scopes: ['customers'] })).status, 200);
    assert.deepEqual((await owner.get('/api/admin/me')).body.user.scopes, ['surveys', 'customers', 'hr', 'payroll', 'assets', 'agents', 'agent_journal']);
  });
});

test('حذف الموظف نهائياً يحذف تحليلاته ولا يُعتمد له أي تحليل', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const manager = await adminLogin(srv.base, 'manager');
  const db = srv.db;
  const sid = (await manager.get('/api/admin/surveys')).body.items[0].id;

  // موظف حصل على ترشيحات من زملائه، وموظف له إجابة مرتبطة باسمه (الوضع السري)
  const nominated = await db.prepare(`SELECT a.value_number AS id, COUNT(*) c FROM response_answers a JOIN survey_questions q ON q.id = a.question_id
                                      WHERE q.type = 'employee' AND a.value_number IS NOT NULL GROUP BY a.value_number ORDER BY c DESC LIMIT 1`).get();
  assert.ok(nominated, 'البيانات التجريبية تحتوي ترشيحات');
  const before = (await manager.get(`/api/admin/surveys/${sid}/analytics`)).body;
  const totalBefore = before.totals.responses;
  assert.ok(before.nominations.some((n) => n.ranking.some((r) => r.employee_id === nominated.id)));
  const ownResponses = (await db.prepare('SELECT COUNT(*) c FROM survey_responses WHERE employee_id = ?').get(nominated.id)).c;

  const r = await manager.del('/api/admin/employees/' + nominated.id);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.purged.nominations, nominated.c);
  assert.equal(r.body.purged.responses, ownResponses);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM employees WHERE id = ?').get(nominated.id)).c, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM survey_participations WHERE employee_id = ?').get(nominated.id)).c, 0);
  assert.equal((await db.prepare(`SELECT COUNT(*) c FROM response_answers a JOIN survey_questions q ON q.id = a.question_id
                                  WHERE q.type = 'employee' AND a.value_number = ?`).get(nominated.id)).c, 0);

  const after = (await manager.get(`/api/admin/surveys/${sid}/analytics`)).body;
  assert.equal(after.totals.responses, totalBefore - ownResponses, 'إجابته لا تُحتسب');
  assert.ok(!after.nominations.some((n) => n.ranking.some((x) => x.employee_id === nominated.id || x.name === 'موظف محذوف')));
  const log = await db.prepare("SELECT details FROM admin_activity_logs WHERE action = 'employee_deleted' ORDER BY id DESC").get();
  assert.ok(JSON.parse(log.details).nominations >= 1);
});

test('تنظيف لمرة واحدة: الموظفون «المحذوفون» سابقاً بالإيقاف يُحذفون مع تحليلاتهم', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const emps = await db.prepare('SELECT e.id FROM employees e WHERE EXISTS (SELECT 1 FROM survey_participations p WHERE p.employee_id = e.id) ORDER BY e.id LIMIT 2').all();
  const [softDeleted, pausedByEdit] = emps.map((e) => e.id);
  await db.prepare('UPDATE employees SET is_active = 0 WHERE id IN (?, ?)').run(softDeleted, pausedByEdit);
  await db.prepare("INSERT INTO admin_activity_logs (action, entity_type, entity_id) VALUES ('employee_deactivated', 'employee', ?)").run(String(softDeleted));
  await db.prepare("INSERT INTO admin_activity_logs (action, entity_type, entity_id) VALUES ('employee_deactivated', 'employee', ?)").run(String(pausedByEdit));
  await db.prepare("INSERT INTO admin_activity_logs (action, entity_type, entity_id) VALUES ('employee_updated', 'employee', ?)").run(String(pausedByEdit));

  const purged = await purgeSoftDeletedEmployees(db);
  assert.deepEqual(purged.map((p) => p.id), [softDeleted]);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM employees WHERE id = ?').get(softDeleted)).c, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM employees WHERE id = ?').get(pausedByEdit)).c, 1, 'الإيقاف اليدوي من التعديل لا يتأثر');
  assert.equal(await purgeSoftDeletedEmployees(db), null, 'يعمل مرة واحدة فقط');
  assert.ok(await client(srv.base).get('/api/health'));
});
