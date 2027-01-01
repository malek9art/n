'use strict';
const fs = require('node:fs');
const path = require('node:path');

const { SECTIONS } = require('./surveyTemplate');
const { createSqliteDriver, createPgDriver } = require('./driver');

const SCHEMA_VERSION = '1';

/**
 * يفتح قاعدة البيانات ويهيّئ الجداول.
 * - مسار ملف (أو ':memory:') → SQLite.
 * - رابط postgres:// → PostgreSQL، وكل الجداول داخل المخطط PG_SCHEMA فقط.
 */
async function openDatabase(target, { schema = process.env.PG_SCHEMA || 'hudhaifa_hr', searchPathOption = process.env.PG_SET_SEARCH_PATH === '1' } = {}) {
  if (/^postgres(ql)?:\/\//.test(String(target))) {
    const pg = require('pg');
    pg.types.setTypeParser(20, (v) => Number(v));       // bigint (COUNT/SUM) → number
    pg.types.setTypeParser(1700, (v) => parseFloat(v)); // numeric (AVG) → number
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('PG_SCHEMA غير صالح');
    const url = new URL(target);
    const ssl = url.hostname === 'localhost' || url.hostname === '127.0.0.1' ? false : { rejectUnauthorized: false };
    url.searchParams.delete('sslmode');
    const pool = new pg.Pool({
      connectionString: url.toString(), ssl, max: Number(process.env.PG_POOL_MAX || 3),
      idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000,
      // على Supabase يُضبط search_path على مستوى الدور؛ محلياً نمرّره عند الاتصال
      ...(searchPathOption ? { options: `-c search_path=${schema}` } : {}),
    });
    const db = createPgDriver(pool, { schema });
    if (process.env.PG_SKIP_MIGRATE !== '1') {
      await db.exec(fs.readFileSync(path.join(__dirname, 'schema.pg.sql'), 'utf8'));
      await db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING').run('schema_version', SCHEMA_VERSION);
    }
    db.file = null;
    return db;
  }
  const file = target;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  raw.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  raw.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING').run('schema_version', SCHEMA_VERSION);
  migrateSqlite(raw);
  const db = createSqliteDriver(raw);
  db.file = file;
  return db;
}

/** ترقيات قواعد SQLite القائمة (إضافة الأعمدة الجديدة). */
function migrateSqlite(raw) {
  const cols = (t) => raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('admin_users').includes('scopes')) {
    raw.exec("ALTER TABLE admin_users ADD COLUMN scopes TEXT NOT NULL DEFAULT 'surveys,customers'");
    // المحلل كان يرى الاستبيانات فقط؛ نحافظ على ذلك
    raw.exec("UPDATE admin_users SET scopes = 'surveys' WHERE role = 'analyst'");
  }
  if (!cols('customer_applications').includes('whatsapp')) raw.exec('ALTER TABLE customer_applications ADD COLUMN whatsapp TEXT');
}

/** ينفّذ fn داخل معاملة؛ fn تستقبل مقبض المعاملة ويجب أن تستخدمه لكل الاستعلامات. */
async function tx(db, fn) { return (await db.tx(fn)); }

const now = () => new Date().toISOString();

// ───────────── settings ─────────────
const DEFAULT_GLOBAL_SETTINGS = {
  ai_external_enabled: '0',      // إرسال بيانات مجمّعة ومجهّلة لخدمة ذكاء اصطناعي خارجية
  ai_external_consent_by: '',
  ai_external_consent_at: '',
  company_name: 'أبو حذيفة للصرافة والتحويلات',
  // إدارة المناديب: حدود التنبيهات (قابلة للتعديل من صفحة التنبيهات)
  agents_cash_limit: '50000',      // رصيد نقدي بعهدة المندوب يستدعي التنبيه (ر.س)
  agents_ceiling_pct: '85',        // نسبة استهلاك سقف الحساب البنكي اليومي
  agents_failed_days: '3',         // إيداع فاشل مفتوح لأكثر من هذه الأيام
  agents_idle_alert: '1',          // تنبيه عن المندوب النشط الذي لا نشاط له اليوم
  accounts_form_open: '1',       // استقبال طلبات فتح الحساب عبر الرابط العام
  // الموارد البشرية: بيانات الشركة في العقود والقيم الافتراضية (قابلة للتعديل من الإعدادات)
  hr_company_legal_name: 'أبو حذيفة للصرافة والتحويلات',
  hr_commercial_reg: '',
  hr_company_address: '',
  hr_signatory_name: '',
  hr_signatory_title: 'المدير العام',
  hr_work_location: 'الفرع الرئيسي',
  hr_currency: 'YER',
  hr_weekly_hours: '48',
  hr_annual_leave_days: '30',
  hr_notice_days: '30',
  hr_probation_months: '3',
  hr_contract_template: '',
  // الدوام والحضور
  hr_timezone: 'Asia/Aden',
  hr_grace_minutes: '10',
  hr_week_start: '6',            // السبت
  hr_friday_shift_id: '',
  hr_qr_seconds: '30',
  hr_deduct_late: '1',
  hr_deduct_absence: '1',
  hr_kiosk_key_hash: '',      // JSON؛ فارغ = القالب الافتراضي
};
const DEFAULT_SURVEY_SETTINGS = {
  verification_mode: 'code',     // code = الرقم الوظيفي + رمز الدخول | number = الرقم الوظيفي فقط
  estimated_minutes: '12',
  min_group_size: '3',           // أقل عدد إجابات لعرض تحليل فرعي (حماية الخصوصية)
  welcome_text: 'رأيك يصنع الفرق. نود الاستماع إليك بصراحة لنطوّر بيئة العمل معاً.',
};

async function getSettings(db, surveyId) {
  const defaults = surveyId === 0 ? DEFAULT_GLOBAL_SETTINGS : DEFAULT_SURVEY_SETTINGS;
  const rows = (await db.prepare('SELECT key, value FROM survey_settings WHERE survey_id = ?').all(surveyId));
  const out = { ...defaults };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

async function setSetting(db, surveyId, key, value) {
  (await db.prepare(`INSERT INTO survey_settings (survey_id, key, value, updated_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(survey_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(surveyId, key, value == null ? null : String(value), now()));
}

// ───────────── survey creation ─────────────
async function insertSection(db, surveyId, s, order) {
  const r = (await db.prepare(`INSERT INTO survey_sections (survey_id, key, title, description, icon, sort_order, is_active)
                        VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(surveyId, s.key, s.title, s.description || null, s.icon || null, order, s.is_active ?? 1));
  return Number(r.lastInsertRowid);
}

async function insertQuestion(db, surveyId, sectionId, q, order) {
  const r = (await db.prepare(`INSERT INTO survey_questions
      (survey_id, section_id, key, text, help_text, type, scale, is_required, reverse_scored, show_if, settings, sort_order, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(surveyId, sectionId, q.key, q.text, q.help_text || null, q.type, q.scale || null,
      q.is_required ? 1 : 0, q.reverse_scored ? 1 : 0,
      q.show_if ? (typeof q.show_if === 'string' ? q.show_if : JSON.stringify(q.show_if)) : null,
      q.settings ? (typeof q.settings === 'string' ? q.settings : JSON.stringify(q.settings)) : null,
      order, q.is_active ?? 1));
  const qid = Number(r.lastInsertRowid);
  for (const [i, o] of (q.options || []).entries()) await insertOption(db, qid, o, i);
  return qid;
}

async function insertOption(db, questionId, o, order) {
  (await db.prepare(`INSERT INTO survey_options (question_id, value, label, description, icon, is_exclusive, sort_order)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(questionId, String(o.value), String(o.label), o.description || null, o.icon || null,
      (o.exclusive || o.is_exclusive) ? 1 : 0, order));
}

async function createSurveyFromTemplate(db, { title, description, createdBy = null, status = 'draft', identityMode = 'confidential' } = {}) {
  return (await tx(db, async (db) => {
    const r = (await db.prepare(`INSERT INTO surveys (title, description, version, status, identity_mode, created_by)
                          VALUES (?, ?, 1, ?, ?, ?)`)
      .run(title || 'استبيان رضا الموظفين وتطوير بيئة العمل',
        description || 'استبيان دوري لقياس رضا الموظفين وتطوير بيئة العمل.',
        status, identityMode, createdBy));
    const surveyId = Number(r.lastInsertRowid);
    for (const [si, s] of SECTIONS.entries()) {
      const sectionId = (await insertSection(db, surveyId, s, si));
      for (const [qi, q] of s.questions.entries()) await insertQuestion(db, surveyId, sectionId, q, qi);
    }
    return surveyId;
  }));
}

/** نسخة جديدة من استبيان قائم (الأسئلة فقط، دون الإجابات). */
async function cloneSurvey(db, sourceId, { createdBy = null, title } = {}) {
  return (await tx(db, async (db) => {
    const src = (await db.prepare('SELECT * FROM surveys WHERE id = ?').get(sourceId));
    if (!src) throw Object.assign(new Error('الاستبيان غير موجود'), { status: 404 });
    const maxV = (await db.prepare('SELECT MAX(version) v FROM surveys').get()).v || 1;
    const r = (await db.prepare(`INSERT INTO surveys (title, description, version, status, identity_mode, parent_survey_id, created_by)
                          VALUES (?, ?, ?, 'draft', ?, ?, ?)`)
      .run(title || src.title, src.description, maxV + 1, src.identity_mode, src.id, createdBy));
    const newId = Number(r.lastInsertRowid);
    for (const s of (await db.prepare('SELECT * FROM survey_sections WHERE survey_id = ? ORDER BY sort_order').all(sourceId))) {
      const newSection = (await insertSection(db, newId, s, s.sort_order));
      for (const q of (await db.prepare('SELECT * FROM survey_questions WHERE section_id = ? ORDER BY sort_order').all(s.id))) {
        const options = (await db.prepare('SELECT * FROM survey_options WHERE question_id = ? ORDER BY sort_order').all(q.id));
        const qid = (await insertQuestion(db, newId, newSection, { ...q, options: [] }, q.sort_order));
        for (const o of options) (await insertOption(db, qid, o, o.sort_order));
      }
    }
    for (const row of (await db.prepare('SELECT key, value FROM survey_settings WHERE survey_id = ?').all(sourceId))) {
      (await setSetting(db, newId, row.key, row.value));
    }
    return newId;
  }));
}

function parseJSON(s, fallback = null) {
  if (s == null || s === '') return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

/** Loads the full structure of a survey (sections → questions → options). */
async function loadStructure(db, surveyId, { includeInactive = false } = {}) {
  const active = includeInactive ? '' : ' AND is_active = 1';
  const sections = (await db.prepare(`SELECT * FROM survey_sections WHERE survey_id = ?${active} ORDER BY sort_order, id`).all(surveyId));
  const questions = (await db.prepare(`SELECT * FROM survey_questions WHERE survey_id = ?${active} ORDER BY sort_order, id`).all(surveyId));
  const options = (await db.prepare(`SELECT o.* FROM survey_options o JOIN survey_questions q ON q.id = o.question_id
                              WHERE q.survey_id = ? ORDER BY o.sort_order, o.id`).all(surveyId));
  const optsByQ = new Map();
  for (const o of options) {
    const item = { id: o.id, value: o.value, label: o.label, description: o.description || null, icon: o.icon || null, exclusive: !!o.is_exclusive };
    if (!optsByQ.has(o.question_id)) optsByQ.set(o.question_id, []);
    optsByQ.get(o.question_id).push(item);
  }
  const bySection = new Map(sections.map((s) => [s.id, { ...s, is_active: !!s.is_active, questions: [] }]));
  for (const q of questions) {
    const sec = bySection.get(q.section_id);
    if (!sec) continue;
    sec.questions.push({
      id: q.id, key: q.key, text: q.text, help_text: q.help_text, type: q.type, scale: q.scale,
      is_required: !!q.is_required, reverse_scored: !!q.reverse_scored, is_active: !!q.is_active,
      show_if: parseJSON(q.show_if), settings: parseJSON(q.settings, {}), sort_order: q.sort_order,
      section_id: q.section_id, section_key: sec.key,
      options: optsByQ.get(q.id) || [],
    });
  }
  return [...bySection.values()];
}

async function hasResponses(db, surveyId) {
  return !!(await db.prepare('SELECT 1 FROM survey_responses WHERE survey_id = ? LIMIT 1').get(surveyId));
}

module.exports = {
  openDatabase, tx, now, getSettings, setSetting, createSurveyFromTemplate, cloneSurvey,
  loadStructure, hasResponses, insertSection, insertQuestion, insertOption, parseJSON,
  DEFAULT_SURVEY_SETTINGS, DEFAULT_GLOBAL_SETTINGS,
};
