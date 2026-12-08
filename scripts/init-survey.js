'use strict';
/** إنشاء الاستبيان الافتراضي (بحالة مسودة):  npm run init-survey  [-- --open] */
const { open } = require('./_common');
const { createSurveyFromTemplate } = require('../server/db');

(async () => {
const { db, args } = (await open());
const id = (await createSurveyFromTemplate(db, { status: args.open ? 'open' : 'draft', identityMode: args.anonymous ? 'anonymous' : 'confidential' }));
console.log(`✓ تم إنشاء الاستبيان رقم ${id} (${args.open ? 'مفتوح' : 'مسودة'}). يمكنك تعديله وفتحه من لوحة التحكم.`);
})().catch((e) => { console.error(e); process.exit(1); });
