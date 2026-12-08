'use strict';
/* بناء Vercel: لا ملفات ثابتة على شبكة التوزيع؛ كل الطلبات تمر عبر الخادم لتطبيق ترويسات الأمان. */
const fs = require('node:fs');
const path = require('node:path');
const out = path.join(__dirname, '..', '.vercel-out');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
console.log('vercel build: ok');
