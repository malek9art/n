'use strict';
const fs = require('node:fs');
const path = require('node:path');

/**
 * نسخة احتياطية متسقة باستخدام VACUUM INTO (آمنة أثناء عمل الخادم).
 * تحتفظ بآخر `keep` نسخة وتحذف الأقدم.
 */
async function createBackup(db, dir, { keep = 30, label = 'auto' } = {}) {
  if (db.file === ':memory:') throw new Error('لا يمكن نسخ قاعدة بيانات مؤقتة');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(db.file, path.extname(db.file));
  const file = path.join(dir, `${base}-${label}-${stamp}.db`);
  (await db.prepare('VACUUM INTO ?').run(file));
  const all = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}-`) && f.endsWith('.db')).sort();
  while (all.length > keep) fs.unlinkSync(path.join(dir, all.shift()));
  return { file, size: fs.statSync(file).size };
}

function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse()
    .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size, created_at: fs.statSync(path.join(dir, f)).mtime.toISOString() }));
}

const EXPORT_TABLES = ['schema_meta', 'departments', 'employees', 'surveys', 'survey_settings', 'survey_sections', 'survey_questions', 'survey_options',
  'survey_participations', 'survey_responses', 'response_answers', 'admin_users', 'admin_activity_logs', 'ai_insights',
  'customer_applications', 'customer_documents', 'customer_events'];

/** نسخة بيانات بصيغة JSON (لقاعدة PostgreSQL السحابية): كل الجداول عدا الجلسات ومحتوى المستندات الثنائي. */
async function exportJson(db) {
  const out = { format: 'hudhaifa-export', version: 1, created_at: new Date().toISOString(), tables: {} };
  for (const t of EXPORT_TABLES) {
    const cols = t === 'customer_documents' ? 'id, application_id, kind, label, filename, mime, size, sha256, uploaded_by, created_at' : '*';
    out.tables[t] = await db.prepare(`SELECT ${cols} FROM ${t} ORDER BY 1`).all();
  }
  return out;
}

module.exports = { createBackup, listBackups, exportJson };
