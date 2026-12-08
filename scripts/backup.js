'use strict';
/** نسخة احتياطية يدوية:  npm run backup */
const { open } = require('./_common');
const { createBackup } = require('../server/lib/backup');

(async () => {
const { db, config } = (await open());
const r = (await createBackup(db, config.backupDir, { label: 'manual' }));
console.log(`✓ تم إنشاء نسخة احتياطية: ${r.file} (${Math.round(r.size / 1024)} KB)`);
})().catch((e) => { console.error(e); process.exit(1); });
