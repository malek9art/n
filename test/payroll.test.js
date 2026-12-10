'use strict';
/* مسيّر الرواتب: الاحتساب من العقد والحضور والسلف، التعديل بملاحظة، الاعتماد والقفل، إعادة الفتح، والتصدير. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin } = require('./helpers');
const P = require('../server/lib/payroll');

test('مسيّر الرواتب: دوال الحساب', () => {
  const range = P.periodRange('2026-02');
  assert.deepEqual([range.from, range.to, range.days], ['2026-02-01', '2026-02-28', 28]);
  const c = { id: 1, status: 'active', basic_salary: 100000, allowances: JSON.stringify([{ name: 'نقل', amount: 12000 }]), start_date: '2026-02-15', end_date: null };
  const g = P.grossOf(c, range);
  assert.equal(g.paid_days, 14);
  assert.equal(g.gross, P.r2(112000 * 14 / 28));
  assert.equal(P.grossOf({ ...c, start_date: '2025-01-01' }, range).gross, 112000);
  assert.equal(P.pickContract([{ ...c, end_date: '2026-01-31' }], range), null, 'عقد انتهى قبل الشهر');
  const adv = P.suggestAdvances([{ id: 7, reference: 'R', data: { amount: 50000, installments: 3 } }], { 7: 40000 });
  assert.equal(adv[0].due, 10000, 'لا يتجاوز المتبقي');
  assert.deepEqual(P.allocateAdvances([{ request_id: 1, remaining: 5000 }, { request_id: 2, remaining: 8000 }], 9000).map((a) => a.amount), [5000, 4000]);
  assert.equal(P.finalize({ gross: 1000, late_deduction: 50, absence_deduction: 100, attendance_override: null, advance_suggested: 200, advance_override: null, bonus: 30, other_deduction: 10 }).net, 670);
  assert.equal(P.finalize({ gross: 1000, late_deduction: 50, absence_deduction: 100, attendance_override: 0, advance_suggested: 200, advance_override: 0, bonus: 0, other_deduction: 0 }).net, 1000);
});

test('مسيّر الرواتب', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const owner = await adminLogin(srv.base, 'owner');
  const manager = await adminLogin(srv.base, 'manager');
  const hr = await adminLogin(srv.base, 'hrofficer');
  const analyst = await adminLogin(srv.base, 'analyst');
  const list0 = (await manager.get('/api/admin/hr/payroll/runs')).body;
  const current = list0.current_period;
  const y = Number(current.slice(0, 4)); const m = Number(current.slice(5, 7));
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const advReq = await srv.db.prepare("SELECT id, employee_id FROM hr_requests WHERE type = 'advance'").get();
  let runId; let advLine;

  await t.test('الصلاحيات: الرواتب لنطاق الرواتب فقط', async () => {
    for (const c of [hr, analyst]) {
      assert.equal((await c.get('/api/admin/hr/payroll/runs')).status, 403);
      assert.equal((await c.post('/api/admin/hr/payroll/runs', { period: prev })).status, 403);
    }
    assert.equal((await manager.post('/api/admin/hr/payroll/runs', { period: next })).status, 400, 'شهر لم يبدأ');
    assert.equal((await manager.post('/api/admin/hr/payroll/runs', { period: '2026-13' })).status, 400);
  });

  await t.test('إنشاء مسيّر الشهر السابق من العقود والحضور', async () => {
    // اعتماد طلب السلفة التجريبي (50,000 على 5 أقساط)
    assert.equal((await hr.post(`/api/admin/hr/requests/${advReq.id}/status`, { status: 'approved', note: 'موافق' })).status, 200);
    const r = await manager.post('/api/admin/hr/payroll/runs', { period: prev, notes: 'رواتب الشهر' });
    assert.equal(r.status, 201, r.text);
    assert.ok(r.body.employees >= 3);
    runId = r.body.id;
    assert.equal((await manager.post('/api/admin/hr/payroll/runs', { period: prev })).status, 400, 'مسيّر واحد للشهر');
    const d = (await manager.get('/api/admin/hr/payroll/runs/' + runId)).body;
    assert.equal(d.run.status, 'draft');
    const full = d.lines.find((l) => l.monthly_basic === 180000);
    assert.equal(full.gross, 200000, 'الأساسي + بدل المواصلات لشهر كامل');
    for (const l of d.lines) {
      assert.equal(l.net, P.r2(l.gross + l.bonus - l.attendance_deduction - l.advance_deduction - l.other_deduction));
      assert.equal(l.attendance_deduction, P.r2(l.late_deduction + l.absence_deduction));
    }
    advLine = d.lines.find((l) => l.employee_id === advReq.employee_id);
    assert.equal(advLine.advance_suggested, 10000, 'قسط شهري = 50,000 / 5');
    assert.equal(advLine.advances[0].amount, 10000);
    assert.ok(!d.lines.some((l) => l.monthly_basic === 0), 'لا أسطر بلا راتب (المسودات مستبعدة)');
    assert.ok(d.totals.length === 1 && d.totals[0].currency === 'YER');
  });

  await t.test('التعديل اليدوي يتطلب ملاحظة، والسلفة لا تتجاوز المتبقي', async () => {
    const u = `/api/admin/hr/payroll/lines/${advLine.id}`;
    assert.equal((await manager.patch(u, { bonus: 5000 })).status, 400, 'بلا ملاحظة');
    assert.equal((await manager.patch(u, { advance_override: 60000, note: 'x' })).status, 400, 'أكبر من السلفة');
    assert.equal((await manager.patch(u, { bonus: -5, note: 'x' })).status, 400);
    const r = await manager.patch(u, { bonus: 5000, advance_override: 20000, attendance_override: 0, note: 'مكافأة أداء وقسطان' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.line.advance_deduction, 20000);
    assert.equal(r.body.line.attendance_deduction, 0);
    assert.equal(r.body.line.net, P.r2(r.body.line.gross + 5000 - 20000));
    // إعادة الاحتساب تحتفظ بالتعديلات اليدوية
    const re = await manager.post(`/api/admin/hr/payroll/runs/${runId}/recalculate`);
    assert.equal(re.status, 200);
    const again = re.body.lines.find((l) => l.id === advLine.id);
    assert.equal(again.bonus, 5000);
    assert.equal(again.advance_deduction, 20000);
    assert.equal(again.note, 'مكافأة أداء وقسطان');
  });

  await t.test('الاعتماد يقفل المسيّر ويتيح التصدير لنظام المحاسبة', async () => {
    assert.equal((await manager.get(`/api/admin/hr/payroll/runs/${runId}/export.csv`, { raw: true })).status, 400, 'لا تصدير قبل الاعتماد');
    const a = await manager.post(`/api/admin/hr/payroll/runs/${runId}/approve`);
    assert.equal(a.status, 200, a.text);
    assert.equal(a.body.run.status, 'approved');
    assert.equal((await manager.patch(`/api/admin/hr/payroll/lines/${advLine.id}`, { bonus: 1, note: 'x' })).status, 400, 'مقفل');
    assert.equal((await manager.post(`/api/admin/hr/payroll/runs/${runId}/recalculate`)).status, 400);
    assert.equal((await manager.del(`/api/admin/hr/payroll/runs/${runId}`)).status, 400);
    const csv = await manager.get(`/api/admin/hr/payroll/runs/${runId}/export.csv`, { raw: true });
    assert.equal(csv.status, 200);
    const buf = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM ليقرأه Excel بالعربية');
    const text = buf.subarray(3).toString('utf8');
    assert.ok(text.startsWith('"الرقم الوظيفي"'));
    assert.match(text, /صافي الراتب/);
    assert.equal(text.trim().split('\r\n').length, 1 + a.body.lines.length);
    const x = await manager.get(`/api/admin/hr/payroll/runs/${runId}/export.xlsx`, { raw: true });
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    const logs = await srv.db.prepare("SELECT COUNT(*) c FROM admin_activity_logs WHERE action = 'payroll_exported'").get();
    assert.equal(Number(logs.c), 2);
  });

  await t.test('الشهر التالي يخصم القسط من المتبقي فقط', async () => {
    const r = await owner.post('/api/admin/hr/payroll/runs', { period: current });
    assert.equal(r.status, 201, r.text);
    const d = (await owner.get('/api/admin/hr/payroll/runs/' + r.body.id)).body;
    const l = d.lines.find((x) => x.employee_id === advReq.employee_id);
    assert.equal(l.advances[0].remaining_before, 30000, '50,000 - 20,000 خُصمت في الشهر السابق');
    assert.equal(l.advance_suggested, 10000);
    // إعادة فتح الشهر السابق: تتطلب سبباً، وممنوعة إن وُجد شهر لاحق معتمد
    assert.equal((await owner.post(`/api/admin/hr/payroll/runs/${runId}/reopen`, {})).status, 400);
    const re = await owner.post(`/api/admin/hr/payroll/runs/${runId}/reopen`, { reason: 'تصحيح خصم' });
    assert.equal(re.status, 200);
    assert.equal(re.body.run.status, 'draft');
    assert.equal((await owner.post(`/api/admin/hr/payroll/runs/${r.body.id}/approve`)).status, 400, 'اعتمد الشهر الأقدم أولاً');
    assert.equal((await owner.del(`/api/admin/hr/payroll/runs/${r.body.id}`)).status, 200);
    const list = (await owner.get('/api/admin/hr/payroll/runs')).body.items;
    assert.equal(list.length, 1);
    assert.ok(list[0].totals[0].net > 0);
  });
});
