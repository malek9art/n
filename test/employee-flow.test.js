'use strict';
/* الاختبارات 1–3 و10: إرسال حقيقي، الحفظ في القاعدة، منع التكرار، وعزل الموظف عن اللوحة. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, employeeLogin, buildAnswers } = require('./helpers');

test('مسار الموظف الكامل', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());

  await t.test('صفحة الاستبيان العامة متاحة ونص الخصوصية صادق (سري وليس مجهولاً)', async () => {
    const r = await client(srv.base).get('/api/employee/survey');
    assert.equal(r.status, 200);
    assert.equal(r.body.available, true);
    assert.ok(r.body.survey.question_count > 50);
    assert.doesNotMatch(JSON.stringify(r.body.privacy), /مجهول(ة)? الهوية تماماً/);
  });

  await t.test('رمز دخول خاطئ يُرفض برسالة عامة', async () => {
    const c = await employeeLogin(srv.base, 'EMP1003', 'WRONG123');
    assert.equal(c.verify.status, 401);
    const c2 = await employeeLogin(srv.base, 'NOPE999', 'WRONG123');
    assert.equal(c2.verify.status, 401);
    assert.equal(c.verify.body.error, c2.verify.body.error, 'لا يكشف وجود الرقم الوظيفي');
  });

  const emp = await employeeLogin(srv.base, 'EMP1003', 'DEMO1003');
  let form;

  await t.test('تحقق صحيح وتحميل النموذج دون إجابات الآخرين', async () => {
    assert.equal(emp.verify.status, 200);
    assert.equal(emp.verify.body.already_submitted, false);
    const r = await emp.get('/api/employee/form');
    assert.equal(r.status, 200);
    form = r.body;
    assert.equal(form.sections.length, 9);
    const meId = (await srv.db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1003'").get()).id;
    assert.ok(!form.colleagues.some((c) => c.id === meId), 'لا يستطيع ترشيح نفسه');
    const s = JSON.stringify(form);
    assert.doesNotMatch(s, /review_note|value_text|answers"/, 'لا تظهر أي إجابات مخزنة');
  });

  await t.test('رفض الإرسال بدون رمز CSRF', async () => {
    const r = await emp.post('/api/employee/submit', { answers: buildAnswers(form) }, { headers: { 'x-csrf-token': 'bad' } });
    assert.equal(r.status, 403);
  });

  await t.test('التحقق من الحقول الإلزامية على الخادم', async () => {
    const answers = buildAnswers(form, { js_overall: undefined, food_choice: 'other', food_choice_other: undefined });
    const r = await emp.post('/api/employee/submit', { answers });
    assert.equal(r.status, 422);
    assert.ok(r.body.fields.js_overall);
    assert.ok(r.body.fields.food_choice_other, 'خيار «أخرى» يتطلب توضيحاً');
  });

  await t.test('رفض قيم غير صالحة (تقييم خارج النطاق، خيار غير موجود)', async () => {
    const r = await emp.post('/api/employee/submit', { answers: buildAnswers(form, { js_overall: 9, food_choice: 'pizza' }) });
    assert.equal(r.status, 422);
  });

  const answers = buildAnswers(form, { js_overall: 1, food_choice: 'kitchen', gen_notes: '<script>alert(1)</script> ملاحظة اختبار' });

  let savedCookie;
  await t.test('إرسال حقيقي يُحفظ في قاعدة البيانات', async () => {
    const before = (await srv.db.prepare('SELECT COUNT(*) c FROM survey_responses').get()).c;
    savedCookie = { ...emp.jar };
    const r = await emp.post('/api/employee/submit', { answers });
    assert.equal(r.status, 201, r.text);
    assert.match(r.body.reference, /^[0-9A-F]{6}$/);
    assert.equal((await srv.db.prepare('SELECT COUNT(*) c FROM survey_responses').get()).c, before + 1);
    const resp = (await srv.db.prepare("SELECT r.* FROM survey_responses r JOIN employees e ON e.id = r.employee_id WHERE e.employee_number = 'EMP1003'").get());
    assert.ok(resp);
    const overall = (await srv.db.prepare("SELECT a.value_number FROM response_answers a JOIN survey_questions q ON q.id = a.question_id WHERE a.response_id = ? AND q.key = 'js_overall'").get(resp.id));
    assert.equal(overall.value_number, 1);
    const note = (await srv.db.prepare("SELECT a.value_text FROM response_answers a JOIN survey_questions q ON q.id = a.question_id WHERE a.response_id = ? AND q.key = 'gen_notes'").get(resp.id));
    assert.equal(note.value_text, '<script>alert(1)</script> ملاحظة اختبار', 'النص يُخزَّن كما هو ويُعرض كنص فقط (textContent)');
  });

  await t.test('منع الإرسال المكرر', async () => {
    // الجلسة تُنهى بعد الإرسال
    assert.equal((await emp.post('/api/employee/submit', { answers })).status, 401);
    // إعادة استخدام الجلسة القديمة (هجوم إعادة الإرسال) تُرفض كتكرار
    Object.assign(emp.jar, savedCookie);
    const r = await emp.post('/api/employee/submit', { answers });
    assert.equal(r.status, 409);
    const again = await employeeLogin(srv.base, 'EMP1003', 'DEMO1003');
    assert.equal(again.verify.body.already_submitted, true);
    const r2 = await again.post('/api/employee/submit', { answers });
    assert.equal(r2.status, 409);
    const n = (await srv.db.prepare("SELECT COUNT(*) c FROM survey_participations p JOIN employees e ON e.id = p.employee_id WHERE e.employee_number = 'EMP1003'").get()).c;
    assert.equal(n, 1);
  });

  await t.test('جلسة الموظف لا تفتح لوحة التحكم ولا بياناتها', async () => {
    for (const p of ['/api/admin/surveys', '/api/admin/surveys/1/analytics', '/api/admin/surveys/1/responses', '/api/admin/surveys/1/export.xlsx', '/api/admin/employees']) {
      const r = await emp.get(p);
      assert.equal(r.status, 401, p);
    }
    const anon = client(srv.base);
    assert.equal((await anon.get('/api/admin/surveys/1/report')).status, 401);
    // الرابط الأساسي (/) مجرد واجهة تسجيل دخول بلا بيانات، و/admin يُحوَّل إليه
    const html = await anon.get('/');
    assert.equal(html.status, 200);
    assert.match(html.text, /admin\.js/);
    assert.doesNotMatch(html.text, /EMP10\d\d/);
    const old = await anon.get('/admin');
    assert.equal(old.status, 301);
    assert.equal(old.headers.get('location'), '/');
    // صفحة الاستبيان على رابط مستقل
    const sv = await anon.get('/survey');
    assert.equal(sv.status, 200);
    assert.match(sv.text, /survey\.js/);
  });

  await t.test('رفض الطلبات غير JSON', async () => {
    const r = await fetch(srv.base + '/api/employee/verify', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'employee_number=EMP1004' });
    assert.equal(r.status, 415);
  });
});
