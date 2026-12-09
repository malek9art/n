'use strict';
/* الموارد البشرية: الملف الوظيفي، المستندات، العقود، والتنبيهات. */
const { now, getSettings, parseJSON } = require('../db');
const C = require('./contracts');

class HrError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROFILE_FIELDS = {
  national_id: { max: 40 }, id_type: { list: Object.keys(C.ID_TYPES) }, id_expiry: { date: true }, birth_date: { date: true },
  gender: { list: ['male', 'female'] }, nationality: { max: 60 }, marital_status: { list: ['single', 'married', 'divorced', 'widowed'] },
  phone: { max: 30, phone: true }, whatsapp: { max: 30, phone: true }, email: { max: 120, email: true }, address: { max: 300 },
  emergency_name: { max: 120 }, emergency_phone: { max: 30, phone: true }, emergency_relation: { max: 60 },
  hire_date: { date: true }, qualification: { max: 200 }, manager_id: { int: true }, bank_name: { max: 120 }, bank_account: { max: 60 }, notes: { max: 2000 },
};
const PROFILE_LABEL = {
  national_id: 'رقم الهوية', id_type: 'نوع الهوية', id_expiry: 'تاريخ انتهاء الهوية', birth_date: 'تاريخ الميلاد', gender: 'الجنس', nationality: 'الجنسية',
  marital_status: 'الحالة الاجتماعية', phone: 'رقم الجوال', whatsapp: 'رقم الواتساب', email: 'البريد الإلكتروني', address: 'العنوان',
  emergency_name: 'اسم جهة الطوارئ', emergency_phone: 'هاتف الطوارئ', emergency_relation: 'صلة القرابة', hire_date: 'تاريخ التعيين',
  qualification: 'المؤهل', manager_id: 'المدير المباشر', bank_name: 'البنك', bank_account: 'رقم الحساب البنكي', notes: 'ملاحظات',
};
const DOC_KINDS = {
  id_front: 'الهوية (الوجه الأمامي)', id_back: 'الهوية (الوجه الخلفي)', passport: 'جواز السفر', residence: 'الإقامة', photo: 'صورة شخصية',
  certificate: 'شهادة / مؤهل', cv: 'السيرة الذاتية', signed_contract: 'عقد موقّع', medical: 'شهادة صحية', other: 'مستند آخر',
};

function validDate(s) { return DATE_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')); }

/** يتحقق من حقول الملف الوظيفي المرسلة (الموجودة فقط). */
function cleanProfile(b) {
  const out = {};
  for (const [k, spec] of Object.entries(PROFILE_FIELDS)) {
    if (!(k in b)) continue;
    let v = b[k];
    if (v == null || v === '') { out[k] = null; continue; }
    if (typeof v !== 'string' && typeof v !== 'number') throw new HrError(`${PROFILE_LABEL[k]} غير صالح`);
    v = String(v).trim();
    if (spec.int) { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new HrError(`${PROFILE_LABEL[k]} غير صالح`); out[k] = n; continue; }
    if (spec.date && !validDate(v)) throw new HrError(`${PROFILE_LABEL[k]}: صيغة التاريخ غير صحيحة`);
    if (spec.list && !spec.list.includes(v)) throw new HrError(`${PROFILE_LABEL[k]} غير صالح`);
    if (spec.max && v.length > spec.max) throw new HrError(`${PROFILE_LABEL[k]} أطول من المسموح`);
    if (spec.phone && !/^\+?[\d\s-]{6,20}$/.test(v)) throw new HrError(`${PROFILE_LABEL[k]}: أدخل أرقاماً فقط`);
    if (spec.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HrError(`${PROFILE_LABEL[k]} غير صحيح`);
    out[k] = v;
  }
  return out;
}

async function saveProfile(db, employeeId, fields) {
  const keys = Object.keys(fields);
  const exists = await db.prepare('SELECT 1 FROM hr_profiles WHERE employee_id = ?').get(employeeId);
  if (!exists) {
    await db.prepare(`INSERT INTO hr_profiles (employee_id${keys.map((k) => ', ' + k).join('')}, updated_at) VALUES (?${keys.map(() => ', ?').join('')}, ?)`)
      .run(employeeId, ...keys.map((k) => fields[k]), now());
  } else if (keys.length) {
    await db.prepare(`UPDATE hr_profiles SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE employee_id = ?`)
      .run(...keys.map((k) => fields[k]), now(), employeeId);
  }
}

// ───────────── contracts ─────────────
const SALARY_KEYS = ['basic_salary', 'allowances'];

function contractOut(c, { hideSalary = false } = {}) {
  const allowances = C.allowancesOf(c);
  const total = c.basic_salary == null ? null : Number(c.basic_salary) + allowances.reduce((t, a) => t + Number(a.amount), 0);
  const out = {
    id: c.id, reference: c.reference, employee_id: c.employee_id, kind: c.kind, kind_label: C.KIND_LABEL[c.kind], status: c.status, status_label: C.STATUS_LABEL[c.status],
    job_title: c.job_title, department_id: c.department_id, work_location: c.work_location, start_date: c.start_date, end_date: c.end_date,
    probation_months: c.probation_months, currency: c.currency, currency_label: C.CURRENCIES[c.currency] || c.currency,
    weekly_hours: c.weekly_hours, annual_leave_days: c.annual_leave_days, notice_days: c.notice_days, extra_terms: c.extra_terms,
    previous_id: c.previous_id, signed_document_id: c.signed_document_id, end_reason: c.end_reason,
    activated_at: c.activated_at, ended_at: c.ended_at, created_at: c.created_at, updated_at: c.updated_at,
    has_salary: c.basic_salary != null,
    salary_hidden: hideSalary,
    probation_end: Number(c.probation_months) > 0 ? addMonths(c.start_date, Number(c.probation_months)) : null,
  };
  if (c.employee_name) { out.employee_name = c.employee_name; out.employee_number = c.employee_number; }
  if (c.department_name !== undefined) out.department_name = c.department_name;
  if (!hideSalary) { out.basic_salary = c.basic_salary; out.allowances = allowances; out.total_salary = total; }
  return out;
}

function addMonths(date, n) {
  if (!date) return null;
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
const today = () => new Date().toISOString().slice(0, 10);
function addDays(date, n) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysUntil(date) { return Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 86400000); }

async function nextContractReference(db) {
  const year = new Date().getFullYear();
  const prefix = `CT-${year}-`;
  const row = await db.prepare('SELECT reference FROM hr_contracts WHERE reference LIKE ? ORDER BY reference DESC LIMIT 1').get(prefix + '%');
  const n = row ? Number(String(row.reference).slice(prefix.length)) + 1 : 1;
  return prefix + String(n).padStart(4, '0');
}

/** يتحقق من بيانات العقد. canSalary: هل يُسمح بتعديل الراتب. */
function cleanContract(b, { partial = false, canSalary = false, defaults = {} } = {}) {
  const out = {};
  const has = (k) => k in b;
  const s = (k, max, label) => {
    if (!has(k)) return;
    const v = b[k] == null ? '' : String(b[k]).trim();
    if (v.length > max) throw new HrError(`${label} أطول من المسموح`);
    out[k] = v || null;
  };
  const n = (k, min, max, label) => {
    if (!has(k)) return;
    if (b[k] == null || b[k] === '') { out[k] = null; return; }
    const v = Number(b[k]);
    if (!Number.isFinite(v) || v < min || v > max) throw new HrError(`${label} غير صالح`);
    out[k] = v;
  };
  if (has('kind') || !partial) {
    if (!Object.keys(C.KIND_LABEL).includes(b.kind)) throw new HrError('اختر نوع العقد');
    out.kind = b.kind;
  }
  s('job_title', 120, 'المسمى الوظيفي');
  s('work_location', 200, 'مقر العمل');
  s('extra_terms', 4000, 'الشروط الخاصة');
  if (has('department_id')) out.department_id = b.department_id ? Number(b.department_id) : null;
  for (const k of ['start_date', 'end_date']) {
    if (!has(k)) continue;
    if (!b[k]) { out[k] = null; continue; }
    if (!validDate(String(b[k]))) throw new HrError(k === 'start_date' ? 'تاريخ بداية العقد غير صحيح' : 'تاريخ نهاية العقد غير صحيح');
    out[k] = String(b[k]);
  }
  if (!partial && !out.start_date) throw new HrError('تاريخ بداية العقد مطلوب');
  n('probation_months', 0, 12, 'مدة التجربة');
  n('weekly_hours', 1, 84, 'ساعات العمل الأسبوعية');
  n('annual_leave_days', 0, 90, 'أيام الإجازة السنوية');
  n('notice_days', 0, 180, 'مدة الإخطار');
  if (has('currency')) { if (!Object.keys(C.CURRENCIES).includes(b.currency)) throw new HrError('العملة غير صالحة'); out.currency = b.currency; }
  if (canSalary) {
    n('basic_salary', 0, 1e9, 'الراتب الأساسي');
    if (has('allowances')) {
      const list = Array.isArray(b.allowances) ? b.allowances : [];
      if (list.length > 12) throw new HrError('عدد البدلات كبير جداً');
      out.allowances = JSON.stringify(list.map((a) => ({ name: String(a && a.name || '').trim().slice(0, 60), amount: Number(a && a.amount) }))
        .filter((a) => a.name || a.amount).map((a) => {
          if (!a.name) throw new HrError('أدخل اسم كل بدل');
          if (!Number.isFinite(a.amount) || a.amount <= 0 || a.amount > 1e9) throw new HrError(`قيمة البدل «${a.name}» غير صحيحة`);
          return a;
        }));
    }
  }
  if (!partial) {
    for (const [k, v] of Object.entries(defaults)) if (out[k] == null) out[k] = v;
    if (out.probation_months == null) out.probation_months = 0;
  }
  return out;
}

function checkContractDates(c) {
  if (C.FIXED_KINDS.includes(c.kind) && !c.end_date) throw new HrError('العقد المؤقت وعقد التجربة يحتاجان تاريخ نهاية');
  if (c.end_date && c.start_date && c.end_date < c.start_date) throw new HrError('تاريخ النهاية يجب أن يكون بعد تاريخ البداية');
}

async function contractWithNames(db, id) {
  return db.prepare(`SELECT c.*, e.full_name AS employee_name, e.employee_number, d.name AS department_name FROM hr_contracts c
                     JOIN employees e ON e.id = c.employee_id LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = ?`).get(id);
}

/** مستند العقد الكامل للعرض والطباعة. */
async function contractDocument(db, id, { hideSalary = false } = {}) {
  const c = await contractWithNames(db, id);
  if (!c) throw new HrError('العقد غير موجود', 404);
  const employee = await db.prepare('SELECT * FROM employees WHERE id = ?').get(c.employee_id);
  const profile = await db.prepare('SELECT * FROM hr_profiles WHERE employee_id = ?').get(c.employee_id);
  const settings = await getSettings(db, 0);
  const doc = C.renderContract({ contract: c, employee, profile, department: c.department_name, settings, hideSalary });
  return { contract: contractOut(c, { hideSalary }), document: doc };
}

// ───────────── overview & alerts ─────────────
async function alerts(db, { within = 30 } = {}) {
  const t = today(); const limit = addDays(t, within);
  const out = [];
  const emp = await db.prepare('SELECT id, full_name, employee_number FROM employees WHERE is_active = 1').all();
  const byId = new Map(emp.map((e) => [e.id, e]));
  const active = await db.prepare("SELECT * FROM hr_contracts WHERE status = 'active'").all();
  const withContract = new Set(active.map((c) => c.employee_id));
  for (const c of active) {
    const e = byId.get(c.employee_id); if (!e) continue;
    if (c.end_date && c.end_date <= limit) out.push({ type: 'contract_end', severity: c.end_date < t ? 'danger' : 'warning', employee_id: e.id, employee_name: e.full_name, contract_id: c.id, date: c.end_date, days: daysUntil(c.end_date), text: c.end_date < t ? `انتهى عقد ${e.full_name} (${c.reference}) ولم يُجدَّد` : `ينتهي عقد ${e.full_name} (${c.reference}) خلال ${daysUntil(c.end_date)} يوماً` });
    const pe = Number(c.probation_months) > 0 ? addMonths(c.start_date, Number(c.probation_months)) : null;
    if (pe && pe >= t && pe <= limit) out.push({ type: 'probation_end', severity: 'info', employee_id: e.id, employee_name: e.full_name, contract_id: c.id, date: pe, days: daysUntil(pe), text: `تنتهي فترة تجربة ${e.full_name} خلال ${daysUntil(pe)} يوماً — قيّم أداءه قبلها` });
  }
  for (const e of emp) if (!withContract.has(e.id)) out.push({ type: 'no_contract', severity: 'muted', employee_id: e.id, employee_name: e.full_name, text: `${e.full_name} بلا عقد ساري` });
  const profs = await db.prepare('SELECT employee_id, id_expiry FROM hr_profiles WHERE id_expiry IS NOT NULL AND id_expiry <= ?').all(limit);
  for (const p of profs) {
    const e = byId.get(p.employee_id); if (!e) continue;
    out.push({ type: 'id_expiry', severity: p.id_expiry < t ? 'danger' : 'warning', employee_id: e.id, employee_name: e.full_name, date: p.id_expiry, days: daysUntil(p.id_expiry), text: p.id_expiry < t ? `هوية ${e.full_name} منتهية` : `تنتهي هوية ${e.full_name} خلال ${daysUntil(p.id_expiry)} يوماً` });
  }
  const docs = await db.prepare('SELECT id, employee_id, kind, label, expiry_date FROM hr_documents WHERE expiry_date IS NOT NULL AND expiry_date <= ?').all(limit);
  for (const d of docs) {
    const e = byId.get(d.employee_id); if (!e) continue;
    const name = d.label || DOC_KINDS[d.kind] || 'مستند';
    out.push({ type: 'doc_expiry', severity: d.expiry_date < t ? 'danger' : 'warning', employee_id: e.id, employee_name: e.full_name, document_id: d.id, date: d.expiry_date, days: daysUntil(d.expiry_date), text: d.expiry_date < t ? `«${name}» للموظف ${e.full_name} منتهي` : `ينتهي «${name}» للموظف ${e.full_name} خلال ${daysUntil(d.expiry_date)} يوماً` });
  }
  const rank = { danger: 0, warning: 1, info: 2, muted: 3 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.days ?? 999) - (b.days ?? 999));
}

async function overview(db) {
  const c = async (sql, ...p) => (await db.prepare(sql).get(...p)).c;
  const list = await alerts(db);
  return {
    employees: await c('SELECT COUNT(*) c FROM employees WHERE is_active = 1'),
    active_contracts: await c("SELECT COUNT(*) c FROM hr_contracts WHERE status = 'active'"),
    draft_contracts: await c("SELECT COUNT(*) c FROM hr_contracts WHERE status = 'draft'"),
    portal_accounts: await c('SELECT COUNT(*) c FROM employee_accounts a JOIN employees e ON e.id = a.employee_id WHERE e.is_active = 1 AND a.is_enabled = 1'),
    portal_activated: await c('SELECT COUNT(*) c FROM employee_accounts a JOIN employees e ON e.id = a.employee_id WHERE e.is_active = 1 AND a.is_enabled = 1 AND a.must_change = 0'),
    push_devices: await c('SELECT COUNT(DISTINCT employee_id) c FROM push_subscriptions'),
    alerts: list,
    counts: list.reduce((m, a) => { m[a.type] = (m[a.type] || 0) + 1; return m; }, {}),
  };
}

/** القيم الافتراضية للعقد الجديد من الإعدادات. */
function contractDefaults(settings) {
  const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
  return {
    currency: settings.hr_currency || 'YER', weekly_hours: num(settings.hr_weekly_hours), annual_leave_days: num(settings.hr_annual_leave_days),
    notice_days: num(settings.hr_notice_days), work_location: settings.hr_work_location || null,
  };
}

module.exports = {
  HrError, PROFILE_FIELDS, PROFILE_LABEL, DOC_KINDS, SALARY_KEYS, cleanProfile, saveProfile, contractOut, cleanContract, checkContractDates,
  contractWithNames, contractDocument, nextContractReference, alerts, overview, contractDefaults, addMonths, today, parseJSON,
};
