'use strict';
/* المتابعة الشخصية بعد الاستبيان: رد الإدارة + أسئلة توضيح، الصلاحيات، عزل الموظفين، والاستبيان المجهول. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');

async function portalLogin(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  if (r.status === 200) c.setCsrf(r.body.csrf);
  c.login = r;
  return c;
}

test('المتابعة الشخصية', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const { db } = srv;
  const owner = await adminLogin(srv.base, 'owner');
  const analyst = await adminLogin(srv.base, 'analyst');

  // موظف لديه حساب بوابة مفعّل، وموظف آخر بلا علاقة بالمتابعة
  const acc = await db.prepare(`SELECT e.id, e.employee_number FROM employee_accounts a JOIN employees e ON e.id = a.employee_id
    WHERE a.must_change = 0 AND a.is_enabled = 1 ORDER BY e.id LIMIT 1`).get();
  const survey = await db.prepare("SELECT id FROM surveys WHERE identity_mode = 'confidential' ORDER BY id LIMIT 1").get();
  let resp = await db.prepare('SELECT id FROM survey_responses WHERE survey_id = ? AND employee_id = ?').get(survey.id, acc.id);
  if (!resp) {
    await db.prepare("INSERT INTO survey_responses (public_id, survey_id, employee_id, submitted_at) VALUES ('fu-test-1', ?, ?, ?)").run(survey.id, acc.id, new Date().toISOString());
    resp = await db.prepare('SELECT id FROM survey_responses WHERE public_id = ?').get('fu-test-1');
  }
  const other = await db.prepare("SELECT id FROM survey_responses WHERE survey_id = ? AND employee_id IS NOT NULL AND employee_id != ? ORDER BY id LIMIT 1").get(survey.id, acc.id);
  let fid;

  await t.test('المحلل (بلا صلاحية الهويات) لا يرى ولا يرسل متابعات', async () => {
    assert.equal((await analyst.get(`/api/admin/responses/${resp.id}/followups`)).status, 403);
    assert.equal((await analyst.post(`/api/admin/responses/${resp.id}/followups`, { message: 'x' })).status, 403);
    assert.equal((await analyst.get(`/api/admin/surveys/${survey.id}/followups`)).status, 403);
  });

  await t.test('التحقق من المدخلات', async () => {
    assert.equal((await owner.post(`/api/admin/responses/${resp.id}/followups`, { message: '', questions: ['', '  '] })).status, 400);
    assert.equal((await owner.post(`/api/admin/responses/${resp.id}/followups`, { questions: Array(13).fill('سؤال') })).status, 400);
    assert.equal((await owner.post(`/api/admin/responses/${resp.id}/followups`, { questions: ['x'.repeat(501)] })).status, 400);
    assert.equal((await owner.post('/api/admin/responses/999999/followups', { message: 'x' })).status, 404);
  });

  await t.test('إرسال رد وأسئلة يُنشئ إشعاراً للموظف ويحوّل الإجابة إلى "تحتاج متابعة"', async () => {
    await db.prepare("UPDATE survey_responses SET review_status = 'new' WHERE id = ?").run(resp.id);
    const r = await owner.post(`/api/admin/responses/${resp.id}/followups`, { message: 'شكراً لمشاركتك.', questions: ['ماذا تقصد بالتكاتف؟', '', 'متى يتكرر انقطاع الشبكة؟'] });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.has_portal_account, true);
    fid = r.body.id;
    const list = (await owner.get(`/api/admin/responses/${resp.id}/followups`)).body;
    assert.equal(list.eligible, true);
    assert.equal(list.items[0].status, 'open');
    assert.equal(list.items[0].items.length, 2, 'الأسئلة الفارغة تُحذف');
    assert.equal((await db.prepare('SELECT review_status FROM survey_responses WHERE id = ?').get(resp.id)).review_status, 'follow_up');
    const n = await db.prepare("SELECT title, link FROM employee_notifications WHERE employee_id = ? AND kind = 'followup' ORDER BY id DESC").get(acc.id);
    assert.equal(n.link, '#/followups/' + fid);
    const audit = await db.prepare("SELECT COUNT(*) c FROM admin_activity_logs WHERE action = 'followup_sent'").get();
    assert.equal(Number(audit.c), 1);
  });

  const emp = await portalLogin(srv.base, acc.employee_number, PASSWORD);

  await t.test('الموظف يرى المتابعة في الرئيسية ويجيب عنها', async () => {
    assert.equal(emp.login.status, 200, emp.login.text);
    const home = (await emp.get('/api/portal/home')).body;
    assert.equal(home.followups.length, 1);
    assert.equal(home.followups[0].questions, 2);
    const d = (await emp.get('/api/portal/followups/' + fid)).body;
    assert.equal(d.message, 'شكراً لمشاركتك.');
    assert.equal(d.items.length, 2);
    // CSRF ورفض الإجابات الفارغة
    assert.equal((await emp.post(`/api/portal/followups/${fid}/answers`, { answers: {} }, { headers: { 'x-csrf-token': 'bad' } })).status, 403);
    assert.equal((await emp.post(`/api/portal/followups/${fid}/answers`, { answers: {} })).status, 400);
    const ans = { [d.items[0].id]: 'أقصد عدم مساعدة الزملاء وقت الزحام.' };
    assert.equal((await emp.post(`/api/portal/followups/${fid}/answers`, { answers: ans })).status, 200);
    const after = (await owner.get(`/api/admin/responses/${resp.id}/followups`)).body.items[0];
    assert.equal(after.status, 'answered');
    assert.equal(after.answered, 1);
    assert.equal(after.items[0].answer, 'أقصد عدم مساعدة الزملاء وقت الزحام.');
    assert.equal((await emp.get('/api/portal/home')).body.followups.length, 0, 'لم تعد بانتظار الإجابة');
    const all = (await owner.get(`/api/admin/surveys/${survey.id}/followups`)).body;
    assert.equal(all.counts.answered, 1);
    assert.equal(all.items[0].answer_count, 1);
  });

  await t.test('لا يرى الموظف متابعات غيره', async () => {
    if (!other) return;
    const r = await owner.post(`/api/admin/responses/${other.id}/followups`, { questions: ['سؤال خاص بموظف آخر'] });
    assert.equal(r.status, 201);
    assert.equal((await emp.get('/api/portal/followups/' + r.body.id)).status, 404);
    assert.equal((await emp.post(`/api/portal/followups/${r.body.id}/answers`, { answers: { 1: 'x' } })).status, 404);
    assert.ok(!(await emp.get('/api/portal/followups')).body.items.some((f) => f.id === r.body.id));
  });

  await t.test('بعد الإغلاق لا يمكن تعديل الإجابات', async () => {
    assert.equal((await owner.post(`/api/admin/followups/${fid}/close`)).status, 200);
    const d = (await emp.get('/api/portal/followups/' + fid)).body;
    assert.equal(d.status, 'closed');
    assert.equal((await emp.post(`/api/portal/followups/${fid}/answers`, { answers: { [d.items[0].id]: 'تعديل' } })).status, 409);
  });

  await t.test('رد بلا أسئلة يُحفظ مغلقاً ولا يظهر كبانتظار إجابة', async () => {
    const r = await owner.post(`/api/admin/responses/${resp.id}/followups`, { message: 'سنعمل على تنظيم المهام.' });
    assert.equal(r.status, 201);
    const d = (await emp.get('/api/portal/followups/' + r.body.id)).body;
    assert.equal(d.status, 'closed');
    assert.equal(d.items.length, 0);
    assert.equal((await emp.get('/api/portal/home')).body.followups.length, 0);
  });

  await t.test('الاستبيان المجهول: لا متابعة', async () => {
    await db.prepare("UPDATE surveys SET identity_mode = 'anonymous' WHERE id = ?").run(survey.id);
    try {
      const list = (await owner.get(`/api/admin/responses/${resp.id}/followups`)).body;
      assert.equal(list.eligible, false);
      assert.equal((await owner.post(`/api/admin/responses/${resp.id}/followups`, { message: 'x' })).status, 400);
    } finally {
      await db.prepare("UPDATE surveys SET identity_mode = 'confidential' WHERE id = ?").run(survey.id);
    }
  });
});
