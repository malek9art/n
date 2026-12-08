'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

/** Loads a persistent server secret (generated once, stored with mode 600 beside the database). */
function loadSecret(dataDir, remoteDb) {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) return process.env.SESSION_SECRET;
  if (remoteDb && process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET (32 حرفاً على الأقل) مطلوب عند استخدام PostgreSQL في الإنتاج');
  const file = path.join(dataDir, '.secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dataDir, { recursive: true });
  const s = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}

function loadConfig(overrides = {}) {
  const demo = overrides.demo ?? process.env.DEMO_MODE === '1';
  const dbFile = overrides.dbFile || process.env.DATABASE_URL || process.env.DB_FILE || path.join(ROOT, 'data', demo ? 'demo.db' : 'survey.db');
  const remoteDb = /^postgres(ql)?:\/\//.test(dbFile);
  const dataDir = dbFile === ':memory:' || remoteDb ? path.join(ROOT, 'data') : path.dirname(path.resolve(dbFile));
  const production = process.env.NODE_ENV === 'production';
  return {
    root: ROOT,
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: process.env.HOST || '0.0.0.0',
    dbFile,
    remoteDb,
    demo,
    backupDir: overrides.backupDir || process.env.BACKUP_DIR || path.join(dataDir, 'backups'),
    backupIntervalHours: remoteDb ? 0 : Number(process.env.BACKUP_INTERVAL_HOURS ?? 24),
    secret: overrides.secret || loadSecret(dataDir, remoteDb),
    cookieSecure: overrides.cookieSecure ?? (process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === '1' : production),
    trustProxy: process.env.TRUST_PROXY ? (/^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY) : false,
    adminSessionHours: Number(process.env.ADMIN_SESSION_HOURS || 8),
    employeeSessionMinutes: Number(process.env.EMPLOYEE_SESSION_MINUTES || 120),
  };
}

module.exports = { loadConfig, ROOT };
