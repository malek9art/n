'use strict';
/* الحضور والانصراف وجداول الدوام:
   - الأوقات تُحفظ بتوقيت UTC، والجداول بالتاريخ والوقت المحلي (المنطقة الزمنية من الإعدادات، الافتراضي Asia/Aden).
   - التأخير يُحتسب من بداية الوردية إذا تجاوز مهلة السماح، والاستئذان المعتمد يُعفي من الدقائق التي يغطيها.
   - رمز QR يتغيّر كل فترة (30 ثانية افتراضياً) ويُقبل الرمز الحالي والسابق فقط. */
const crypto = require('node:crypto');
const { parseJSON } = require('../db');

const DEFAULT_SHIFTS = [
  { name: 'الوردية الصباحية', start_time: '08:00', end_time: '16:00', color: 'turq' },
  { name: 'الوردية المسائية', start_time: '14:00', end_time: '22:00', color: 'navy' },
  { name: 'نصف دوام الجمعة', start_time: '08:00', end_time: '12:00', color: 'amber' },
];
const COLORS = ['turq', 'navy', 'amber', 'green', 'purple', 'rose', 'gray'];
const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const STATUS_LABEL = {
  off: 'راحة', holiday: 'إجازة رسمية', leave: 'إجازة', unscheduled: 'بلا جدول', upcoming: 'لم يبدأ', not_in: 'لم يحضر بعد',
  present: 'حاضر', late: 'متأخر', absent: 'غائب', in_progress: 'في الدوام', missing_out: 'لم يسجّل انصرافاً', extra: 'حضور خارج الجدول',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isDate = (v) => DATE_RE.test(String(v)) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const isTime = (v) => TIME_RE.test(String(v));

// ───────────── التوقيت ─────────────
function partsIn(d, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return p;
}
/** التاريخ والوقت المحليان للحظة معينة. */
function local(d, tz) {
  const p = partsIn(d instanceof Date ? d : new Date(d), tz);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function tzOffsetMs(d, tz) {
  const p = partsIn(d, tz);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(d.getTime() / 1000) * 1000;
}
/** يحوّل تاريخاً ووقتاً محليين إلى لحظة UTC. */
function zoned(dateStr, timeStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number); const [h, mi] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - tzOffsetMs(new Date(guess), tz);
  t = guess - tzOffsetMs(new Date(t), tz); // تصحيح عند تغيّر التوقيت الصيفي
  return new Date(t);
}
function addDays(dateStr, n) { const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dow(dateStr) { return new Date(dateStr + 'T00:00:00Z').getUTCDay(); }
/** بداية الأسبوع (السبت افتراضياً). */
function weekStart(dateStr, startDow = 6) { const back = (dow(dateStr) - startDow + 7) % 7; return addDays(dateStr, -back); }
function minutesBetween(a, b) { return Math.round((b.getTime() - a.getTime()) / 60000); }
function shiftMinutes(start, end) {
  const [a, b] = [start, end].map((t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; });
  return b > a ? b - a : b + 1440 - a;
}
/** بداية الوردية ونهايتها (الوردية التي تتجاوز منتصف الليل تنتهي في اليوم التالي). */
function shiftWindow(dateStr, start, end, tz) {
  const s = zoned(dateStr, start, tz);
  const e = new Date(s.getTime() + shiftMinutes(start, end) * 60000);
  return { start: s, end: e };
}

// ───────────── تقييم يوم ─────────────
function overlap(a1, a2, b1, b2) { return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1)); }

/**
 * يحسب حالة يوم موظف.
 * entry: {kind, start_time, end_time} | null ، att: {check_in, check_out} | null
 * leave: {leave_type} | null ، holiday: {name} | null ، permissions: [{from_time,to_time}]
 */
function evaluateDay({ date, entry, att, leave, holiday, permissions = [], now = new Date(), grace = 10, tz }) {
  const out = { date, status: null, late_minutes: 0, early_minutes: 0, worked_minutes: 0, scheduled_minutes: 0, excused_minutes: 0 };
  const inAt = att && att.check_in ? new Date(att.check_in) : null;
  const outAt = att && att.check_out ? new Date(att.check_out) : null;
  if (inAt && outAt) out.worked_minutes = Math.max(0, minutesBetween(inAt, outAt));
  if (holiday) { out.status = inAt ? 'extra' : 'holiday'; out.holiday = holiday.name; return out; }
  if (leave) { out.status = inAt ? 'extra' : 'leave'; out.leave_type = leave.leave_type; return out; }
  if (!entry || entry.kind !== 'shift') { out.status = inAt ? 'extra' : entry ? 'off' : 'unscheduled'; return out; }

  const w = shiftWindow(date, entry.start_time, entry.end_time, tz);
  out.scheduled_minutes = shiftMinutes(entry.start_time, entry.end_time);
  out.shift_start = w.start.toISOString(); out.shift_end = w.end.toISOString();
  // دقائق الاستئذان المعتمد (بتوقيت اليوم نفسه)
  const perms = permissions.map((p) => { const s = zoned(date, p.from_time, tz).getTime(); return [s, s + shiftMinutes(p.from_time, p.to_time) * 60000]; });
  const excused = (a, b) => perms.reduce((t, [s, e]) => t + overlap(a, b, s, e), 0) / 60000;

  if (!inAt) {
    if (now < w.start) out.status = 'upcoming';
    else if (now < w.end) out.status = 'not_in';
    else if (excused(w.start.getTime(), w.end.getTime()) >= out.scheduled_minutes - 1) { out.status = 'leave'; out.excused_minutes = out.scheduled_minutes; }
    else out.status = 'absent';
    return out;
  }
  const lateRaw = minutesBetween(w.start, inAt);
  if (lateRaw > grace) {
    const ex = Math.round(excused(w.start.getTime(), inAt.getTime()));
    out.excused_minutes += Math.min(ex, lateRaw);
    out.late_minutes = Math.max(0, lateRaw - ex);
  }
  if (outAt) {
    const earlyRaw = minutesBetween(outAt, w.end);
    if (earlyRaw > grace) {
      const ex = Math.round(excused(outAt.getTime(), w.end.getTime()));
      out.excused_minutes += Math.min(ex, earlyRaw);
      out.early_minutes = Math.max(0, earlyRaw - ex);
    }
    out.status = out.late_minutes > 0 ? 'late' : 'present';
  } else if (now.getTime() > w.end.getTime() + 2 * 3600000) {
    out.status = 'missing_out';
  } else {
    out.status = out.late_minutes > 0 ? 'late' : 'in_progress';
  }
  return out;
}

// ───────────── رمز QR ─────────────
function kioskSecret(appSecret, keyHash) { return crypto.createHmac('sha256', String(appSecret)).update('kiosk:' + keyHash).digest(); }
function hashKey(key) { return crypto.createHash('sha256').update(String(key)).digest('hex'); }
function windowOf(t, seconds) { return Math.floor(t / (seconds * 1000)); }
function tokenFor(secret, w) { return w.toString(36) + '.' + crypto.createHmac('sha256', secret).update('t' + w).digest('base64url').slice(0, 22); }
function codeFor(secret, w) { const h = crypto.createHmac('sha256', secret).update('c' + w).digest(); return String(h.readUInt32BE(0) % 1000000).padStart(6, '0'); }
function currentQr(secret, seconds, now = Date.now()) {
  const w = windowOf(now, seconds);
  return { token: tokenFor(secret, w), code: codeFor(secret, w), expires_in: Math.ceil(((w + 1) * seconds * 1000 - now) / 1000) };
}
/** يقبل الرمز الحالي أو السابق فقط. */
function verifyQr(secret, seconds, input, now = Date.now()) {
  const s = String(input || '').trim();
  if (!s) return false;
  const w = windowOf(now, seconds);
  const eq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  for (const x of [w, w - 1]) {
    if (/^\d{6}$/.test(s) ? eq(s, codeFor(secret, x)) : eq(s, tokenFor(secret, x))) return true;
  }
  return false;
}

// ───────────── بيانات مساعدة ─────────────
async function ensureDefaultShifts(db, setSetting) {
  const done = await db.prepare("SELECT value FROM schema_meta WHERE key = 'hr_shifts_seeded'").get();
  if (done) return;
  const n = (await db.prepare('SELECT COUNT(*) c FROM hr_shifts').get()).c;
  if (!Number(n)) {
    let i = 0; let friday = null;
    for (const s of DEFAULT_SHIFTS) {
      const r = await db.prepare('INSERT INTO hr_shifts (name, start_time, end_time, color, sort_order) VALUES (?, ?, ?, ?, ?)').run(s.name, s.start_time, s.end_time, s.color, i++);
      if (s.name.includes('الجمعة')) friday = Number(r.lastInsertRowid);
    }
    if (friday) await setSetting(db, 0, 'hr_friday_shift_id', String(friday));
  }
  await db.prepare("INSERT INTO schema_meta (key, value) VALUES ('hr_shifts_seeded', '1') ON CONFLICT(key) DO NOTHING").run();
}

/** الإجازات والاستئذانات المعتمدة والإجازات الرسمية في فترة. */
async function contextFor(db, from, to, employeeIds = null) {
  const holidays = await db.prepare('SELECT id, name, start_date, end_date FROM hr_holidays WHERE start_date <= ? AND end_date >= ? ORDER BY start_date').all(to, from);
  const reqs = await db.prepare("SELECT employee_id, type, data FROM hr_requests WHERE status = 'approved' AND type IN ('leave','permission')").all();
  const leaves = {}; const perms = {};
  for (const r of reqs) {
    if (employeeIds && !employeeIds.includes(r.employee_id)) continue;
    const d = parseJSON(r.data, {});
    if (r.type === 'leave' && d.start_date <= to && d.end_date >= from) {
      // الأيام المعتمدة قد تكون أقل من المطلوب: نأخذ أول N يوماً من البداية
      const lastDay = d.requested_days && d.days < d.requested_days ? addDays(d.start_date, d.days - 1) : d.end_date;
      for (let x = d.start_date; x <= lastDay; x = addDays(x, 1)) if (x >= from && x <= to) (leaves[r.employee_id] ||= {})[x] = { leave_type: d.leave_type };
    }
    if (r.type === 'permission' && d.date >= from && d.date <= to) ((perms[r.employee_id] ||= {})[d.date] ||= []).push({ from_time: d.from_time, to_time: d.to_time });
  }
  const holidayOn = (date) => holidays.find((h) => h.start_date <= date && h.end_date >= date) || null;
  return { holidays, leaves, perms, holidayOn };
}

function settingsOf(s) {
  const n = (v, d) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : d);
  return {
    tz: s.hr_timezone || 'Asia/Aden',
    grace: n(s.hr_grace_minutes, 10),
    qrSeconds: Math.min(300, Math.max(15, n(s.hr_qr_seconds, 30))),
    weekStartDow: n(s.hr_week_start, 6),
    fridayShiftId: n(s.hr_friday_shift_id, null),
    deductLate: s.hr_deduct_late !== '0',
    deductAbsence: s.hr_deduct_absence !== '0',
  };
}

/**
 * ملخص شهري لموظف مع الخصومات التقديرية.
 * salary: إجمالي الراتب الشهري أو null. اليومي = الإجمالي / 30، والدقيقة = اليومي / دقائق وردية اليوم.
 */
function summarize(days, { salary = null, deductLate = true, deductAbsence = true } = {}) {
  const s = { scheduled: 0, present: 0, late_days: 0, late_minutes: 0, early_minutes: 0, absent: 0, leave: 0, unpaid_leave: 0, holiday: 0, missing_out: 0, worked_minutes: 0, extra: 0 };
  let dLate = 0; let dAbs = 0;
  const daily = salary ? salary / 30 : 0;
  for (const d of days) {
    if (d.scheduled_minutes) s.scheduled += 1;
    s.worked_minutes += d.worked_minutes || 0;
    if (d.status === 'present' || d.status === 'late' || d.status === 'in_progress' || d.status === 'missing_out') s.present += 1;
    if (d.status === 'missing_out') s.missing_out += 1;
    if (d.status === 'extra') s.extra += 1;
    if (d.late_minutes) { s.late_days += 1; s.late_minutes += d.late_minutes; }
    s.early_minutes += d.early_minutes || 0;
    if (d.status === 'absent') { s.absent += 1; dAbs += daily; }
    if (d.status === 'leave') { s.leave += 1; if (d.leave_type === 'unpaid') { s.unpaid_leave += 1; dAbs += daily; } }
    if (d.status === 'holiday') s.holiday += 1;
    if (daily && d.scheduled_minutes && (d.late_minutes || d.early_minutes)) dLate += (d.late_minutes + d.early_minutes) * (daily / d.scheduled_minutes);
  }
  if (salary) {
    s.deduction = {
      daily_rate: Math.round(daily),
      late: deductLate ? Math.round(dLate) : 0,
      absence: deductAbsence ? Math.round(dAbs) : 0,
    };
    s.deduction.total = s.deduction.late + s.deduction.absence;
  }
  return s;
}

module.exports = {
  DEFAULT_SHIFTS, COLORS, DAY_NAMES, STATUS_LABEL, isDate, isTime,
  local, zoned, addDays, dow, weekStart, shiftMinutes, shiftWindow, minutesBetween, evaluateDay,
  kioskSecret, hashKey, currentQr, verifyQr, ensureDefaultShifts, contextFor, settingsOf, summarize,
};
