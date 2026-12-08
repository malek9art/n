'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { SECTIONS } = require('./surveyTemplate');

const SCHEMA_VERSION = '1';

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  db.prepare('INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?, ?)').run('schema_version', SCHEMA_VERSION);
  db.file = file;
  return db;
}

/** Runs fn inside a transaction (node:sqlite has no helper). */
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

const now = () => new Date().toISOString();

// ───────────── settings ─────────────
const DEFAULT_GLOBAL_SETTINGS = {
  ai_external_enabled: '0',      // إرسال بيانات مجمّعة ومجهّلة لخدمة ذكاء اصطناعي خارجية
  ai_external_consent_by: '',
  ai_external_consent_at: '',
  company_name: 'أبو حذيفة للصرافة والتحويلات',
  accounts_form_open: '1',       // استقبال طلبات فتح الحساب عبر الرابط العام
};
const DEFAULT_SURVEY_SETTINGS = {
  verification_mode: 'code',     // code = الرقم الوظيفي + رمز الدخول | number = الرقم الوظيفي فقط
  estimated_minutes: '12',
  min_group_size: '3',           // أقل عدد إجابات لعرض تحليل فرعي (حماية الخصوصية)
  welcome_text: 'رأيك يصنع الفرق. نود الاستماع إليك بصراحة لنطوّر بيئة العمل معاً.',
};

function getSettings(db, surveyId) {
  const defaults = surveyId === 0 ? DEFAULT_GLOBAL_SETTINGS : DEFAULT_SURVEY_SETTINGS;
  const rows = db.prepare('SELECT key, value FROM survey_settings WHERE survey_id = ?').all(surveyId);
  const out = { ...defaults };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

function setSetting(db, surveyId, key, value) {
  db.prepare(`INSERT INTO survey_settings (survey_id, key, value, updated_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(survey_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(surveyId, key, value == null ? null : String(value), now());
}

// ───────────── survey creation ─────────────
function insertSection(db, surveyId, s, order) {
  const r = db.prepare(`INSERT INTO survey_sections (survey_id, key, title, description, icon, sort_order, is_active)
                        VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(surveyId, s.key, s.title, s.description || null, s.icon || null, order, s.is_active ?? 1);
  return Number(r.lastInsertRowid);
}

function insertQuestion(db, surveyId, sectionId, q, order) {
  const r = db.prepare(`INSERT INTO survey_questions
      (survey_id, section_id, key, text, help_text, type, scale, is_required, reverse_scored, show_if, settings, sort_order, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(surveyId, sectionId, q.key, q.text, q.help_text || null, q.type, q.scale || null,
      q.is_required ? 1 : 0, q.reverse_scored ? 1 : 0,
      q.show_if ? (typeof q.show_if === 'string' ? q.show_if : JSON.stringify(q.show_if)) : null,
      q.settings ? (typeof q.settings === 'string' ? q.settings : JSON.stringify(q.settings)) : null,
      order, q.is_active ?? 1);
  const qid = Number(r.lastInsertRowid);
  (q.options || []).forEach((o, i) => insertOption(db, qid, o, i));
  return qid;
}

function insertOption(db, questionId, o, order) {
  db.prepare(`INSERT INTO survey_options (question_id, value, label, description, icon, is_exclusive, sort_order)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(questionId, String(o.value), String(o.label), o.description || null, o.icon || null,
      (o.exclusive || o.is_exclusive) ? 1 : 0, order);
}

function createSurveyFromTemplate(db, { title, description, createdBy = null, status = 'draft', identityMode = 'confidential' } = {}) {
  return tx(db, () => {
    const r = db.prepare(`INSERT INTO surveys (title, description, version, status, identity_mode, created_by)
                          VALUES (?, ?, 1, ?, ?, ?)`)
      .run(title || 'استبيان رضا الموظفين وتطوير بيئة العمل',
        description || 'استبيان دوري لقياس رضا الموظفين وتطوير بيئة العمل.',
        status, identityMode, createdBy);
    const surveyId = Number(r.lastInsertRowid);
    SECTIONS.forEach((s, si) => {
      const sectionId = insertSection(db, surveyId, s, si);
      s.questions.forEach((q, qi) => insertQuestion(db, surveyId, sectionId, q, qi));
    });
    return surveyId;
  });
}

/** نسخة جديدة من استبيان قائم (الأسئلة فقط، دون الإجابات). */
function cloneSurvey(db, sourceId, { createdBy = null, title } = {}) {
  return tx(db, () => {
    const src = db.prepare('SELECT * FROM surveys WHERE id = ?').get(sourceId);
    if (!src) throw Object.assign(new Error('الاستبيان غير موجود'), { status: 404 });
    const maxV = db.prepare('SELECT MAX(version) v FROM surveys').get().v || 1;
    const r = db.prepare(`INSERT INTO surveys (title, description, version, status, identity_mode, parent_survey_id, created_by)
                          VALUES (?, ?, ?, 'draft', ?, ?, ?)`)
      .run(title || src.title, src.description, maxV + 1, src.identity_mode, src.id, createdBy);
    const newId = Number(r.lastInsertRowid);
    for (const s of db.prepare('SELECT * FROM survey_sections WHERE survey_id = ? ORDER BY sort_order').all(sourceId)) {
      const newSection = insertSection(db, newId, s, s.sort_order);
      for (const q of db.prepare('SELECT * FROM survey_questions WHERE section_id = ? ORDER BY sort_order').all(s.id)) {
        const options = db.prepare('SELECT * FROM survey_options WHERE question_id = ? ORDER BY sort_order').all(q.id);
        const qid = insertQuestion(db, newId, newSection, { ...q, options: [] }, q.sort_order);
        for (const o of options) insertOption(db, qid, o, o.sort_order);
      }
    }
    for (const row of db.prepare('SELECT key, value FROM survey_settings WHERE survey_id = ?').all(sourceId)) {
      setSetting(db, newId, row.key, row.value);
    }
    return newId;
  });
}

function parseJSON(s, fallback = null) {
  if (s == null || s === '') return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

/** Loads the full structure of a survey (sections → questions → options). */
function loadStructure(db, surveyId, { includeInactive = false } = {}) {
  const active = includeInactive ? '' : ' AND is_active = 1';
  const sections = db.prepare(`SELECT * FROM survey_sections WHERE survey_id = ?${active} ORDER BY sort_order, id`).all(surveyId);
  const questions = db.prepare(`SELECT * FROM survey_questions WHERE survey_id = ?${active} ORDER BY sort_order, id`).all(surveyId);
  const options = db.prepare(`SELECT o.* FROM survey_options o JOIN survey_questions q ON q.id = o.question_id
                              WHERE q.survey_id = ? ORDER BY o.sort_order, o.id`).all(surveyId);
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

function hasResponses(db, surveyId) {
  return !!db.prepare('SELECT 1 FROM survey_responses WHERE survey_id = ? LIMIT 1').get(surveyId);
}

module.exports = {
  openDatabase, tx, now, getSettings, setSetting, createSurveyFromTemplate, cloneSurvey,
  loadStructure, hasResponses, insertSection, insertQuestion, insertOption, parseJSON,
  DEFAULT_SURVEY_SETTINGS, DEFAULT_GLOBAL_SETTINGS,
};
