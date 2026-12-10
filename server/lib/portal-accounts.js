'use strict';
/* حسابات بوابة الموظف: كلمة مرور مؤقتة تُعرض مرة واحدة وتُخزَّن مشفّرة فقط. */
const crypto = require('node:crypto');
const { hashPassword } = require('./security');

/** كلمة مرور مؤقتة سهلة القراءة: 4 أحرف + 4 أرقام. */
function tempPassword() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; const b = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 4; i++) s += L[b[i] % L.length];
  for (let i = 4; i < 8; i++) s += String(b[i] % 10);
  return s;
}

/** ينشئ الحساب أو يعيد تعيين كلمة مروره، ويعيد كلمة المرور المؤقتة (تُعرض مرة واحدة). */
async function issuePortalPassword(db, employeeId) {
  const password = tempPassword();
  const acc = await db.prepare('SELECT employee_id FROM employee_accounts WHERE employee_id = ?').get(employeeId);
  if (acc) {
    await db.prepare('UPDATE employee_accounts SET password_hash = ?, must_change = 1, is_enabled = 1, session_version = session_version + 1, failed_attempts = 0, locked_until = NULL WHERE employee_id = ?')
      .run(hashPassword(password), employeeId);
  } else {
    await db.prepare('INSERT INTO employee_accounts (employee_id, password_hash) VALUES (?, ?)').run(employeeId, hashPassword(password));
  }
  return { password, created: !acc };
}

module.exports = { tempPassword, issuePortalPassword };
