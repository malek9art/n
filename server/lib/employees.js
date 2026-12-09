'use strict';
/**
 * الحذف النهائي لموظف مع كل ما يخصه في التحليلات:
 * - إجاباته المرتبطة باسمه (الوضع السري) وتُحذف معها إجاباتها التفصيلية.
 * - مشاركاته (سجل منع التكرار).
 * - الترشيحات التي تشير إليه في أسئلة «اختيار موظف» لدى الآخرين.
 * في الوضع المجهول لا يوجد رابط بين الموظف وإجابته، فلا يمكن تحديدها أو حذفها.
 * fn يجب أن تُستدعى داخل معاملة.
 */
async function purgeEmployee(db, id) {
  const responses = (await db.prepare('SELECT id FROM survey_responses WHERE employee_id = ?').all(id)).map((r) => r.id);
  for (const rid of responses) {
    await db.prepare('DELETE FROM response_answers WHERE response_id = ?').run(rid);
    await db.prepare('DELETE FROM survey_responses WHERE id = ?').run(rid);
  }
  const nominations = (await db.prepare(`DELETE FROM response_answers WHERE value_number = ?
       AND question_id IN (SELECT id FROM survey_questions WHERE type = 'employee')`).run(id)).changes;
  const participations = (await db.prepare('DELETE FROM survey_participations WHERE employee_id = ?').run(id)).changes;
  await db.prepare('DELETE FROM employees WHERE id = ?').run(id);
  return { responses: responses.length, nominations, participations };
}

/**
 * تنظيف لمرة واحدة: الموظفون الذين «حُذفوا» سابقاً فتم إيقافهم فقط (آخر إجراء عليهم employee_deactivated)
 * يُحذفون الآن نهائياً مع تحليلاتهم. الإيقاف اليدوي من شاشة التعديل لا يتأثر.
 */
async function purgeSoftDeletedEmployees(db) {
  const KEY = 'purge_soft_deleted_v1';
  if (await db.prepare('SELECT 1 FROM schema_meta WHERE key = ?').get(KEY)) return null;
  const out = await db.tx(async (t) => {
    const rows = await t.prepare(`SELECT e.id FROM employees e WHERE e.is_active = 0 AND (
        SELECT l.action FROM admin_activity_logs l WHERE l.entity_type = 'employee' AND l.entity_id = CAST(e.id AS TEXT)
          AND l.action IN ('employee_deactivated', 'employee_updated', 'employee_created') ORDER BY l.id DESC LIMIT 1) = 'employee_deactivated'`).all();
    const purged = [];
    for (const r of rows) purged.push({ id: r.id, ...(await purgeEmployee(t, r.id)) });
    await t.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING').run(KEY, JSON.stringify({ at: new Date().toISOString(), count: purged.length }));
    if (purged.length) {
      await t.prepare(`INSERT INTO admin_activity_logs (action, entity_type, details) VALUES (?, ?, ?)`)
        .run('employees_purged_cleanup', 'employee', JSON.stringify({ employees: purged.map((p) => p.id), responses: purged.reduce((a, p) => a + p.responses, 0), nominations: purged.reduce((a, p) => a + p.nominations, 0) }));
    }
    return purged;
  });
  return out;
}

module.exports = { purgeEmployee, purgeSoftDeletedEmployees };
