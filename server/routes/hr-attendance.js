'use strict';
/* الدوام والحضور:
   - الإدارة: /api/admin/hr/shifts|schedule|holidays|attendance  (التعديل لمن يملك إدارة الموارد البشرية)
   - البوابة: /api/portal/attendance/...  (تسجيل الحضور برمز QR من شاشة الفرع)
   - شاشة الفرع: /api/kiosk/qr  (مفتاح سري يُنشأ من لوحة التحكم ويمكن إلغاؤه) */
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { now, getSettings, setSetting, tx } = require('../db');
const { audit } = require('../lib/audit');
const A = require('../lib/attendance');
const HR = require('../lib/hr');
const C = require('../lib/contracts');
const { notifyEmployees } = require('../lib/notify');
const { createRateLimiter } = require('../lib/security');

async function loadSettings(db) {
  const s = await getSettings(db, 0);
  return { raw: s, ...A.settingsOf(s) };
}
const fmtD = (d) => d.split('-').reverse().join('/');

/** يبني أيام فترة لموظفين: الجدول + الحضور + الإجازات. */
async function buildDays(db, { from, to, employeeIds, st, publishedOnly = false }) {
  if (!employeeIds.length) return {};
  const ph = employeeIds.map(() => '?').join(',');
  const entries = await db.prepare(`SELECT employee_id, work_date, kind, shift_id, start_time, end_time FROM hr_schedule
    WHERE work_date >= ? AND work_date <= ? AND employee_id IN (${ph})`).all(from, to, ...employeeIds);
  const att = await db.prepare(`SELECT employee_id, work_date, check_in, check_out, in_method, out_method, note, edited_by FROM hr_attendance
    WHERE work_date >= ? AND work_date <= ? AND employee_id IN (${ph})`).all(from, to, ...employeeIds);
  let published = null;
  if (publishedOnly) published = new Set((await db.prepare('SELECT week_start FROM hr_schedule_weeks').all()).map((w) => w.week_start));
  const ctx = await A.contextFor(db, from, to, employeeIds);
  const E = {}; const T = {};
  for (const e of entries) {
    if (published && !published.has(A.weekStart(e.work_date, st.weekStartDow))) continue;
    (E[e.employee_id] ||= {})[e.work_date] = e;
  }
  for (const a of att) (T[a.employee_id] ||= {})[a.work_date] = a;
  const nowD = new Date(); const out = {};
  for (const id of employeeIds) {
    const days = [];
    for (let d = from; d <= to; d = A.addDays(d, 1)) {
      const entry = (E[id] || {})[d] || null; const a = (T[id] || {})[d] || null;
      const ev = A.evaluateDay({
        date: d, entry, att: a, leave: (ctx.leaves[id] || {})[d] || null, holiday: ctx.holidayOn(d),
        permissions: (ctx.perms[id] || {})[d] || [], now: nowD, grace: st.grace, tz: st.tz,
      });
      ev.shift = entry ? { kind: entry.kind, shift_id: entry.shift_id, start_time: entry.start_time, end_time: entry.end_time } : null;
      ev.check_in = a ? a.check_in : null; ev.check_out = a ? a.check_out : null;
      ev.in_method = a ? a.in_method : null; ev.out_method = a ? a.out_method : null;
      ev.edited = !!(a && a.edited_by); ev.note = a ? a.note : null;
      ev.status_label = A.STATUS_LABEL[ev.status];
      days.push(ev);
    }
    out[id] = days;
  }
  return out;
}

async function activeSalary(db, employeeId) {
  const c = await db.prepare("SELECT basic_salary, allowances FROM hr_contracts WHERE employee_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(employeeId);
  if (!c || c.basic_salary == null) return null;
  return Number(c.basic_salary) + C.allowancesOf(c).reduce((t, a) => t + Number(a.amount), 0);
}

// ═════════════ لوحة التحكم ═════════════
function registerAdminAttendanceRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int }) {
  const h = (fn) => wrap(async (req, res, next) => {
    try { return await fn(req, res, next); } catch (e) {
      if (e instanceof HR.HrError) throw new HttpError(e.status, e.message);
      throw e;
    }
  });
  const date = (v, name) => { if (!A.isDate(v)) throw bad(`${name || 'التاريخ'} غير صحيح`); return String(v); };
  const time = (v, name) => { if (!A.isTime(v)) throw bad(`${name || 'الوقت'} غير صحيح (HH:MM)`); return String(v); };

  // ───────── الورديات ─────────
  async function shifts() {
    await A.ensureDefaultShifts(db, setSetting);
    return db.prepare('SELECT * FROM hr_shifts ORDER BY is_active DESC, sort_order, id').all();
  }
  const shiftOut = (s) => ({ ...s, minutes: A.shiftMinutes(s.start_time, s.end_time), overnight: s.end_time <= s.start_time });

  router.get('/hr/attendance/meta', need('view_hr'), h(async (req, res) => {
    const list = await shifts(); // تُنشئ الورديات الافتراضية أولاً (وتضبط وردية الجمعة)
    const st = await loadSettings(db);
    res.json({
      shifts: list.map(shiftOut), colors: A.COLORS, day_names: A.DAY_NAMES, statuses: A.STATUS_LABEL,
      settings: { timezone: st.tz, grace_minutes: st.grace, qr_seconds: st.qrSeconds, week_start: st.weekStartDow, friday_shift_id: st.fridayShiftId, deduct_late: st.deductLate, deduct_absence: st.deductAbsence },
      kiosk_enabled: !!st.raw.hr_kiosk_key_hash, today: A.local(new Date(), st.tz).date,
      can_manage: can(req.admin, 'manage_hr'), can_salary: can(req.admin, 'view_salaries'),
    });
  }));
  function cleanShift(b) {
    const name = str(b.name, { max: 60, required: true, name: 'اسم الوردية' });
    const start = time(b.start_time, 'بداية الوردية'); const end = time(b.end_time, 'نهاية الوردية');
    if (start === end) throw bad('بداية الوردية ونهايتها متساويتان');
    const color = A.COLORS.includes(b.color) ? b.color : 'turq';
    return { name, start, end, color };
  }
  router.post('/hr/shifts', need('manage_hr'), h(async (req, res) => {
    const s = cleanShift(req.body || {});
    const max = (await db.prepare('SELECT MAX(sort_order) m FROM hr_shifts').get()).m || 0;
    const r = await db.prepare('INSERT INTO hr_shifts (name, start_time, end_time, color, sort_order) VALUES (?, ?, ?, ?, ?)').run(s.name, s.start, s.end, s.color, Number(max) + 1);
    await audit(db, req, 'hr_shift_saved', { entityType: 'shift', entityId: Number(r.lastInsertRowid), details: s });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  }));
  router.patch('/hr/shifts/:id', need('manage_hr'), h(async (req, res) => {
    const id = int(req.params.id, { min: 1, required: true });
    const cur = await db.prepare('SELECT * FROM hr_shifts WHERE id = ?').get(id);
    if (!cur) throw new HttpError(404, 'الوردية غير موجودة');
    const b = req.body || {};
    const s = cleanShift({ ...cur, ...b });
    const active = 'is_active' in b ? (b.is_active ? 1 : 0) : cur.is_active;
    await db.prepare('UPDATE hr_shifts SET name = ?, start_time = ?, end_time = ?, color = ?, is_active = ? WHERE id = ?').run(s.name, s.start, s.end, s.color, active, id);
    // تحديث الأيام القادمة غير المنقضية فقط؛ السجلات الماضية تبقى كما هي
    let updated = 0;
    if (b.apply_future && (s.start !== cur.start_time || s.end !== cur.end_time)) {
      const st = await loadSettings(db);
      const r = await db.prepare('UPDATE hr_schedule SET start_time = ?, end_time = ?, updated_at = ? WHERE shift_id = ? AND work_date >= ?').run(s.start, s.end, now(), id, A.local(new Date(), st.tz).date);
      updated = r.changes || 0;
    }
    await audit(db, req, 'hr_shift_saved', { entityType: 'shift', entityId: id, details: { ...s, active, updated } });
    res.json({ ok: true, updated });
  }));
  router.delete('/hr/shifts/:id', need('manage_hr'), h(async (req, res) => {
    const id = int(req.params.id, { min: 1, required: true });
    const used = (await db.prepare('SELECT COUNT(*) c FROM hr_schedule WHERE shift_id = ?').get(id)).c;
    if (Number(used)) await db.prepare('UPDATE hr_shifts SET is_active = 0 WHERE id = ?').run(id);
    else await db.prepare('DELETE FROM hr_shifts WHERE id = ?').run(id);
    await audit(db, req, 'hr_shift_deleted', { entityType: 'shift', entityId: id, details: { deactivated: !!Number(used) } });
    res.json({ ok: true, deactivated: !!Number(used) });
  }));

  router.patch('/hr/attendance/settings', need('manage_hr'), h(async (req, res) => {
    const b = req.body || {};
    const changes = {};
    if ('grace_minutes' in b) changes.hr_grace_minutes = String(int(b.grace_minutes, { min: 0, max: 120, required: true, name: 'مهلة السماح' }));
    if ('qr_seconds' in b) changes.hr_qr_seconds = String(int(b.qr_seconds, { min: 15, max: 300, required: true, name: 'مدة رمز QR' }));
    if ('friday_shift_id' in b) changes.hr_friday_shift_id = b.friday_shift_id ? String(int(b.friday_shift_id, { min: 1 })) : '';
    if ('deduct_late' in b) changes.hr_deduct_late = b.deduct_late ? '1' : '0';
    if ('deduct_absence' in b) changes.hr_deduct_absence = b.deduct_absence ? '1' : '0';
    if ('timezone' in b) {
      try { new Intl.DateTimeFormat('en', { timeZone: String(b.timezone) }); } catch { throw bad('المنطقة الزمنية غير صحيحة'); }
      changes.hr_timezone = String(b.timezone);
    }
    for (const [k, v] of Object.entries(changes)) await setSetting(db, 0, k, v);
    await audit(db, req, 'hr_attendance_settings', { entityType: 'settings', details: changes });
    res.json({ ok: true });
  }));

  // ───────── الإجازات الرسمية ─────────
  router.get('/hr/holidays', need('view_hr'), h(async (req, res) => {
    res.json({ items: await db.prepare('SELECT id, name, start_date, end_date FROM hr_holidays ORDER BY start_date DESC').all() });
  }));
  router.post('/hr/holidays', need('manage_hr'), h(async (req, res) => {
    const b = req.body || {};
    const name = str(b.name, { max: 80, required: true, name: 'اسم الإجازة' });
    const s = date(b.start_date, 'تاريخ البداية'); const e = date(b.end_date || b.start_date, 'تاريخ النهاية');
    if (e < s) throw bad('تاريخ النهاية قبل البداية');
    if (A.addDays(s, 30) < e) throw bad('مدة الإجازة الرسمية طويلة جداً');
    const r = await db.prepare('INSERT INTO hr_holidays (name, start_date, end_date, created_by) VALUES (?, ?, ?, ?)').run(name, s, e, req.admin.id);
    await audit(db, req, 'hr_holiday_added', { entityType: 'holiday', entityId: Number(r.lastInsertRowid), details: { name, s, e } });
    let notified = 0;
    if (b.notify) {
      const ids = (await db.prepare('SELECT e.id FROM employees e JOIN employee_accounts a ON a.employee_id = e.id WHERE e.is_active = 1 AND a.is_enabled = 1').all()).map((x) => x.id);
      notified = (await notifyEmployees(db, config, ids, { kind: 'announcement', title: `إجازة رسمية: ${name}`, body: s === e ? `يوم ${fmtD(s)}.` : `من ${fmtD(s)} إلى ${fmtD(e)}.`, link: '#/attendance' }, { adminId: req.admin.id })).count;
    }
    res.status(201).json({ id: Number(r.lastInsertRowid), notified });
  }));
  router.delete('/hr/holidays/:id', need('manage_hr'), h(async (req, res) => {
    const id = int(req.params.id, { min: 1, required: true });
    await db.prepare('DELETE FROM hr_holidays WHERE id = ?').run(id);
    await audit(db, req, 'hr_holiday_deleted', { entityType: 'holiday', entityId: id });
    res.json({ ok: true });
  }));

  // ───────── جدول الدوام ─────────
  router.get('/hr/schedule', need('view_hr'), h(async (req, res) => {
    const st = await loadSettings(db);
    const ws = A.weekStart(req.query.week ? date(req.query.week, 'الأسبوع') : A.local(new Date(), st.tz).date, st.weekStartDow);
    const we = A.addDays(ws, 6);
    const employees = await db.prepare(`SELECT e.id, e.full_name, e.employee_number, e.job_title, d.name AS department_name FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id WHERE e.is_active = 1 ORDER BY d.name, e.full_name`).all();
    const entries = await db.prepare('SELECT employee_id, work_date, kind, shift_id, start_time, end_time FROM hr_schedule WHERE work_date >= ? AND work_date <= ?').all(ws, we);
    const ctx = await A.contextFor(db, ws, we);
    const pub = await db.prepare('SELECT w.published_at, a.full_name AS published_by FROM hr_schedule_weeks w LEFT JOIN admin_users a ON a.id = w.published_by WHERE w.week_start = ?').get(ws);
    const changedAfter = pub ? Number((await db.prepare('SELECT COUNT(*) c FROM hr_schedule WHERE work_date >= ? AND work_date <= ? AND updated_at > ?').get(ws, we, pub.published_at)).c) : 0;
    res.json({
      week_start: ws, week_end: we, days: Array.from({ length: 7 }, (_, i) => { const d = A.addDays(ws, i); return { date: d, dow: A.dow(d), name: A.DAY_NAMES[A.dow(d)], holiday: (ctx.holidayOn(d) || {}).name || null }; }),
      employees, entries, leaves: ctx.leaves, published: pub || null, changed_after_publish: changedAfter,
      shifts: (await shifts()).map(shiftOut),
    });
  }));

  router.put('/hr/schedule', need('manage_hr'), h(async (req, res) => {
    const list = Array.isArray(req.body?.entries) ? req.body.entries : null;
    if (!list || !list.length) throw bad('لا توجد تغييرات');
    if (list.length > 2000) throw bad('تغييرات كثيرة في طلب واحد');
    const shiftMap = Object.fromEntries((await shifts()).map((s) => [s.id, s]));
    const active = new Set((await db.prepare('SELECT id FROM employees WHERE is_active = 1').all()).map((e) => e.id));
    let n = 0;
    await tx(db, async (t) => {
      for (const x of list) {
        const eid = int(x.employee_id, { min: 1, required: true, name: 'الموظف' });
        if (!active.has(eid)) throw bad('الموظف غير موجود أو موقوف');
        const d = date(x.date);
        if (x.value == null || x.value === '') {
          await t.prepare('DELETE FROM hr_schedule WHERE employee_id = ? AND work_date = ?').run(eid, d);
        } else if (x.value === 'off') {
          await t.prepare(`INSERT INTO hr_schedule (employee_id, work_date, kind, shift_id, start_time, end_time, updated_by, updated_at) VALUES (?, ?, 'off', NULL, NULL, NULL, ?, ?)
            ON CONFLICT(employee_id, work_date) DO UPDATE SET kind = 'off', shift_id = NULL, start_time = NULL, end_time = NULL, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(eid, d, req.admin.id, now());
        } else {
          const s = shiftMap[Number(x.value)];
          if (!s) throw bad('الوردية غير موجودة');
          await t.prepare(`INSERT INTO hr_schedule (employee_id, work_date, kind, shift_id, start_time, end_time, updated_by, updated_at) VALUES (?, ?, 'shift', ?, ?, ?, ?, ?)
            ON CONFLICT(employee_id, work_date) DO UPDATE SET kind = 'shift', shift_id = excluded.shift_id, start_time = excluded.start_time, end_time = excluded.end_time, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
            .run(eid, d, s.id, s.start_time, s.end_time, req.admin.id, now());
        }
        n += 1;
      }
    });
    await audit(db, req, 'hr_schedule_updated', { entityType: 'schedule', details: { changes: n, from: list[0].date } });
    res.json({ ok: true, changes: n });
  }));

  router.post('/hr/schedule/copy', need('manage_hr'), h(async (req, res) => {
    const st = await loadSettings(db);
    const from = A.weekStart(date(req.body?.from_week, 'أسبوع المصدر'), st.weekStartDow);
    const to = A.weekStart(date(req.body?.to_week, 'الأسبوع الهدف'), st.weekStartDow);
    if (from === to) throw bad('اختر أسبوعاً مختلفاً');
    const src = await db.prepare('SELECT s.employee_id, s.work_date, s.kind, s.shift_id, s.start_time, s.end_time FROM hr_schedule s JOIN employees e ON e.id = s.employee_id WHERE e.is_active = 1 AND s.work_date >= ? AND s.work_date <= ?').all(from, A.addDays(from, 6));
    if (!src.length) throw bad('أسبوع المصدر فارغ');
    const shiftMap = Object.fromEntries((await shifts()).map((s) => [s.id, s]));
    const offset = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
    await tx(db, async (t) => {
      await t.prepare('DELETE FROM hr_schedule WHERE work_date >= ? AND work_date <= ?').run(to, A.addDays(to, 6));
      for (const e of src) {
        // الوقت من الوردية الحالية إن كانت ما زالت فعّالة، وإلا نسخة المصدر
        const s = e.shift_id && shiftMap[e.shift_id] && shiftMap[e.shift_id].is_active ? shiftMap[e.shift_id] : null;
        await t.prepare('INSERT INTO hr_schedule (employee_id, work_date, kind, shift_id, start_time, end_time, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(e.employee_id, A.addDays(e.work_date, offset), e.kind, e.shift_id, s ? s.start_time : e.start_time, s ? s.end_time : e.end_time, req.admin.id, now());
      }
    });
    await audit(db, req, 'hr_schedule_copied', { entityType: 'schedule', details: { from, to, entries: src.length } });
    res.json({ ok: true, copied: src.length });
  }));

  router.post('/hr/schedule/publish', need('manage_hr'), h(async (req, res) => {
    const st = await loadSettings(db);
    const ws = A.weekStart(date(req.body?.week, 'الأسبوع'), st.weekStartDow);
    const we = A.addDays(ws, 6);
    const emp = (await db.prepare('SELECT DISTINCT employee_id FROM hr_schedule WHERE work_date >= ? AND work_date <= ?').all(ws, we)).map((x) => x.employee_id);
    if (!emp.length) throw bad('الأسبوع فارغ، لا يوجد ما يُنشر');
    const before = await db.prepare('SELECT week_start FROM hr_schedule_weeks WHERE week_start = ?').get(ws);
    await db.prepare(`INSERT INTO hr_schedule_weeks (week_start, published_at, published_by) VALUES (?, ?, ?)
      ON CONFLICT(week_start) DO UPDATE SET published_at = excluded.published_at, published_by = excluded.published_by`).run(ws, now(), req.admin.id);
    const n = await notifyEmployees(db, config, emp, {
      kind: 'schedule', title: before ? 'تحديث جدول دوامك' : 'جدول دوامك الجديد',
      body: `${before ? 'عُدّل' : 'نُشر'} جدول الدوام للأسبوع ${fmtD(ws)} — ${fmtD(we)}.`, link: '#/attendance',
    }, { adminId: req.admin.id });
    await audit(db, req, 'hr_schedule_published', { entityType: 'schedule', details: { week: ws, employees: emp.length } });
    res.json({ ok: true, notified: n.count });
  }));

  // ───────── الحضور ─────────
  router.get('/hr/attendance/day', need('view_hr'), h(async (req, res) => {
    const st = await loadSettings(db);
    const d = req.query.date ? date(req.query.date) : A.local(new Date(), st.tz).date;
    const employees = await db.prepare(`SELECT e.id, e.full_name, e.employee_number, e.job_title, d.name AS department_name FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id WHERE e.is_active = 1 ORDER BY e.full_name`).all();
    const days = await buildDays(db, { from: d, to: d, employeeIds: employees.map((e) => e.id), st });
    const rows = employees.map((e) => ({ employee: e, ...days[e.id][0] })).filter((r) => r.status !== 'unscheduled' || r.check_in);
    const counts = rows.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});
    res.json({ date: d, rows, counts, unscheduled: employees.length - rows.length, holiday: ((await A.contextFor(db, d, d)).holidayOn(d) || {}).name || null });
  }));

  router.get('/hr/attendance/report', need('view_hr'), h(async (req, res) => {
    const st = await loadSettings(db);
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : A.local(new Date(), st.tz).date.slice(0, 7);
    const from = month + '-01';
    const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
    let to = `${month}-${String(last).padStart(2, '0')}`;
    const today = A.local(new Date(), st.tz).date;
    if (to > today) to = today < from ? from : today; // لا نحتسب أياماً لم تأتِ
    const employees = await db.prepare(`SELECT e.id, e.full_name, e.employee_number, d.name AS department_name FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id WHERE e.is_active = 1 ORDER BY e.full_name`).all();
    const one = req.query.employee ? int(req.query.employee, { min: 1 }) : null;
    const list = one ? employees.filter((e) => e.id === one) : employees;
    const days = await buildDays(db, { from, to, employeeIds: list.map((e) => e.id), st });
    const withSalary = can(req.admin, 'view_salaries');
    const rows = [];
    for (const e of list) {
      const salary = withSalary ? await activeSalary(db, e.id) : null;
      const sum = A.summarize(days[e.id], { salary, deductLate: st.deductLate, deductAbsence: st.deductAbsence });
      if (!sum.scheduled && !sum.extra && !one) continue;
      rows.push({ employee: e, summary: sum, days: one ? days[e.id] : undefined, has_salary: salary != null });
    }
    res.json({ month, from, to, rows, salary_visible: withSalary, deduct_late: st.deductLate, deduct_absence: st.deductAbsence });
  }));

  router.patch('/hr/attendance', need('manage_hr'), h(async (req, res) => {
    const st = await loadSettings(db);
    const b = req.body || {};
    const eid = int(b.employee_id, { min: 1, required: true, name: 'الموظف' });
    const d = date(b.date);
    const note = str(b.note, { max: 300, required: true, name: 'سبب التعديل' });
    const inT = b.check_in ? time(b.check_in, 'وقت الحضور') : null;
    const outT = b.check_out ? time(b.check_out, 'وقت الانصراف') : null;
    if (!inT && outT) throw bad('أدخل وقت الحضور أولاً');
    const inAt = inT ? A.zoned(d, inT, st.tz) : null;
    let outAt = outT ? A.zoned(d, outT, st.tz) : null;
    if (inAt && outAt && outAt <= inAt) outAt = new Date(outAt.getTime() + 86400000); // انصراف بعد منتصف الليل
    const cur = await db.prepare('SELECT * FROM hr_attendance WHERE employee_id = ? AND work_date = ?').get(eid, d);
    if (!inAt) {
      if (cur) await db.prepare('DELETE FROM hr_attendance WHERE id = ?').run(cur.id);
    } else if (cur) {
      await db.prepare("UPDATE hr_attendance SET check_in = ?, check_out = ?, in_method = CASE WHEN check_in = ? THEN in_method ELSE 'manual' END, out_method = CASE WHEN check_out = ? THEN out_method ELSE 'manual' END, note = ?, edited_by = ?, updated_at = ? WHERE id = ?")
        .run(inAt.toISOString(), outAt ? outAt.toISOString() : null, inAt.toISOString(), outAt ? outAt.toISOString() : '', note, req.admin.id, now(), cur.id);
    } else {
      await db.prepare("INSERT INTO hr_attendance (employee_id, work_date, check_in, check_out, in_method, out_method, note, edited_by) VALUES (?, ?, ?, ?, 'manual', ?, ?, ?)")
        .run(eid, d, inAt.toISOString(), outAt ? outAt.toISOString() : null, outAt ? 'manual' : null, note, req.admin.id);
    }
    await audit(db, req, 'hr_attendance_corrected', { entityType: 'employee', entityId: eid, details: { date: d, before: cur ? { in: cur.check_in, out: cur.check_out } : null, in: inT, out: outT, note } });
    res.json({ ok: true });
  }));

  // ───────── شاشة الفرع ─────────
  router.post('/hr/attendance/kiosk', need('manage_hr'), h(async (req, res) => {
    const key = crypto.randomBytes(24).toString('base64url');
    await setSetting(db, 0, 'hr_kiosk_key_hash', A.hashKey(key));
    await audit(db, req, 'hr_kiosk_key_created', { entityType: 'settings' });
    res.json({ key, path: '/attendance-screen#k=' + key });
  }));
  router.delete('/hr/attendance/kiosk', need('manage_hr'), h(async (req, res) => {
    await setSetting(db, 0, 'hr_kiosk_key_hash', '');
    await audit(db, req, 'hr_kiosk_key_revoked', { entityType: 'settings' });
    res.json({ ok: true });
  }));
}

// ═════════════ شاشة الفرع (عامة بمفتاح) ═════════════
function createKioskRouter({ db, config }) {
  const router = express.Router();
  const limit = createRateLimiter({ windowMs: 60_000, max: 30 });
  router.get('/qr', async (req, res, next) => {
    try {
      if (!limit(`kiosk:${req.ip}`).allowed) return res.status(429).json({ error: 'طلبات كثيرة.' });
      const key = String(req.get('x-kiosk-key') || '');
      const st = await loadSettings(db);
      const stored = st.raw.hr_kiosk_key_hash;
      const given = A.hashKey(key);
      if (!key || !stored || stored.length !== given.length || !crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(given))) {
        return res.status(403).json({ error: 'رابط شاشة الحضور غير صالح أو أُلغي. أنشئ رابطاً جديداً من لوحة التحكم.' });
      }
      const q = A.currentQr(A.kioskSecret(config.secret, stored), st.qrSeconds);
      const url = `${req.protocol}://${req.get('host')}/employee#/scan/${q.token}`;
      const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#082D59', light: '#FFFFFF' } });
      const l = A.local(new Date(), st.tz);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ svg, code: q.code, expires_in: q.expires_in, seconds: st.qrSeconds, local_time: l.time, local_date: l.date, timezone: st.tz });
    } catch (e) { next(e); }
  });
  return router;
}

// ═════════════ البوابة ═════════════
function registerPortalAttendanceRoutes(router, { db, config, ready, wrap, fail }) {
  const limit = createRateLimiter({ windowMs: 60_000, max: 10 });
  router.get('/attendance/today', ready, wrap(async (req, res) => {
    const st = await loadSettings(db);
    const id = req.emp.id; const t = A.local(new Date(), st.tz).date;
    const open = await db.prepare('SELECT work_date FROM hr_attendance WHERE employee_id = ? AND check_out IS NULL AND check_in > ? ORDER BY work_date DESC LIMIT 1')
      .get(id, new Date(Date.now() - 16 * 3600000).toISOString());
    const d = open ? open.work_date : t;
    const days = await buildDays(db, { from: d, to: d, employeeIds: [id], st, publishedOnly: true });
    res.json({ today: days[id][0], local_date: t, kiosk_enabled: !!st.raw.hr_kiosk_key_hash, grace_minutes: st.grace, timezone: st.tz });
  }));
  router.post('/attendance/punch', ready, wrap(async (req, res) => {
    if (!limit(`punch:${req.emp.id}`).allowed) return fail(res, 429, 'محاولات كثيرة، انتظر دقيقة.');
    const st = await loadSettings(db);
    if (!st.raw.hr_kiosk_key_hash) return fail(res, 400, 'لم تُفعَّل شاشة الحضور في الفرع بعد.');
    const secret = A.kioskSecret(config.secret, st.raw.hr_kiosk_key_hash);
    if (!A.verifyQr(secret, st.qrSeconds, req.body?.token || req.body?.code)) return fail(res, 400, 'الرمز غير صالح أو انتهت صلاحيته. امسح الرمز الظاهر على شاشة الفرع الآن.');
    const id = req.emp.id; const nowD = new Date(); const ip = String(req.ip || '').slice(0, 60);
    const method = req.body?.code ? 'code' : 'qr';
    const open = await db.prepare('SELECT * FROM hr_attendance WHERE employee_id = ? AND check_out IS NULL AND check_in > ? ORDER BY work_date DESC LIMIT 1')
      .get(id, new Date(nowD.getTime() - 16 * 3600000).toISOString());
    let action; let workDate;
    if (open) {
      if (nowD.getTime() - Date.parse(open.check_in) < 120000) return fail(res, 409, 'سُجّل حضورك قبل لحظات. سجّل الانصراف عند نهاية دوامك.');
      await db.prepare('UPDATE hr_attendance SET check_out = ?, out_method = ?, out_ip = ?, updated_at = ? WHERE id = ?').run(nowD.toISOString(), method, ip, now(), open.id);
      action = 'out'; workDate = open.work_date;
    } else {
      workDate = A.local(nowD, st.tz).date;
      const done = await db.prepare('SELECT id FROM hr_attendance WHERE employee_id = ? AND work_date = ?').get(id, workDate);
      if (done) return fail(res, 409, 'سجّلت حضورك وانصرافك لهذا اليوم. للتصحيح تواصل مع الموارد البشرية.');
      try {
        await db.prepare('INSERT INTO hr_attendance (employee_id, work_date, check_in, in_method, in_ip) VALUES (?, ?, ?, ?, ?)').run(id, workDate, nowD.toISOString(), method, ip);
      } catch (e) {
        if (/unique|duplicate/i.test(String(e.message))) return fail(res, 409, 'سُجّل حضورك بالفعل.');
        throw e;
      }
      action = 'in';
    }
    const days = await buildDays(db, { from: workDate, to: workDate, employeeIds: [id], st, publishedOnly: true });
    res.json({ action, time: A.local(nowD, st.tz).time, day: days[id][0], timezone: st.tz });
  }));
  router.get('/attendance/schedule', ready, wrap(async (req, res) => {
    const st = await loadSettings(db);
    const t = A.local(new Date(), st.tz).date;
    const ws = A.weekStart(A.isDate(req.query.week) ? String(req.query.week) : t, st.weekStartDow);
    const days = await buildDays(db, { from: ws, to: A.addDays(ws, 6), employeeIds: [req.emp.id], st, publishedOnly: true });
    const pub = await db.prepare('SELECT published_at FROM hr_schedule_weeks WHERE week_start = ?').get(ws);
    const shifts = Object.fromEntries((await db.prepare('SELECT id, name, color FROM hr_shifts').all()).map((s) => [s.id, s]));
    res.json({
      week_start: ws, week_end: A.addDays(ws, 6), today: t, published: !!pub, timezone: st.tz,
      days: days[req.emp.id].map((d) => ({ ...d, day_name: A.DAY_NAMES[A.dow(d.date)], shift_name: d.shift && d.shift.shift_id && shifts[d.shift.shift_id] ? shifts[d.shift.shift_id].name : null, color: d.shift && d.shift.shift_id && shifts[d.shift.shift_id] ? shifts[d.shift.shift_id].color : null })),
    });
  }));
  router.get('/attendance/month', ready, wrap(async (req, res) => {
    const st = await loadSettings(db);
    const t = A.local(new Date(), st.tz).date;
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : t.slice(0, 7);
    const from = month + '-01';
    const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
    let to = `${month}-${String(last).padStart(2, '0')}`;
    if (to > t) to = t < from ? from : t;
    const days = await buildDays(db, { from, to, employeeIds: [req.emp.id], st, publishedOnly: true });
    // الموظف يرى أيامه وملخصها دون مبالغ
    const list = days[req.emp.id].filter((d) => d.status !== 'unscheduled');
    res.json({ month, today: t, timezone: st.tz, days: list.reverse(), summary: A.summarize(days[req.emp.id], {}) });
  }));
}

module.exports = { registerAdminAttendanceRoutes, registerPortalAttendanceRoutes, createKioskRouter, buildDays, loadSettings, activeSalary };
