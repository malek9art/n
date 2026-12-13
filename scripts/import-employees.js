'use strict';
/**
 * استيراد الموظفين من ملف CSV (UTF-8) بالأعمدة:
 *   employee_number,full_name,job_title,department
 *   npm run import-employees -- --file employees.csv [--codes-out codes.csv]
 * يُنشئ رموز دخول للموظفين الجدد ويحفظها في ملف codes-out (لا تُخزّن الرموز إلا كبصمة في قاعدة البيانات).
 */
const fs = require('node:fs');
const { open } = require('./_common');
const { generateAccessCode, hashAccessCode } = require('../server/lib/security');

(async () => {
const { db, args, config } = (await open());
if (!args.file) { console.error('حدد الملف: --file employees.csv'); process.exit(1); }
const lines = fs.readFileSync(args.file, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/).filter((l) => l.trim());
const split = (l) => l.split(/[,;\t]/).map((x) => x.trim().replace(/^"|"$/g, ''));
let start = /employee_number|الرقم/.test(lines[0]) ? 1 : 0;
const codes = [];
let created = 0; let updated = 0;
(await db.exec('BEGIN'));
for (let i = start; i < lines.length; i++) {
  const [num, name, title, dept] = split(lines[i]);
  if (!num || !name) { console.warn(`سطر ${i + 1}: الرقم والاسم مطلوبان — تم التجاوز`); continue; }
  let deptId = null;
  if (dept) {
    const d = (await db.prepare('SELECT id FROM departments WHERE name = ?').get(dept));
    deptId = d ? d.id : Number((await db.prepare('INSERT INTO departments (name, kind) VALUES (?, ?)').run(dept, /فرع/.test(dept) ? 'branch' : 'department')).lastInsertRowid);
  }
  const ex = (await db.prepare('SELECT id FROM employees WHERE employee_number = ?').get(num));
  if (ex) { (await db.prepare('UPDATE employees SET full_name = ?, job_title = ?, department_id = ?, is_active = 1 WHERE id = ?').run(name, title || null, deptId, ex.id)); updated++; }
  else {
    const code = generateAccessCode();
    (await db.prepare('INSERT INTO employees (employee_number, full_name, job_title, department_id, access_code_hash, access_code_set_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(num, name, title || null, deptId, hashAccessCode(code, config.secret), new Date().toISOString()));
    codes.push([num, name, dept || '', code]); created++;
  }
}
(await db.exec('COMMIT'));
const out = args['codes-out'] || 'access-codes.csv';
if (codes.length) {
  fs.writeFileSync(out, '﻿الرقم الوظيفي,الاسم,القسم,رمز الدخول\n' + codes.map((c) => c.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n'), { mode: 0o600 });
  console.log(`✓ رموز الدخول للموظفين الجدد محفوظة في: ${out} (وزّعها ثم احذف الملف)`);
}
console.log(`✓ تمت إضافة ${created} وتحديث ${updated} موظف.`);
})().catch((e) => { console.error(e); process.exit(1); });
