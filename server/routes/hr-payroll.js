'use strict';
/* مسيّر الرواتب: /api/admin/hr/payroll/...
   الاطلاع: view_salaries، الإنشاء والتعديل والاعتماد: manage_salaries.
   المسيّر المعتمد مقفل ولا يُعدَّل إلا بإعادة فتحه (مع سبب يُسجَّل). التصدير للمعتمد فقط. */
const ExcelJS = require('exceljs');
const { now, tx } = require('../db');
const { audit } = require('../lib/audit');
const P = require('../lib/payroll');
const A = require('../lib/attendance');
const C = require('../lib/contracts');
const { buildDays, loadSettings } = require('./hr-attendance');

const parse = (v, d) => { try { return JSON.parse(v); } catch { return d; } };

function lineOut(l) {
  return {
    ...l, allowances: parse(l.allowances, []), attendance: parse(l.attendance, {}), advances: parse(l.advances, []),
    currency_label: C.CURRENCIES[l.currency] || l.currency,
  };
}
function totalsOf(lines) {
  const by = {};
  for (const l of lines) {
    const t = by[l.currency] ||= { currency: l.currency, currency_label: C.CURRENCIES[l.currency] || l.currency, employees: 0, gross: 0, bonus: 0, attendance_deduction: 0, advance_deduction: 0, other_deduction: 0, net: 0 };
    t.employees += 1;
    for (const k of ['gross', 'bonus', 'attendance_deduction', 'advance_deduction', 'other_deduction', 'net']) t[k] = P.r2(t[k] + Number(l[k] || 0));
  }
  return Object.values(by);
}

function registerAdminPayrollRoutes(router, { db, need, wrap, HttpError, bad, str, int }) {
  const money = (v, name) => {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/[,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0 || n > 1e10) throw bad(`${name} غير صالح`);
    return P.r2(n);
  };
  async function getRun(id) {
    const r = await db.prepare(`SELECT r.*, a.full_name AS approved_by_name, c.full_name AS created_by_name FROM hr_payroll_runs r
      LEFT JOIN admin_users a ON a.id = r.approved_by LEFT JOIN admin_users c ON c.id = r.created_by WHERE r.id = ?`).get(int(id, { min: 1, required: true, name: 'المسيّر' }));
    if (!r) throw new HttpError(404, 'المسيّر غير موجود');
    return r;
  }
  const draftOnly = (r) => { if (r.status !== 'draft') throw bad('المسيّر معتمد ومقفل. أعد فتحه أولاً للتعديل.'); };

  /** يحسب/يعيد حساب أسطر مسيّر مسودة، مع الإبقاء على التعديلات اليدوية. */
  async function calculate(run) {
    const range = P.periodRange(run.period);
    const st = await loadSettings(db);
    const today = A.local(new Date(), st.tz).date;
    const attTo = range.to > today ? today : range.to;
    const employees = await db.prepare(`SELECT e.id, e.employee_number, e.full_name, e.job_title, e.is_active, d.name AS department_name FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id ORDER BY d.name, e.full_name`).all();
    const contracts = await db.prepare("SELECT * FROM hr_contracts WHERE status IN ('active','ended','terminated') AND basic_salary IS NOT NULL").all();
    const byEmp = {};
    for (const c of contracts) (byEmp[c.employee_id] ||= []).push(c);
    const eligible = [];
    for (const e of employees) {
      const c = P.pickContract(byEmp[e.id] || [], range);
      if (!c) continue;
      const g = P.grossOf(c, range);
      if (g.paid_days <= 0) continue;
      eligible.push({ e, c, g });
    }
    const ids = eligible.map((x) => x.e.id);
    const days = attTo >= range.from ? await buildDays(db, { from: range.from, to: attTo, employeeIds: ids, st }) : {};
    // السلف المعتمدة وما خُصم منها في مسيّرات معتمدة أخرى
    const advReq = ids.length ? (await db.prepare(`SELECT id, reference, employee_id, data FROM hr_requests WHERE type = 'advance' AND status IN ('approved','completed')
      AND employee_id IN (${ids.map(() => '?').join(',')}) ORDER BY decided_at, id`).all(...ids)) : [];
    const paidBefore = {};
    const prevLines = await db.prepare(`SELECT l.advances FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id WHERE r.status = 'approved' AND r.id != ? AND r.period < ?`).all(run.id, run.period);
    for (const l of prevLines) for (const a of parse(l.advances, [])) paidBefore[a.request_id] = P.r2((paidBefore[a.request_id] || 0) + Number(a.amount));
    const existing = {};
    for (const l of await db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ?').all(run.id)) existing[l.employee_id] = l;

    await tx(db, async (t) => {
      for (const { e, c, g } of eligible) {
        const monthly = g.monthly_basic + g.monthly_allowances;
        const sum = days[e.id] ? A.summarize(days[e.id], { salary: monthly, deductLate: st.deductLate, deductAbsence: st.deductAbsence }) : null;
        const att = sum ? { scheduled: sum.scheduled, present: sum.present, late_days: sum.late_days, late_minutes: sum.late_minutes, early_minutes: sum.early_minutes,
          absent: sum.absent, unpaid_leave: sum.unpaid_leave, leave: sum.leave, holiday: sum.holiday, missing_out: sum.missing_out, to: attTo } : { scheduled: 0, to: attTo };
        const late = sum && sum.deduction ? sum.deduction.late : 0;
        const absence = sum && sum.deduction ? sum.deduction.absence : 0;
        const advList = P.suggestAdvances(advReq.filter((r) => r.employee_id === e.id).map((r) => ({ ...r, data: parse(r.data, {}) })), paidBefore);
        const suggested = P.r2(advList.reduce((s, a) => s + a.due, 0));
        const prev = existing[e.id];
        const keep = prev ? { attendance_override: prev.attendance_override, advance_override: prev.advance_override, bonus: prev.bonus, other_deduction: prev.other_deduction, note: prev.note }
          : { attendance_override: null, advance_override: null, bonus: 0, other_deduction: 0, note: null };
        const line = { gross: g.gross, late_deduction: late, absence_deduction: absence, advance_suggested: suggested, ...keep };
        const fin = P.finalize(line);
        const advances = P.allocateAdvances(advList, fin.advance_deduction);
        const vals = [c.id, e.employee_number, e.full_name, e.department_name || null, c.job_title || e.job_title || null, c.currency || 'YER',
          g.monthly_basic, g.monthly_allowances, JSON.stringify(g.allowances), g.paid_days, g.period_days, g.basic, g.allowances_total, g.gross,
          JSON.stringify(att), late, absence, suggested, JSON.stringify(advances), fin.attendance_deduction, fin.advance_deduction, fin.net, now()];
        if (prev) {
          await t.prepare(`UPDATE hr_payroll_lines SET contract_id = ?, employee_number = ?, full_name = ?, department_name = ?, job_title = ?, currency = ?,
            monthly_basic = ?, monthly_allowances = ?, allowances = ?, paid_days = ?, period_days = ?, basic = ?, allowances_total = ?, gross = ?,
            attendance = ?, late_deduction = ?, absence_deduction = ?, advance_suggested = ?, advances = ?, attendance_deduction = ?, advance_deduction = ?, net = ?, updated_at = ?
            WHERE id = ?`).run(...vals, prev.id);
        } else {
          await t.prepare(`INSERT INTO hr_payroll_lines (contract_id, employee_number, full_name, department_name, job_title, currency,
            monthly_basic, monthly_allowances, allowances, paid_days, period_days, basic, allowances_total, gross,
            attendance, late_deduction, absence_deduction, advance_suggested, advances, attendance_deduction, advance_deduction, net, updated_at, run_id, employee_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...vals, run.id, e.id);
        }
      }
      // من لم يعد مستحقاً (لا عقد ساري في الشهر) يُزال من المسودة
      const keepIds = new Set(ids);
      for (const id of Object.keys(existing).map(Number)) if (!keepIds.has(id)) await t.prepare('DELETE FROM hr_payroll_lines WHERE id = ?').run(existing[id].id);
      await t.prepare('UPDATE hr_payroll_runs SET calculated_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), run.id);
    });
    return eligible.length;
  }

  async function runOut(run) {
    const lines = (await db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? ORDER BY department_name, full_name').all(run.id)).map(lineOut);
    return { run: { ...run, status_label: P.STATUS_LABEL[run.status] }, lines, totals: totalsOf(lines), negative: lines.filter((l) => l.net < 0).length };
  }

  router.get('/hr/payroll/runs', need('view_salaries'), wrap(async (req, res) => {
    const runs = await db.prepare(`SELECT r.*, a.full_name AS approved_by_name FROM hr_payroll_runs r LEFT JOIN admin_users a ON a.id = r.approved_by ORDER BY r.period DESC`).all();
    const lines = await db.prepare('SELECT run_id, currency, gross, bonus, attendance_deduction, advance_deduction, other_deduction, net FROM hr_payroll_lines').all();
    const by = {};
    for (const l of lines) (by[l.run_id] ||= []).push(l);
    const st = await loadSettings(db);
    res.json({
      items: runs.map((r) => ({ ...r, status_label: P.STATUS_LABEL[r.status], totals: totalsOf(by[r.id] || []), employees: (by[r.id] || []).length })),
      current_period: A.local(new Date(), st.tz).date.slice(0, 7),
    });
  }));

  router.post('/hr/payroll/runs', need('manage_salaries'), wrap(async (req, res) => {
    const period = String((req.body || {}).period || '');
    if (!P.isPeriod(period)) throw bad('الشهر غير صحيح (YYYY-MM)');
    const st = await loadSettings(db);
    if (period > A.local(new Date(), st.tz).date.slice(0, 7)) throw bad('لا يمكن إنشاء مسيّر لشهر لم يبدأ بعد');
    if (await db.prepare('SELECT 1 FROM hr_payroll_runs WHERE period = ?').get(period)) throw bad('يوجد مسيّر لهذا الشهر مسبقاً');
    const range = P.periodRange(period);
    const r = await db.prepare('INSERT INTO hr_payroll_runs (period, from_date, to_date, notes, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(period, range.from, range.to, str((req.body || {}).notes, { max: 500, name: 'الملاحظات' }), req.admin.id);
    const run = await getRun(Number(r.lastInsertRowid));
    const n = await calculate(run);
    await audit(db, req, 'payroll_run_created', { entityType: 'payroll', entityId: run.id, details: { period, employees: n } });
    res.status(201).json({ id: run.id, employees: n });
  }));

  router.get('/hr/payroll/runs/:id', need('view_salaries'), wrap(async (req, res) => {
    const run = await getRun(req.params.id);
    await audit(db, req, 'payroll_run_viewed', { entityType: 'payroll', entityId: run.id });
    res.json(await runOut(run));
  }));

  router.post('/hr/payroll/runs/:id/recalculate', need('manage_salaries'), wrap(async (req, res) => {
    const run = await getRun(req.params.id);
    draftOnly(run);
    const n = await calculate(run);
    await audit(db, req, 'payroll_run_recalculated', { entityType: 'payroll', entityId: run.id, details: { employees: n } });
    res.json(await runOut(await getRun(run.id)));
  }));

  router.patch('/hr/payroll/lines/:lid', need('manage_salaries'), wrap(async (req, res) => {
    const l = await db.prepare('SELECT * FROM hr_payroll_lines WHERE id = ?').get(int(req.params.lid, { min: 1, required: true, name: 'السطر' }));
    if (!l) throw new HttpError(404, 'السطر غير موجود');
    const run = await getRun(l.run_id);
    draftOnly(run);
    const b = req.body || {};
    const next = { ...l };
    if ('attendance_override' in b) next.attendance_override = money(b.attendance_override, 'خصم الحضور');
    if ('advance_override' in b) next.advance_override = money(b.advance_override, 'قسط السلفة');
    if ('bonus' in b) next.bonus = money(b.bonus, 'الإضافات') || 0;
    if ('other_deduction' in b) next.other_deduction = money(b.other_deduction, 'الخصومات الأخرى') || 0;
    if ('note' in b) next.note = str(b.note, { max: 500, name: 'الملاحظة' });
    const changedMoney = ['attendance_override', 'advance_override', 'bonus', 'other_deduction'].some((k) => Number(next[k] ?? -1) !== Number(l[k] ?? -1));
    if (changedMoney && !next.note) throw bad('اكتب ملاحظة توضّح سبب التعديل');
    // حد السلفة: لا يتجاوز المتبقي من السلف المعتمدة
    if (next.advance_override != null && next.advance_override > 0) {
      const remaining = parse(l.advances, []).reduce((s, a) => s + Number(a.remaining_before || 0), 0);
      const maxAdv = Math.max(remaining, Number(l.advance_suggested));
      if (next.advance_override > maxAdv + 0.001) throw bad(`قسط السلفة أكبر من المتبقي (${maxAdv})`);
    }
    const fin = P.finalize(next);
    // إعادة توزيع خصم السلف على السلف المفتوحة
    let advances = parse(l.advances, []);
    if (Number(next.advance_override ?? -1) !== Number(l.advance_override ?? -1)) {
      const open = advances.map((a) => ({ request_id: a.request_id, reference: a.reference, remaining: Number(a.remaining_before) }));
      if (!open.length && fin.advance_deduction > 0) throw bad('لا توجد سلفة معتمدة مفتوحة لهذا الموظف');
      advances = P.allocateAdvances(open, fin.advance_deduction);
    }
    await db.prepare(`UPDATE hr_payroll_lines SET attendance_override = ?, advance_override = ?, bonus = ?, other_deduction = ?, note = ?, advances = ?,
      attendance_deduction = ?, advance_deduction = ?, net = ?, updated_by = ?, updated_at = ? WHERE id = ?`)
      .run(next.attendance_override, next.advance_override, next.bonus, next.other_deduction, next.note, JSON.stringify(advances),
        fin.attendance_deduction, fin.advance_deduction, fin.net, req.admin.id, now(), l.id);
    await audit(db, req, 'payroll_line_adjusted', { entityType: 'payroll', entityId: run.id, details: { employee_id: l.employee_id, attendance_override: next.attendance_override, advance_override: next.advance_override, bonus: next.bonus, other_deduction: next.other_deduction } });
    res.json({ ok: true, line: lineOut(await db.prepare('SELECT * FROM hr_payroll_lines WHERE id = ?').get(l.id)) });
  }));

  router.post('/hr/payroll/runs/:id/approve', need('manage_salaries'), wrap(async (req, res) => {
    const run = await getRun(req.params.id);
    draftOnly(run);
    const n = (await db.prepare('SELECT COUNT(*) c FROM hr_payroll_lines WHERE run_id = ?').get(run.id)).c;
    if (!Number(n)) throw bad('المسيّر فارغ: لا يوجد موظفون بعقود سارية برواتب في هذا الشهر');
    const neg = (await db.prepare('SELECT COUNT(*) c FROM hr_payroll_lines WHERE run_id = ? AND net < 0').get(run.id)).c;
    if (Number(neg)) throw bad(`يوجد ${neg} موظف صافي راتبه سالب. راجع الخصومات قبل الاعتماد`);
    // لا يُعتمد شهر قبل اعتماد ما قبله من المسودات (لصحة أقساط السلف)
    const earlier = await db.prepare("SELECT period FROM hr_payroll_runs WHERE status = 'draft' AND period < ? ORDER BY period LIMIT 1").get(run.period);
    if (earlier) throw bad(`اعتمد مسيّر ${earlier.period} أولاً`);
    await db.prepare("UPDATE hr_payroll_runs SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").run(req.admin.id, now(), now(), run.id);
    await audit(db, req, 'payroll_run_approved', { entityType: 'payroll', entityId: run.id, details: { period: run.period, employees: Number(n) } });
    res.json(await runOut(await getRun(run.id)));
  }));

  router.post('/hr/payroll/runs/:id/reopen', need('manage_salaries'), wrap(async (req, res) => {
    const run = await getRun(req.params.id);
    if (run.status !== 'approved') throw bad('المسيّر ليس معتمداً');
    const reason = str((req.body || {}).reason, { max: 500, required: true, name: 'سبب إعادة الفتح' });
    const later = await db.prepare("SELECT period FROM hr_payroll_runs WHERE status = 'approved' AND period > ? ORDER BY period LIMIT 1").get(run.period);
    if (later) throw bad(`يوجد مسيّر معتمد لشهر لاحق (${later.period}). أعد فتحه أولاً`);
    await db.prepare("UPDATE hr_payroll_runs SET status = 'draft', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ?").run(now(), run.id);
    await audit(db, req, 'payroll_run_reopened', { entityType: 'payroll', entityId: run.id, details: { period: run.period, reason, exported: !!run.exported_at } });
    res.json(await runOut(await getRun(run.id)));
  }));

  router.delete('/hr/payroll/runs/:id', need('manage_salaries'), wrap(async (req, res) => {
    const run = await getRun(req.params.id);
    draftOnly(run);
    await db.prepare('DELETE FROM hr_payroll_runs WHERE id = ?').run(run.id);
    await audit(db, req, 'payroll_run_deleted', { entityType: 'payroll', entityId: run.id, details: { period: run.period } });
    res.json({ ok: true });
  }));

  // ───────── التصدير لنظام المحاسبة (المعتمد فقط) ─────────
  const COLS = [
    ['employee_number', 'الرقم الوظيفي', 14], ['full_name', 'الاسم', 28], ['department_name', 'القسم/الفرع', 18], ['job_title', 'المسمى', 18],
    ['bank_name', 'البنك', 16], ['bank_account', 'رقم الحساب', 20], ['currency', 'العملة', 8],
    ['paid_days', 'أيام الاستحقاق', 10], ['basic', 'الراتب الأساسي', 14], ['allowances_total', 'البدلات', 12], ['gross', 'إجمالي المستحق', 14],
    ['bonus', 'إضافات/مكافآت', 13], ['attendance_deduction', 'خصم الحضور', 12], ['advance_deduction', 'قسط السلفة', 12], ['other_deduction', 'خصومات أخرى', 12],
    ['net', 'صافي الراتب', 14], ['note', 'ملاحظات', 30],
  ];
  async function exportRows(req) {
    const run = await getRun(req.params.id);
    if (run.status !== 'approved') throw bad('اعتمد المسيّر أولاً؛ التصدير لنظام المحاسبة للمسيّر المعتمد فقط');
    const lines = await db.prepare(`SELECT l.*, p.bank_name, p.bank_account FROM hr_payroll_lines l LEFT JOIN hr_profiles p ON p.employee_id = l.employee_id
      WHERE l.run_id = ? ORDER BY l.department_name, l.full_name`).all(run.id);
    await db.prepare('UPDATE hr_payroll_runs SET exported_at = ? WHERE id = ?').run(now(), run.id);
    return { run, lines };
  }
  const cell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  router.get('/hr/payroll/runs/:id/export.csv', need('view_salaries'), wrap(async (req, res) => {
    const { run, lines } = await exportRows(req);
    const csv = '\ufeff' + COLS.map((c) => cell(c[1])).join(',') + '\r\n' + lines.map((l) => COLS.map((c) => cell(l[c[0]])).join(',')).join('\r\n') + '\r\n';
    await audit(db, req, 'payroll_exported', { entityType: 'payroll', entityId: run.id, details: { period: run.period, format: 'csv', rows: lines.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="payroll-${run.period}.csv"`);
    res.send(csv);
  }));
  router.get('/hr/payroll/runs/:id/export.xlsx', need('view_salaries'), wrap(async (req, res) => {
    const { run, lines } = await exportRows(req);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'أبو حذيفة للصرافة والتحويلات';
    const ws = wb.addWorksheet('مسيّر ' + run.period, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    ws.columns = COLS.map((c) => ({ header: c[1], key: c[0], width: c[2] }));
    for (const l of lines) ws.addRow(Object.fromEntries(COLS.map((c) => [c[0], l[c[0]] == null ? '' : l[c[0]]])));
    const moneyCols = ['basic', 'allowances_total', 'gross', 'bonus', 'attendance_deduction', 'advance_deduction', 'other_deduction', 'net'];
    for (const k of moneyCols) ws.getColumn(k).numFmt = '#,##0.##';
    for (const t of totalsOf(lines)) {
      const row = ws.addRow({ full_name: 'الإجمالي (' + t.currency + ')', currency: t.currency, gross: t.gross, bonus: t.bonus, attendance_deduction: t.attendance_deduction, advance_deduction: t.advance_deduction, other_deduction: t.other_deduction, net: t.net });
      row.font = { bold: true };
    }
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
    ws.getRow(1).alignment = { vertical: 'middle', wrapText: true };
    await audit(db, req, 'payroll_exported', { entityType: 'payroll', entityId: run.id, details: { period: run.period, format: 'xlsx', rows: lines.length } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="payroll-${run.period}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));
}

module.exports = { registerAdminPayrollRoutes };
