'use strict';
/* الاختبارات 4–9 و10–11: ظهور النتائج، النسب، التغذية، الترشيحات، البحث والفلاتر، Excel/PDF، الصلاحيات. */
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { startServer, client, adminLogin, employeeLogin, buildAnswers } = require('./helpers');

const round1 = (x) => Math.round(x * 10) / 10;

test('لوحة التحكم والتحليلات', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const db = srv.db;
  const owner = await adminLogin(srv.base, 'owner');
  const manager = await adminLogin(srv.base, 'manager');
  const analyst = await adminLogin(srv.base, 'analyst');
  const sid = (await db.prepare("SELECT id FROM surveys WHERE status = 'open'").get()).id;

  await t.test('تسجيل دخول خاطئ يُرفض، وكلمات المرور غير مخزنة كنص صريح', async () => {
    const r = await client(srv.base).post('/api/admin/login', { username: 'owner', password: 'wrong-pass-1' });
    assert.equal(r.status, 401);
    const hashes = (await db.prepare('SELECT password_hash FROM admin_users').all());
    for (const h of hashes) { assert.match(h.password_hash, /^scrypt\$/); assert.doesNotMatch(h.password_hash, /Demo-Pass/); }
    const codes = (await db.prepare('SELECT access_code_hash FROM employees').all());
    for (const c of codes) assert.doesNotMatch(String(c.access_code_hash), /DEMO/);
  });

  const a0 = (await owner.get(`/api/admin/surveys/${sid}/analytics`)).body;

  await t.test('إرسال جديد يظهر فوراً في اللوحة', async () => {
    const emp = await employeeLogin(srv.base, 'EMP1008', 'DEMO1008');
    const form = (await emp.get('/api/employee/form')).body;
    const coop = form.colleagues.find((c) => c.full_name);
    const r = await emp.post('/api/employee/submit', { answers: buildAnswers(form, { js_overall: 2, food_choice: 'allowance', nominee_cooperative: coop.id }) });
    assert.equal(r.status, 201, r.text);
    const live = (await owner.get(`/api/admin/surveys/${sid}/live`)).body;
    assert.equal(live.participants, a0.totals.participants + 1);
    const a1 = (await owner.get(`/api/admin/surveys/${sid}/analytics`)).body;
    assert.equal(a1.totals.responses, a0.totals.responses + 1);
    assert.equal(a1.satisfaction_distribution.distribution[1], a0.satisfaction_distribution.distribution[1] + 1);
  });

  const a = (await owner.get(`/api/admin/surveys/${sid}/analytics`)).body;

  await t.test('صحة نسب المشاركة والرضا', async () => {
    const employees = (await db.prepare('SELECT COUNT(*) c FROM employees WHERE is_active = 1').get()).c;
    const participants = (await db.prepare('SELECT COUNT(*) c FROM survey_participations WHERE survey_id = ?').get(sid)).c;
    assert.equal(a.totals.employees, employees);
    assert.equal(a.totals.participants, participants);
    assert.equal(a.totals.participation_rate, round1(participants / employees * 100));
    const vals = (await db.prepare("SELECT a.value_number v FROM response_answers a JOIN survey_questions q ON q.id = a.question_id JOIN survey_responses r ON r.id = a.response_id WHERE q.key = 'js_overall' AND r.survey_id = ?").all(sid)).map((x) => x.v);
    const d = a.satisfaction_distribution;
    assert.equal(d.distribution.reduce((x, y) => x + y, 0), vals.length);
    for (let i = 1; i <= 5; i++) assert.equal(d.distribution[i - 1], vals.filter((v) => v === i).length);
  });

  await t.test('تحليل خيارات التغذية: العدد والنسبة والمتصدر', async () => {
    const rows = (await db.prepare("SELECT a.value_text v FROM response_answers a JOIN survey_questions q ON q.id = a.question_id JOIN survey_responses r ON r.id = a.response_id WHERE q.key = 'food_choice' AND r.survey_id = ?").all(sid)).map((x) => x.v);
    const items = a.food.choices.items;
    assert.equal(a.food.choices.n, rows.length);
    for (const it of items) {
      const n = rows.filter((v) => v === it.value).length;
      assert.equal(it.count, n, it.value);
      assert.equal(it.pct, round1(n / rows.length * 100));
    }
    const sum = items.reduce((x, y) => x + y.pct, 0);
    assert.ok(Math.abs(sum - 100) < 0.6, 'مجموع النسب ≈ 100');
    const max = Math.max(...items.map((i) => i.count));
    assert.equal(a.food.decision.leader.count, max);
    assert.equal(round1(a.food.decision.want_change_pct + a.food.decision.keep_current_pct), 100);
  });

  await t.test('تحليل الترشيحات: الترتيب والعدد دون كشف المرشِّح', async () => {
    const nom = a.nominations.find((n) => n.key === 'nominee_cooperative') || a.nominations[0];
    const rows = (await db.prepare("SELECT a.value_text v, a.value_number n FROM response_answers a JOIN survey_questions q ON q.id = a.question_id JOIN survey_responses r ON r.id = a.response_id WHERE q.key = 'nominee_cooperative' AND r.survey_id = ?").all(sid));
    const ids = rows.map((r) => r.n ?? Number(r.v)).filter((x) => Number.isInteger(x) && x > 0);
    for (const r of nom.ranking) assert.equal(r.count, ids.filter((x) => x === r.employee_id).length, r.name);
    for (let i = 1; i < nom.ranking.length; i++) assert.ok(nom.ranking[i - 1].count >= nom.ranking[i].count);
    assert.equal(nom.ranking[0].rank, 1);
    assert.doesNotMatch(JSON.stringify(nom), /nominated_by|from_employee/);
  });

  await t.test('البحث والفلاتر في الإجابات', async () => {
    const base = `/api/admin/surveys/${sid}/responses`;
    const all = (await owner.get(base)).body;
    assert.equal(all.total, a.totals.responses);
    const byNum = (await owner.get(base + '?q=EMP1008')).body;
    assert.equal(byNum.total, 1);
    assert.equal(byNum.items[0].employee_number, 'EMP1008');
    const low = (await owner.get(base + '?satisfaction=low&page_size=100')).body;
    assert.equal(low.total, a.satisfaction_distribution.distribution[0] + a.satisfaction_distribution.distribution[1]);
    assert.ok(low.items.every((i) => i.overall <= 2));
    const dep = (await db.prepare('SELECT id FROM departments ORDER BY id LIMIT 1').get()).id;
    const byDep = (await owner.get(base + '?department=' + dep)).body;
    assert.equal(byDep.total, (await db.prepare('SELECT COUNT(*) c FROM survey_responses WHERE survey_id = ? AND department_id = ?').get(sid, dep)).c);
    const future = (await owner.get(base + '?from=2099-01-01')).body;
    assert.equal(future.total, 0);
    const food = (await owner.get(base + '?qkey=food_choice&qvalue=allowance')).body;
    assert.equal(food.total, a.food.choices.items.find((i) => i.value === 'allowance').count);
    const bad = await owner.get(base + "?q=' OR 1=1 --");
    assert.equal(bad.status, 200);
    assert.equal(bad.body.total, 0, 'لا حقن SQL');
  });

  await t.test('تفاصيل الإجابة الكاملة وتسجيل الاطلاع في السجل', async () => {
    const list = (await owner.get(`/api/admin/surveys/${sid}/responses?q=EMP1008`)).body;
    const d = (await owner.get('/api/admin/responses/' + list.items[0].id)).body;
    assert.equal(d.sections.length >= 9, true);
    assert.equal(d.employee_number, 'EMP1008');
    const log = (await db.prepare("SELECT * FROM admin_activity_logs WHERE action = 'response_viewed' ORDER BY id DESC LIMIT 1").get());
    assert.equal(Number(log.entity_id), d.id);
    const p = await manager.patch('/api/admin/responses/' + d.id, { review_status: 'follow_up', review_note: 'متابعة' });
    assert.equal(p.status, 200);
    assert.equal((await db.prepare('SELECT review_status FROM survey_responses WHERE id = ?').get(d.id)).review_status, 'follow_up');
  });

  await t.test('تصدير Excel صالح ويحتوي الأوراق والبيانات', async () => {
    const res = await owner.get(`/api/admin/surveys/${sid}/export.xlsx`, { raw: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /spreadsheetml/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 2).toString(), 'PK');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const names = wb.worksheets.map((w) => w.name);
    for (const n of ['الملخص', 'الإجابات', 'التغذية', 'الترشيحات', 'التوصيات']) assert.ok(names.includes(n), n);
    const ws = wb.getWorksheet('الإجابات');
    assert.equal(ws.actualRowCount - 1, a.totals.responses);
    assert.equal(ws.views[0].rightToLeft, true);
  });

  await t.test('تقرير PDF (بيانات التقرير القابل للطباعة)', async () => {
    const r = await owner.get(`/api/admin/surveys/${sid}/report`);
    assert.equal(r.status, 200);
    assert.equal(r.body.analytics.totals.responses, a.totals.responses);
    assert.ok(Array.isArray(r.body.insights.recommendations));
    const page = await owner.get('/admin/report.html');
    assert.equal(page.status, 200);
  });

  await t.test('التوصيات الذكية مبنية على أدلة ولا تُرسل بيانات خارجياً بلا موافقة', async () => {
    const r = await analyst.post(`/api/admin/surveys/${sid}/insights`, { source: 'rules' });
    assert.equal(r.status, 201);
    assert.equal(r.body.source, 'rules');
    assert.ok(r.body.recommendations.length > 0);
    for (const rec of r.body.recommendations) {
      assert.ok(rec.evidence.length > 0, 'كل توصية لها دليل');
      assert.ok(['high', 'medium', 'low'].includes(rec.priority));
    }
    const llm = await owner.post(`/api/admin/surveys/${sid}/insights`, { source: 'llm' });
    assert.equal(llm.status, 403, 'التحليل الخارجي معطّل حتى الموافقة');
    const llmAnalyst = await analyst.post(`/api/admin/surveys/${sid}/insights`, { source: 'llm' });
    assert.equal(llmAnalyst.status, 403);
    const en = await owner.patch('/api/admin/settings', { ai_external_enabled: true });
    assert.equal(en.status, 400, 'التفعيل يتطلب موافقة صريحة');
  });

  await t.test('صلاحيات المحلل: أسماء مخفية، لا تصدير ولا تعديل', async () => {
    const list = (await analyst.get(`/api/admin/surveys/${sid}/responses`)).body;
    assert.equal(list.identity_visible, false);
    for (const it of list.items) { assert.equal(it.employee_number ?? null, null); assert.match(it.display_name, /^مشارك /); }
    assert.equal((await analyst.get(`/api/admin/surveys/${sid}/responses?q=EMP1008`)).body.total, 0, 'لا بحث بالهوية');
    const d = (await analyst.get('/api/admin/responses/' + list.items[0].id)).body;
    assert.equal(d.employee_number ?? null, null);
    assert.equal(d.job_title ?? null, null);
    assert.equal((await analyst.get(`/api/admin/surveys/${sid}/export.xlsx`)).status, 403);
    assert.equal((await analyst.post('/api/admin/surveys', {})).status, 403);
    assert.equal((await analyst.get('/api/admin/employees')).status, 403);
    assert.equal((await analyst.get('/api/admin/logs')).status, 403);
    assert.equal((await analyst.patch('/api/admin/responses/' + list.items[0].id, { review_status: 'reviewed' })).status, 403);
  });

  await t.test('صلاحيات المدير: لا إدارة للمستخدمين أو الإعدادات', async () => {
    assert.equal((await manager.get('/api/admin/admins')).status, 403);
    assert.equal((await manager.get('/api/admin/settings')).status, 403);
    assert.equal((await manager.post('/api/admin/backups', {})).status, 403);
    assert.equal((await manager.get('/api/admin/logs')).status, 200);
  });

  await t.test('حماية CSRF على عمليات التعديل', async () => {
    const r = await owner.patch(`/api/admin/surveys/${sid}`, { title: 'x' }, { headers: { 'x-csrf-token': 'forged' } });
    assert.equal(r.status, 403);
    assert.notEqual((await db.prepare('SELECT title FROM surveys WHERE id = ?').get(sid)).title, 'x');
  });

  await t.test('إغلاق الاستبيان يمنع الإرسال، والنسخة الجديدة تحتفظ بالنتائج القديمة', async () => {
    const emp = await employeeLogin(srv.base, 'EMP1015', 'DEMO1015');
    const form = (await emp.get('/api/employee/form')).body;
    assert.equal((await owner.patch(`/api/admin/surveys/${sid}`, { status: 'closed' })).status, 200);
    const r = await emp.post('/api/employee/submit', { answers: buildAnswers(form) });
    assert.equal(r.status, 403);
    const v = await owner.post('/api/admin/surveys', { clone_from: sid });
    assert.equal(v.status, 201);
    assert.equal(v.body.version, 2);
    const old = (await owner.get(`/api/admin/surveys/${sid}/analytics`)).body;
    assert.equal(old.totals.responses, a.totals.responses);
    const fresh = (await owner.get(`/api/admin/surveys/${v.body.id}/analytics`)).body;
    assert.equal(fresh.totals.responses, 0);
    const logs = (await owner.get('/api/admin/logs?action=survey_closed')).body;
    assert.ok(logs.total >= 1);
  });

  await t.test('إدارة الأسئلة: إضافة وتعديل وحذف على المسودة', async () => {
    const draft = (await db.prepare("SELECT id FROM surveys WHERE status = 'draft' ORDER BY id DESC").get()).id;
    const st = (await owner.get(`/api/admin/surveys/${draft}/structure`)).body;
    const sec = st.sections[1];
    const add = await owner.post(`/api/admin/sections/${sec.id}/questions`, { text: 'سؤال جديد للاختبار', type: 'single', options: [{ label: 'نعم' }, { label: 'لا' }], is_required: true });
    assert.equal(add.status, 201, add.text);
    const st2 = (await owner.get(`/api/admin/surveys/${draft}/structure`)).body;
    const q = st2.sections[1].questions.find((x) => x.text === 'سؤال جديد للاختبار');
    assert.equal(q.options.length, 2);
    assert.equal((await owner.patch('/api/admin/questions/' + q.id, { is_required: false })).status, 200);
    assert.equal((await owner.del('/api/admin/questions/' + q.id)).status, 200);
    const bad = await owner.post(`/api/admin/sections/${sec.id}/questions`, { text: '', type: 'rating' });
    assert.equal(bad.status, 400);
  });
});
