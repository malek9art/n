'use strict';
const fs = require('node:fs');
const path = require('node:path');

/**
 * نسخة احتياطية متسقة باستخدام VACUUM INTO (آمنة أثناء عمل الخادم).
 * تحتفظ بآخر `keep` نسخة وتحذف الأقدم.
 */
function createBackup(db, dir, { keep = 30, label = 'auto' } = {}) {
  if (db.file === ':memory:') throw new Error('لا يمكن نسخ قاعدة بيانات مؤقتة');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(db.file, path.extname(db.file));
  const file = path.join(dir, `${base}-${label}-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  const all = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}-`) && f.endsWith('.db')).sort();
  while (all.length > keep) fs.unlinkSync(path.join(dir, all.shift()));
  return { file, size: fs.statSync(file).size };
}

function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse()
    .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size, created_at: fs.statSync(path.join(dir, f)).mtime.toISOString() }));
}

module.exports = { createBackup, listBackups };
