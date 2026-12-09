'use strict';
/* نقطة الدخول على Vercel: تطبيق Express واحد يخدم الصفحات والملفات والواجهة البرمجية.
   قاعدة البيانات: PostgreSQL (DATABASE_URL) داخل مخطط مستقل؛ الجداول تُنشأ مسبقاً بالترحيل (PG_SKIP_MIGRATE=1). */
const { loadConfig } = require('../server/config');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');

let ready = null;
function init() {
  if (!ready) {
    ready = (async () => {
      const config = loadConfig();
      if (!config.remoteDb) throw new Error('DATABASE_URL (PostgreSQL) مطلوب على Vercel');
      const db = await openDatabase(config.dbFile);
  try { const r = await require('../server/lib/employees').purgeSoftDeletedEmployees(db); if (r && r.length) console.log(`[cleanup] purged ${r.length} previously deactivated employee(s)`); } catch (e) { console.error('[cleanup] failed:', e.message); }
      return createApp(config, db);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

module.exports = async (req, res) => {
  try {
    const app = await init();
    return app(req, res);
  } catch (e) {
    console.error('[init] failed:', e);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.' }));
  }
};
