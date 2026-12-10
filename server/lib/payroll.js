'use strict';
/* مسيّر الرواتب الشهري: حساب المستحق من العقد، خصومات الحضور المعتمدة، أقساط السلف، والإضافات/الخصومات اليدوية.
   النظام لا يصرف الرواتب: يُراجَع المسيّر ويُعتمد ثم يُصدَّر إلى نظام المحاسبة. */
const C = require('./contracts');

const STATUS_LABEL = { draft: 'مسودة', approved: 'معتمد' };

const isPeriod = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
function periodRange(period) {
  const y = Number(period.slice(0, 4)); const m = Number(period.slice(5, 7));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}`, days };
}
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/** أيام الاستحقاق: تداخل مدة العقد مع الشهر. شهر كامل = كل أيام الشهر. */
function paidDays(contract, range) {
  const start = contract.start_date && contract.start_date > range.from ? contract.start_date : range.from;
  const end = contract.end_date && contract.end_date < range.to ? contract.end_date : range.to;
  return end < start ? 0 : dayDiff(start, end) + 1;
}

/** العقد الساري خلال الشهر (الأحدث إن تعدد). */
function pickContract(contracts, range) {
  const ok = contracts.filter((c) => ['active', 'ended', 'terminated'].includes(c.status) && c.basic_salary != null
    && (!c.start_date || c.start_date <= range.to) && (!c.end_date || c.end_date >= range.from));
  ok.sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '') || b.id - a.id);
  return ok[0] || null;
}

/** المستحق الشهري من العقد مع التناسب للأيام. */
function grossOf(contract, range) {
  const allowances = C.allowancesOf(contract).map((a) => ({ name: a.name, amount: Number(a.amount) || 0 }));
  const basic = Number(contract.basic_salary) || 0;
  const allowTotal = allowances.reduce((t, a) => t + a.amount, 0);
  const days = paidDays(contract, range);
  const ratio = days >= range.days ? 1 : days / range.days;
  return {
    monthly_basic: basic, monthly_allowances: allowTotal, allowances,
    paid_days: Math.min(days, range.days), period_days: range.days,
    basic: r2(basic * ratio), allowances_total: r2(allowTotal * ratio), gross: r2((basic + allowTotal) * ratio),
  };
}

/** أقساط السلف المستحقة: السلف المعتمدة ناقص ما خُصم في مسيّرات معتمدة سابقة. */
function suggestAdvances(requests, paidBefore) {
  const out = [];
  for (const r of requests) {
    const amount = Number(r.data.amount) || 0;
    const inst = Math.max(1, Number(r.data.installments) || 1);
    const remaining = r2(amount - (paidBefore[r.id] || 0));
    if (remaining <= 0) continue;
    out.push({ request_id: r.id, reference: r.reference, amount, installments: inst, remaining, due: r2(Math.min(remaining, amount / inst)) });
  }
  return out;
}

/** يوزّع مبلغ خصم السلف (التلقائي أو المعدّل) على السلف بالأقدم أولاً دون تجاوز المتبقي. */
function allocateAdvances(advances, total) {
  let left = r2(total);
  return advances.map((a) => {
    const take = r2(Math.max(0, Math.min(a.remaining, left)));
    left = r2(left - take);
    return { request_id: a.request_id, reference: a.reference, amount: take, remaining_before: a.remaining };
  }); // نُبقي السلف المفتوحة بمبلغ صفر لتبقى قابلة للتعديل
}

/** صافي سطر المسيّر بعد التعديلات. */
function finalize(line) {
  const attendance = line.attendance_override != null ? Number(line.attendance_override) : Number(line.late_deduction) + Number(line.absence_deduction);
  const advance = line.advance_override != null ? Number(line.advance_override) : Number(line.advance_suggested);
  const net = r2(Number(line.gross) + Number(line.bonus || 0) - attendance - advance - Number(line.other_deduction || 0));
  return { attendance_deduction: r2(attendance), advance_deduction: r2(advance), net };
}

module.exports = { STATUS_LABEL, isPeriod, periodRange, paidDays, pickContract, grossOf, suggestAdvances, allocateAdvances, finalize, r2 };
