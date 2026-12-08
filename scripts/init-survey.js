'use strict';
/** إنشاء الاستبيان الافتراضي (بحالة مسودة):  npm run init-survey  [-- --open] */
const { open } = require('./_common');
const { createSurveyFromTemplate } = require('../server/db');

const { db, args } = open();
const id = createSurveyFromTemplate(db, { status: args.open ? 'open' : 'draft', identityMode: args.anonymous ? 'anonymous' : 'confidential' });
console.log(`✓ تم إنشاء الاستبيان رقم ${id} (${args.open ? 'مفتوح' : 'مسودة'}). يمكنك تعديله وفتحه من لوحة التحكم.`);
