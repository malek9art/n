'use strict';
/* إعداد Vercel: يرفض النشر إن تجاوز includeFiles 256 حرفاً، ويجب أن يشمل ملفات المكتبات المخدومة من node_modules. */
const test = require('node:test');
const assert = require('node:assert/strict');
const mm = require('minimatch');
const match = mm.minimatch || mm;
const cfg = require('../vercel.json');

test('vercel.json: includeFiles ضمن الحد ويشمل الملفات المطلوبة', () => {
  const p = cfg.functions['api/index.js'].includeFiles;
  assert.ok(p.length <= 256, `طول includeFiles ${p.length} > 256`);
  for (const f of ['server/db/schema.pg.sql', 'public/employee.html', 'node_modules/chart.js/dist/chart.umd.min.js', 'node_modules/jspdf/dist/jspdf.umd.min.js',
    'node_modules/html2canvas-pro/dist/html2canvas-pro.min.js', 'node_modules/jsqr/dist/jsQR.js', 'node_modules/@fontsource/ibm-plex-sans-arabic/files/a.woff2']) {
    assert.ok(match(f, p), f);
  }
});
