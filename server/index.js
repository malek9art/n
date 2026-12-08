'use strict';
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');
const { createBackup } = require('./lib/backup');

const config = loadConfig();
const db = openDatabase(config.dbFile);
const app = createApp(config, db);

const admins = db.prepare('SELECT COUNT(*) c FROM admin_users').get().c;
const surveys = db.prepare('SELECT COUNT(*) c FROM surveys').get().c;

app.listen(config.port, config.host, () => {
  console.log(`\n  نظام استبيان الموظفين يعمل${config.demo ? ' (وضع البيانات التجريبية)' : ''}`);
  console.log(`  ▸ لوحة التحكم (الرابط الأساسي): http://localhost:${config.port}/`);
  console.log(`  ▸ استبيان الموظفين:            http://localhost:${config.port}/survey`);
  console.log(`  ▸ نموذج فتح حساب العملاء:       http://localhost:${config.port}/open-account`);
  console.log(`  ▸ قاعدة البيانات:   ${config.dbFile}`);
  if (!admins) console.log('\n  ⚠ لا يوجد حساب مدير بعد. أنشئه بالأمر:  npm run create-admin');
  if (!surveys) console.log('  ⚠ لا يوجد استبيان بعد. أنشئ الاستبيان الافتراضي بالأمر:  npm run init-survey');
  if (!config.cookieSecure) console.log('  ⚠ ملفات تعريف الارتباط غير مقيدة بـ HTTPS (COOKIE_SECURE=0). فعّل HTTPS في بيئة الإنتاج.');
  console.log('');
});

// نسخ احتياطي تلقائي دوري
if (config.backupIntervalHours > 0 && config.dbFile !== ':memory:') {
  const run = () => {
    try {
      const r = createBackup(db, config.backupDir, { label: 'auto' });
      console.log(`[backup] ${r.file}`);
    } catch (e) {
      console.error('[backup] failed:', e.message);
    }
  };
  setTimeout(run, 60_000).unref();
  setInterval(run, config.backupIntervalHours * 3600_000).unref();
}

process.on('SIGINT', () => { db.close(); process.exit(0); });
process.on('SIGTERM', () => { db.close(); process.exit(0); });
