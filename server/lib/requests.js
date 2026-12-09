'use strict';
/* طلبات الموظفين: الأنواع وحقولها، التحقق، الحالات، رصيد الإجازة.
   الشكاوى والتظلمات «سرية»: لا يطّلع عليها في لوحة التحكم إلا من يملك صلاحية إدارة الموارد البشرية.
   الطلب مرتبط باسم الموظف دائماً (ليس مجهولاً). */
const { HrError, today, parseJSON } = require('./hr');

const STATUS = {
  pending: 'جديد', in_review: 'قيد المراجعة', approved: 'مقبول', rejected: 'مرفوض', completed: 'مكتمل', cancelled: 'ملغى',
};
const OPEN = ['pending', 'in_review'];
const FINAL = ['approved', 'rejected', 'completed', 'cancelled'];

const LEAVE_TYPES = {
  annual: 'سنوية', sick: 'مرضية', emergency: 'اضطرارية', unpaid: 'بدون راتب', marriage: 'زواج', bereavement: 'وفاة قريب', maternity: 'أمومة', hajj: 'حج', other: 'أخرى',
};

/* outcome: approval → مقبول/مرفوض ، service → مكتمل/مرفوض */
const TYPES = {
  leave: {
    label: 'طلب إجازة', icon: 'calendar', outcome: 'approval', hint: 'إجازة سنوية أو مرضية أو اضطرارية وغيرها',
    attachment: 'للإجازة المرضية أرفق التقرير الطبي',
    fields: [
      { key: 'leave_type', label: 'نوع الإجازة', type: 'select', required: true, options: LEAVE_TYPES },
      { key: 'start_date', label: 'من تاريخ', type: 'date', required: true },
      { key: 'end_date', label: 'إلى تاريخ', type: 'date', required: true },
      { key: 'substitute', label: 'الزميل البديل أثناء الإجازة', type: 'text', max: 80 },
    ],
    details: { label: 'ملاحظات', required: false },
  },
  permission: {
    label: 'استئذان', icon: 'clock', outcome: 'approval', hint: 'مغادرة مؤقتة أو تأخر عن الدوام لساعات',
    fields: [
      { key: 'date', label: 'التاريخ', type: 'date', required: true },
      { key: 'from_time', label: 'من الساعة', type: 'time', required: true },
      { key: 'to_time', label: 'إلى الساعة', type: 'time', required: true },
    ],
    details: { label: 'سبب الاستئذان', required: true },
  },
  advance: {
    label: 'طلب سلفة', icon: 'wallet', outcome: 'approval', hint: 'سلفة على الراتب تُسدَّد بأقساط',
    fields: [
      { key: 'amount', label: 'المبلغ المطلوب', type: 'number', required: true, min: 1, max: 100000000 },
      { key: 'installments', label: 'عدد الأقساط الشهرية', type: 'number', required: true, min: 1, max: 24, integer: true },
    ],
    details: { label: 'سبب الطلب', required: true },
  },
  letter: {
    label: 'خطاب أو شهادة', icon: 'file', outcome: 'service', hint: 'تعريف بالراتب، تعريف عمل، شهادة خبرة',
    fields: [
      { key: 'letter_type', label: 'نوع الخطاب', type: 'select', required: true, options: { salary: 'تعريف بالراتب', employment: 'تعريف بالعمل', experience: 'شهادة خبرة', other: 'أخرى' } },
      { key: 'addressed_to', label: 'الجهة الموجَّه إليها', type: 'text', required: true, max: 120 },
    ],
    details: { label: 'ملاحظات', required: false },
  },
  shift_swap: {
    label: 'تبديل دوام', icon: 'refresh', outcome: 'approval', hint: 'تبديل وردية مع زميل',
    fields: [
      { key: 'date', label: 'تاريخ الوردية', type: 'date', required: true },
      { key: 'colleague', label: 'الزميل', type: 'text', required: true, max: 80 },
    ],
    details: { label: 'التفاصيل', required: false },
  },
  data_update: {
    label: 'تحديث بيانات', icon: 'edit', outcome: 'service', hint: 'رقم جوال، عنوان، حالة اجتماعية، حساب بنكي…',
    attachment: 'أرفق ما يثبت التغيير إن وُجد',
    fields: [
      { key: 'field', label: 'البيان المطلوب تحديثه', type: 'select', required: true, options: { phone: 'رقم الجوال', address: 'العنوان', marital_status: 'الحالة الاجتماعية', emergency: 'جهة الطوارئ', bank: 'الحساب البنكي', qualification: 'المؤهل', id: 'الهوية', other: 'أخرى' } },
      { key: 'new_value', label: 'القيمة الجديدة', type: 'text', required: true, max: 200 },
    ],
    details: { label: 'ملاحظات', required: false },
  },
  complaint: {
    label: 'شكوى', icon: 'alert', outcome: 'service', confidential: true, hint: 'تطّلع عليها إدارة الموارد البشرية فقط',
    attachment: 'أرفق ما يدعم الشكوى إن وُجد',
    fields: [
      { key: 'category', label: 'تتعلق بـ', type: 'select', required: true, options: { colleague: 'زميل', manager: 'مسؤول مباشر', environment: 'بيئة العمل', customer: 'عميل', policy: 'إجراء أو نظام', other: 'أخرى' } },
      { key: 'incident_date', label: 'تاريخ الواقعة', type: 'date' },
    ],
    details: { label: 'تفاصيل الشكوى', required: true },
  },
  grievance: {
    label: 'تظلّم', icon: 'shield', outcome: 'service', confidential: true, hint: 'اعتراض على قرار أو جزاء أو تقييم',
    attachment: 'أرفق القرار أو ما يدعم التظلّم إن وُجد',
    fields: [
      { key: 'subject', label: 'موضوع التظلّم', type: 'select', required: true, options: { decision: 'قرار إداري', penalty: 'جزاء أو خصم', evaluation: 'تقييم أداء', salary: 'الراتب أو المستحقات', schedule: 'جدول الدوام', other: 'أخرى' } },
      { key: 'decision_date', label: 'تاريخ القرار', type: 'date' },
    ],
    details: { label: 'أسباب التظلّم وما تطلبه', required: true },
  },
  suggestion: {
    label: 'اقتراح', icon: 'idea', outcome: 'service', hint: 'فكرة لتحسين العمل أو الخدمة',
    fields: [],
    details: { label: 'الاقتراح', required: true },
  },
  other: {
    label: 'طلب آخر', icon: 'message', outcome: 'service', hint: 'أي خدمة أخرى',
    fields: [{ key: 'title', label: 'عنوان الطلب', type: 'text', required: true, max: 120 }],
    details: { label: 'التفاصيل', required: true },
  },
};

const MAX_ATTACHMENT = 2 * 1024 * 1024;
const MAX_LEAVE_DAYS = 120;

function outcomes(type) { return TYPES[type] && TYPES[type].outcome === 'approval' ? ['approved', 'rejected'] : ['completed', 'rejected']; }
function isConfidential(type) { return !!(TYPES[type] && TYPES[type].confidential); }
const CONFIDENTIAL_TYPES = Object.keys(TYPES).filter(isConfidential);

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
function dayDiff(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }

/** يتحقق من بيانات الطلب ويعيد { data, details }. */
function cleanRequest(type, body) {
  const def = TYPES[type];
  if (!def) throw new HrError('نوع الطلب غير معروف');
  const src = (body && typeof body.data === 'object' && body.data) || {};
  const data = {};
  for (const f of def.fields) {
    let v = src[f.key];
    if (v == null || String(v).trim() === '') {
      if (f.required) throw new HrError(`${f.label}: هذا الحقل مطلوب`);
      continue;
    }
    if (f.type === 'number') {
      v = Number(String(v).replace(/[,٬\s]/g, '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
      if (!Number.isFinite(v) || v < f.min || v > f.max || (f.integer && !Number.isInteger(v))) throw new HrError(`${f.label}: قيمة غير صحيحة`);
    } else if (f.type === 'date') {
      v = String(v); if (!isDate(v)) throw new HrError(`${f.label}: تاريخ غير صحيح`);
    } else if (f.type === 'time') {
      v = String(v); if (!isTime(v)) throw new HrError(`${f.label}: وقت غير صحيح`);
    } else if (f.type === 'select') {
      v = String(v); if (!Object.prototype.hasOwnProperty.call(f.options, v)) throw new HrError(`${f.label}: اختيار غير صحيح`);
    } else {
      v = String(v).trim().replace(/\s+/g, ' ');
      if (v.length > (f.max || 200)) throw new HrError(`${f.label}: النص طويل جداً`);
    }
    data[f.key] = v;
  }
  const details = String((body && body.details) || '').trim().slice(0, 4000);
  if (def.details.required && details.length < 3) throw new HrError(`${def.details.label}: هذا الحقل مطلوب`);

  const t = today();
  if (type === 'leave') {
    const n = dayDiff(data.start_date, data.end_date);
    if (n < 0) throw new HrError('تاريخ نهاية الإجازة قبل تاريخ بدايتها');
    if (n + 1 > MAX_LEAVE_DAYS) throw new HrError(`مدة الإجازة أطول من ${MAX_LEAVE_DAYS} يوماً`);
    if (dayDiff(data.start_date, t) > 30) throw new HrError('لا يمكن طلب إجازة بدأت قبل أكثر من 30 يوماً');
    data.days = n + 1;
  }
  if (type === 'permission') {
    if (data.to_time <= data.from_time) throw new HrError('وقت النهاية يجب أن يكون بعد وقت البداية');
    if (dayDiff(data.date, t) > 7) throw new HrError('لا يمكن طلب استئذان لتاريخ مضى عليه أكثر من أسبوع');
  }
  if (type === 'shift_swap' && data.date < t) throw new HrError('تاريخ الوردية مضى');
  return { data, details: details || null };
}

function fmtD(d) { return d ? d.split('-').reverse().join('/') : ''; }
/** وصف مختصر للطلب في القوائم. */
function describe(type, data) {
  const d = data || {};
  const def = TYPES[type] || {};
  const opt = (k) => { const f = (def.fields || []).find((x) => x.key === k); return f && f.options ? f.options[d[k]] || d[k] : d[k]; };
  switch (type) {
    case 'leave': return `${opt('leave_type')} · ${d.days} ${d.days > 2 && d.days < 11 ? 'أيام' : 'يوم'} · ${fmtD(d.start_date)} — ${fmtD(d.end_date)}`;
    case 'permission': return `${fmtD(d.date)} · ${d.from_time} — ${d.to_time}`;
    case 'advance': return `${Number(d.amount).toLocaleString('en-US')} · ${d.installments} ${d.installments > 2 && d.installments < 11 ? 'أقساط' : 'قسط'}`;
    case 'letter': return `${opt('letter_type')} · إلى ${d.addressed_to}`;
    case 'shift_swap': return `${fmtD(d.date)} · مع ${d.colleague}`;
    case 'data_update': return `${opt('field')}: ${d.new_value}`;
    case 'complaint': return `تتعلق بـ: ${opt('category')}`;
    case 'grievance': return `بشأن: ${opt('subject')}`;
    case 'other': return d.title || '';
    default: return '';
  }
}

function summaryOut(r) {
  const data = typeof r.data === 'string' ? parseJSON(r.data, {}) : (r.data || {});
  const out = {
    id: r.id, reference: r.reference, type: r.type, type_label: (TYPES[r.type] || {}).label || r.type,
    status: r.status, status_label: STATUS[r.status] || r.status, summary: describe(r.type, data),
    created_at: r.created_at, updated_at: r.updated_at,
  };
  if (r.employee_name !== undefined) { out.employee_id = r.employee_id; out.employee_name = r.employee_name; out.employee_number = r.employee_number; out.department_name = r.department_name || null; }
  if (r.has_attachment !== undefined) out.has_attachment = !!r.has_attachment;
  if (r.comments !== undefined) out.comments = Number(r.comments) || 0;
  return out;
}

function detailOut(r) {
  return {
    ...summaryOut(r),
    data: parseJSON(r.data, {}), details: r.details,
    attachment: r.attachment_size ? { name: r.attachment_name, mime: r.attachment_mime, size: r.attachment_size } : null,
    decision_note: r.decision_note, decided_at: r.decided_at, decided_by_name: r.decided_by_name || null,
    confidential: isConfidential(r.type), outcomes: outcomes(r.type),
  };
}

async function nextReference(db) {
  const year = new Date().getFullYear();
  const prefix = `RQ-${year}-`;
  const row = await db.prepare('SELECT reference FROM hr_requests WHERE reference LIKE ? ORDER BY reference DESC LIMIT 1').get(prefix + '%');
  const n = row ? Number(String(row.reference).slice(prefix.length)) + 1 : 1;
  return prefix + String(n).padStart(4, '0');
}

/** رصيد الإجازة السنوية: المستحق من العقد الساري (أو الإعداد الافتراضي)، والمعتمد والمعلّق في السنة الحالية. */
async function leaveBalance(db, employeeId, settings) {
  const c = await db.prepare("SELECT annual_leave_days FROM hr_contracts WHERE employee_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(employeeId);
  const fallback = Number(settings && settings.hr_annual_leave_days);
  const entitled = c && c.annual_leave_days != null ? Number(c.annual_leave_days) : (Number.isFinite(fallback) && fallback > 0 ? fallback : null);
  const year = String(new Date().getFullYear());
  const rows = await db.prepare("SELECT status, data FROM hr_requests WHERE employee_id = ? AND type = 'leave' AND status IN ('approved','pending','in_review')").all(employeeId);
  let used = 0; let pending = 0;
  for (const r of rows) {
    const d = parseJSON(r.data, {});
    if (d.leave_type !== 'annual' || String(d.start_date || '').slice(0, 4) !== year) continue;
    if (r.status === 'approved') used += Number(d.days) || 0; else pending += Number(d.days) || 0;
  }
  return { year: Number(year), entitled, used, pending, remaining: entitled == null ? null : entitled - used };
}

/** الأنواع بصيغة تصلح للواجهة. */
function catalog() {
  return Object.entries(TYPES).map(([key, t]) => ({
    key, label: t.label, icon: t.icon, hint: t.hint, confidential: !!t.confidential, attachment: t.attachment || null,
    fields: t.fields, details: t.details, outcomes: outcomes(key),
  }));
}

module.exports = {
  STATUS, OPEN, FINAL, TYPES, LEAVE_TYPES, CONFIDENTIAL_TYPES, MAX_ATTACHMENT,
  outcomes, isConfidential, cleanRequest, describe, summaryOut, detailOut, nextReference, leaveBalance, catalog, dayDiff,
};
