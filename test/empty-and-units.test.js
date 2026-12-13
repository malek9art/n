'use strict';
/* الاختبار 12: الحالات الفارغة والأخطاء، إضافة إلى اختبارات وحدة للمكتبات. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, adminLogin, PASSWORD } = require('./helpers');
const { hashPassword, verifyPassword, passwordProblems, signToken, verifyToken } = require('../server/lib/security');
const { detectThemes, normalizeArabic } = require('../server/lib/textThemes');
const { createSurveyFromTemplate } = require('../server/db');
const { buildInsights } = require('../server/lib/insights');
const { computeAnalytics } = require('../server/lib/analytics');

test('قاعدة بيانات فارغة', async (t) => {
  const srv = await startServer({ seed: false });
  t.after(() => srv.close());

  await t.test('لا يوجد استبيان: رسالة واضحة للموظف', async () => {
    const r = await client(srv.base).get('/api/employee/survey');
    assert.equal(r.status, 200);
    assert.equal(r.body.available, false);
    assert.equal(r.body.state, 'none');
    const v = await client(srv.base).post('/api/employee/verify', { employee_number: 'X1', access_code: 'ABCD1234' });
    assert.equal(v.status, 403);
  });

  (await srv.db.prepare("INSERT INTO admin_users (username, full_name, password_hash, role) VALUES ('owner', 'مالك', ?, 'owner')").run(hashPassword(PASSWORD)));
  const owner = await adminLogin(srv.base, 'owner');

  await t.test('لوحة بلا استبيانات', async () => {
    const r = await owner.get('/api/admin/surveys');
    assert.deepEqual(r.body.items, []);
    assert.equal((await owner.get('/api/admin/surveys/999/analytics')).status, 404);
  });

  await t.test('استبيان بلا إجابات: تحليلات صفرية وتوصيات تصرّح بعدم كفاية البيانات', async () => {
    const id = (await createSurveyFromTemplate(srv.db, { status: 'open', title: 'فارغ' }));
    const a = (await owner.get(`/api/admin/surveys/${id}/analytics`)).body;
    assert.equal(a.totals.responses, 0);
    assert.equal(a.totals.participation_rate, 0);
    assert.equal(a.food.choices.n, 0);
    const ins = (await owner.post(`/api/admin/surveys/${id}/insights`, { source: 'rules' })).body;
    assert.equal(ins.data_sufficiency.level, 'insufficient');
    assert.equal(ins.recommendations.length, 0, 'لا توصيات مخترعة بلا بيانات');
    const x = await owner.get(`/api/admin/surveys/${id}/export.xlsx`, { raw: true });
    assert.equal(x.status, 200);
    const rep = await owner.get(`/api/admin/surveys/${id}/report`);
    assert.equal(rep.status, 200);
    const list = (await owner.get(`/api/admin/surveys/${id}/responses`)).body;
    assert.equal(list.total, 0);
  });

  await t.test('أخطاء الإدخال والمسارات غير الموجودة', async () => {
    assert.equal((await owner.get('/api/admin/responses/123456')).status, 404);
    assert.equal((await owner.post('/api/admin/employees', { employee_number: '', full_name: '' })).status, 400);
    assert.equal((await owner.post('/api/admin/admins', { username: 'weak', full_name: 'ضعيف', role: 'analyst', password: '123' })).status, 400);
    const nf = await client(srv.base).get('/api/does-not-exist');
    assert.equal(nf.status, 404);
    const page = await client(srv.base).get('/no-such-page');
    assert.equal(page.status, 404);
  });

  await t.test('استيراد موظفين CSV مع رموز دخول', async () => {
    const r = await owner.post('/api/admin/employees/import', { csv: 'employee_number,full_name,job_title,department\nT100,موظف أول,صراف,الفرع الرئيسي\nT101,موظف ثان,محاسب,قسم المحاسبة\n,بلا رقم,,' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.created, 2);
    assert.equal(r.body.new_codes.length, 2);
    assert.ok(r.body.errors.length >= 1);
    const v = await client(srv.base).post('/api/employee/verify', { employee_number: 'T100', access_code: r.body.new_codes.find((c) => c.employee_number === 'T100').access_code });
    assert.equal(v.status, 200);
  });

  await t.test('قفل الحساب بعد محاولات فاشلة متكررة', async () => {
    (await srv.db.prepare("INSERT INTO admin_users (username, full_name, password_hash, role) VALUES ('locky', 'اختبار', ?, 'analyst')").run(hashPassword(PASSWORD)));
    for (let i = 0; i < 5; i++) await client(srv.base).post('/api/admin/login', { username: 'locky', password: 'wrong-pass-9' });
    const r = await client(srv.base).post('/api/admin/login', { username: 'locky', password: PASSWORD });
    assert.notEqual(r.status, 200, 'الحساب مقفل مؤقتاً حتى مع كلمة المرور الصحيحة');
  });
});

test('وحدات: الأمان', () => {
  const h = hashPassword('Strong-Pass-123');
  assert.ok(verifyPassword('Strong-Pass-123', h));
  assert.ok(!verifyPassword('strong-pass-123', h));
  assert.notEqual(hashPassword('Strong-Pass-123'), h, 'ملح عشوائي');
  assert.ok(passwordProblems('short').length > 0);
  assert.equal(passwordProblems('LongEnough123').length, 0);
  const tok = signToken({ a: 1, exp: Date.now() + 1000 }, 's'.repeat(40));
  assert.equal(verifyToken(tok, 's'.repeat(40)).a, 1);
  assert.equal(verifyToken(tok, 'x'.repeat(40)), null);
  assert.equal(verifyToken(tok.slice(0, -2) + 'aa', 's'.repeat(40)), null);
  assert.equal(verifyToken(signToken({ exp: Date.now() - 1 }, 's'.repeat(40)), 's'.repeat(40)), null);
});

test('وحدات: تصنيف النصوص العربية', () => {
  const keys = (t) => detectThemes(t).map((x) => x.key || x);
  assert.ok(keys('الراتب لا يكفي مع غلاء المعيشة').includes('salary'));
  assert.ok(keys('بطء النظام عند ارسال الحوالات').includes('tech'));
  assert.ok(!keys('توجد مشاكل في التنسيق').includes('food'), '«مشاكل» لا تعني «أكل»');
  assert.ok(!keys('أتكلم بصراحة').includes('workplace'), '«صراحة» لا تعني «راحة»');
  assert.equal(normalizeArabic('أإآ ة ى'), normalizeArabic('ااا ه ي'));
});

test('وحدات: التوصيات لا تُنتج بلا بيانات', async () => {
  const { openDatabase } = require('../server/db');
  const db = (await openDatabase(':memory:'));
  const id = (await createSurveyFromTemplate(db, { status: 'open', title: 't' }));
  const ins = buildInsights((await computeAnalytics(db, id)));
  assert.equal(ins.data_sufficiency.level, 'insufficient');
  assert.equal(ins.recommendations.length, 0);
  assert.ok(ins.executive_summary.some((s) => /غير كاف/.test(s)));
  db.close();
});

test('حدود الشهر للإحصاءات بتوقيت عدن لا بتوقيت الخادم', () => {
  const { monthWindows } = require('../server/lib/customers');
  // 22:00 UTC في 31 ديسمبر = 01:00 فجر 1 يناير في عدن → الشهر الحالي يناير
  const a = monthWindows('Asia/Aden', new Date('2026-12-31T22:00:00Z'));
  assert.equal(a.thisStart, '2026-12-31T21:00:00.000Z');
  assert.equal(a.prevStart, '2026-11-30T21:00:00.000Z');
  assert.equal(a.prevEnd, '2026-11-30T22:00:00.000Z');
  // نهاية مارس: «نفس الفترة من الشهر الماضي» لا تتجاوز نهاية فبراير
  const b = monthWindows('Asia/Aden', new Date('2026-03-31T10:00:00Z'));
  assert.equal(b.prevEnd, b.thisStart);
});
