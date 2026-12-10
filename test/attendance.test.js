'use strict';
/* الدوام والحضور: الورديات، الجدول والنشر، الإجازات الرسمية، شاشة الفرع ورمز QR، التسجيل والتقارير. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');
const A = require('../server/lib/attendance');

async function portalLogin(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  if (r.status === 200) c.setCsrf(r.body.csrf);
  return c;
}

test('الدوام والحضور', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const owner = await adminLogin(srv.base, 'owner');
  const hr = await adminLogin(srv.base, 'hrofficer');
  const clerk = await adminLogin(srv.base, 'clerk');
  const emp = (await srv.db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1001'").get()).id;
  const meta = (await hr.get('/api/admin/hr/attendance/meta')).body;
  const today = meta.today;
  const thisWeek = A.weekStart(today, 6);
  const week = A.addDays(thisWeek, 14); // أسبوع خالٍ في البيانات التجريبية
  let morning; let friday;

  await t.test('الورديات الافتراضية وصلاحيات التعديل', async () => {
    assert.equal(meta.settings.grace_minutes, 10);
    assert.equal(meta.settings.week_start, 6);
    morning = meta.shifts.find((s) => s.start_time === '08:00' && s.end_time === '16:00');
    friday = meta.shifts.find((s) => s.id === meta.settings.friday_shift_id);
    assert.ok(morning && friday, 'وردية صباحية ونصف دوام الجمعة');
    assert.equal(friday.minutes, 240);
    assert.equal((await clerk.get('/api/admin/hr/attendance/meta')).status, 403);
    const r = await hr.post('/api/admin/hr/shifts', { name: 'ليلية', start_time: '22:00', end_time: '06:00', color: 'navy' });
    assert.equal(r.status, 201);
    const again = (await hr.get('/api/admin/hr/attendance/meta')).body.shifts.find((s) => s.id === r.body.id);
    assert.equal(again.overnight, true);
    assert.equal(again.minutes, 480);
    assert.equal((await hr.post('/api/admin/hr/shifts', { name: 'خطأ', start_time: '25:00', end_time: '06:00' })).status, 400);
    assert.equal((await hr.patch('/api/admin/hr/attendance/settings', { grace_minutes: 15 })).status, 200);
    assert.equal((await hr.get('/api/admin/hr/attendance/meta')).body.settings.grace_minutes, 15);
    await hr.patch('/api/admin/hr/attendance/settings', { grace_minutes: 10 });
  });

  await t.test('جدول الأسبوع: تعبئة ونسخ ونشر يُشعر الموظفين', async () => {
    const entries = [];
    for (let i = 0; i < 7; i++) {
      const d = A.addDays(week, i);
      entries.push({ employee_id: emp, date: d, value: A.dow(d) === 5 ? friday.id : morning.id });
    }
    assert.equal((await hr.put('/api/admin/hr/schedule', { entries })).status, 200);
    const s = (await hr.get('/api/admin/hr/schedule?week=' + week)).body;
    assert.equal(s.week_start, week);
    assert.equal(s.days[0].name, 'السبت');
    assert.equal(s.entries.filter((e) => e.employee_id === emp).length, 7);
    assert.equal(s.published, null);

    // قبل النشر لا يرى الموظف شيئاً
    const p = await portalLogin(srv.base, 'EMP1001', PASSWORD);
    assert.equal((await p.get('/api/portal/attendance/schedule?week=' + week)).body.days.filter((d) => d.shift).length, 0);
    assert.equal((await p.get('/api/portal/attendance/schedule')).body.published, true, 'الأسبوع الحالي منشور في البيانات التجريبية');

    const pub = await hr.post('/api/admin/hr/schedule/publish', { week });
    assert.equal(pub.status, 200);
    assert.ok(pub.body.notified >= 1);
    const mine = (await p.get('/api/portal/attendance/schedule?week=' + week)).body;
    assert.equal(mine.published, true);
    assert.equal(mine.days.filter((d) => d.shift).length, 7);
    assert.ok(mine.days.find((d) => A.dow(d.date) === 5).shift.end_time === '12:00');
    const n = (await p.get('/api/portal/notifications')).body.items[0];
    assert.equal(n.link, '#/attendance');

    const cp = await hr.post('/api/admin/hr/schedule/copy', { from_week: week, to_week: A.addDays(week, 7) });
    assert.equal(cp.status, 200);
    assert.ok(cp.body.copied >= 7);
    assert.equal((await clerk.put('/api/admin/hr/schedule', { entries })).status, 403);
  });

  await t.test('الإجازات الرسمية', async () => {
    const r = await hr.post('/api/admin/hr/holidays', { name: 'عيد الأضحى', start_date: A.addDays(week, 8), end_date: A.addDays(week, 10), notify: true });
    assert.equal(r.status, 201);
    assert.ok(r.body.notified >= 1);
    const s = (await hr.get('/api/admin/hr/schedule?week=' + A.addDays(week, 7))).body;
    assert.equal(s.days[1].holiday, 'عيد الأضحى');
    assert.equal((await hr.post('/api/admin/hr/holidays', { name: 'x', start_date: '2026-05-10', end_date: '2026-05-01' })).status, 400);
  });

  await t.test('شاشة الفرع: مفتاح سري ورمز متغير', async () => {
    const p = await portalLogin(srv.base, 'EMP1001', PASSWORD);
    await srv.db.prepare('DELETE FROM hr_attendance WHERE employee_id = ?').run(emp); // بداية نظيفة بغض النظر عن وقت التشغيل
    await hr.del('/api/admin/hr/attendance/kiosk');
    assert.match((await p.post('/api/portal/attendance/punch', { code: '123456' })).body.error, /لم تُفعَّل/, 'قبل تفعيل الشاشة');
    const k = await hr.post('/api/admin/hr/attendance/kiosk', {});
    assert.equal(k.status, 200);
    assert.ok(k.body.path.startsWith('/attendance-screen#k='));
    const kiosk = client(srv.base);
    assert.equal((await kiosk.get('/api/kiosk/qr')).status, 403);
    const q = await kiosk.get('/api/kiosk/qr', { headers: { 'x-kiosk-key': k.body.key } });
    assert.equal(q.status, 200);
    assert.match(q.body.svg, /^<svg/);
    assert.match(q.body.code, /^\d{6}$/);

    assert.equal((await p.post('/api/portal/attendance/punch', { code: '000000' === q.body.code ? '111111' : '000000' })).status, 400);
    const r1 = await p.post('/api/portal/attendance/punch', { code: q.body.code });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.action, 'in');
    assert.equal((await p.post('/api/portal/attendance/punch', { code: q.body.code })).status, 409, 'لا انصراف فوري بعد الحضور');
    const t1 = (await p.get('/api/portal/attendance/today')).body;
    assert.ok(t1.today.check_in);

    // الرمز الطويل في رابط QR
    const secret = A.kioskSecret(srv.config.secret, A.hashKey(k.body.key));
    const token = A.currentQr(secret, 30).token;
    await srv.db.prepare('UPDATE hr_attendance SET check_in = ? WHERE employee_id = ?').run(new Date(Date.now() - 3 * 3600000).toISOString(), emp);
    const r2 = await p.post('/api/portal/attendance/punch', { token });
    assert.equal(r2.body.action, 'out');
    assert.equal((await p.post('/api/portal/attendance/punch', { token })).status, 409, 'اليوم مكتمل');

    // إلغاء الرابط يوقف الشاشة
    await hr.del('/api/admin/hr/attendance/kiosk');
    assert.equal((await kiosk.get('/api/kiosk/qr', { headers: { 'x-kiosk-key': k.body.key } })).status, 403);
  });

  await t.test('لوحة اليوم، التصحيح اليدوي، والتقرير مع الخصم لمن يملك الرواتب', async () => {
    const day = (await hr.get('/api/admin/hr/attendance/day?date=' + today)).body;
    assert.ok(day.rows.find((r) => r.employee.id === emp));
    // يوم سابق في الأسبوع (إن وجد) بلا حضور = غياب
    assert.equal((await hr.patch('/api/admin/hr/attendance', { employee_id: emp, date: today, check_in: '08:25', check_out: '16:00' })).status, 400, 'السبب مطلوب');
    assert.equal((await hr.patch('/api/admin/hr/attendance', { employee_id: emp, date: today, check_in: '08:25', check_out: '16:00', note: 'نسي التسجيل' })).status, 200);
    const d2 = (await hr.get('/api/admin/hr/attendance/day?date=' + today)).body.rows.find((r) => r.employee.id === emp);
    assert.equal(d2.edited, true);
    if (A.dow(today) !== 5) assert.equal(d2.late_minutes, 25);

    const rep = (await hr.get('/api/admin/hr/attendance/report?month=' + today.slice(0, 7) + '&employee=' + emp)).body;
    assert.equal(rep.salary_visible, false);
    assert.ok(!('total' in (rep.rows[0].summary.deduction || {})) || rep.rows[0].summary.deduction.total == null);
    const full = (await owner.get('/api/admin/hr/attendance/report?month=' + today.slice(0, 7) + '&employee=' + emp)).body;
    assert.equal(full.salary_visible, true);
    const sum = full.rows[0].summary;
    assert.ok(sum.late_minutes >= 25 || A.dow(today) === 5);
    if (full.rows[0].has_salary) assert.ok(sum.deduction.total > 0);

    // الموظف يرى ملخص الشهر دون مبالغ
    const p = await portalLogin(srv.base, 'EMP1001', PASSWORD);
    const m = (await p.get('/api/portal/attendance/month')).body;
    assert.ok(m.days.length >= 1);
    assert.equal(m.summary.deduction, undefined);
  });
});
