'use strict';
/**
 * إنشاء حساب مدير:
 *   npm run create-admin -- --username admin --name "اسم المدير" --role owner
 * تُطلب كلمة المرور بشكل مخفي، أو تُمرّر عبر متغير البيئة ADMIN_PASSWORD (للأتمتة).
 */
const readline = require('node:readline');
const { open } = require('./_common');
const { hashPassword, passwordProblems } = require('../server/lib/security');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = function (s) { if (s.includes(question)) rl.output.write(s); else rl.output.write('*'); };
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

(async () => {
  const { db, args, config } = (await open());
  const username = String(args.username || 'admin');
  const name = String(args.name || 'مدير النظام');
  const role = String(args.role || 'owner');
  if (!['owner', 'manager', 'analyst'].includes(role)) { console.error('الدور يجب أن يكون owner أو manager أو analyst'); process.exit(1); }
  if (!/^[A-Za-z0-9._-]{3,60}$/.test(username)) { console.error('اسم المستخدم: أحرف إنجليزية وأرقام فقط'); process.exit(1); }
  if ((await db.prepare('SELECT 1 FROM admin_users WHERE lower(username) = lower(?)').get(username))) { console.error(`اسم المستخدم "${username}" موجود مسبقاً`); process.exit(1); }
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = await askHidden('كلمة المرور: ');
    const again = await askHidden('تأكيد كلمة المرور: ');
    if (password !== again) { console.error('كلمتا المرور غير متطابقتين'); process.exit(1); }
  }
  const problems = passwordProblems(password);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  (await db.prepare('INSERT INTO admin_users (username, full_name, password_hash, role, scopes) VALUES (?, ?, ?, ?, ?)').run(username, name, hashPassword(password), role, role === 'analyst' ? 'surveys' : 'surveys,customers'));
  (await db.prepare("INSERT INTO admin_activity_logs (username, action, entity_type, details) VALUES (?, 'admin_created_cli', 'admin', ?)").run(username, JSON.stringify({ role })));
  console.log(`✓ تم إنشاء الحساب "${username}" بدور ${role} في ${config.dbFile}`);
})();
