'use strict';
/* المتابعة الشخصية بعد الاستبيان: رد الإدارة على موظف بعينه + أسئلة توضيح خاصة به، يجيب عنها من بوابة الموظف.
   - الإدارة: /api/admin/responses/:rid/followups و /api/admin/surveys/:id/followups و /api/admin/followups/:id/close
     (الاطلاع view_responses + view_identities، الإرسال والإغلاق review_responses + view_identities)
   - البوابة: /api/portal/followups  (الموظف يرى متابعاته فقط ويجيب عنها)
   تعمل على الاستبيان السري فقط: الإجابة المجهولة لا يُعرف صاحبها ولا يجوز كشفه. */
const { now, tx } = require('../db');
const { audit } = require('../lib/audit');
const { notifyEmployees } = require('../lib/notify');

const MAX_QUESTIONS = 12;
const MAX_QUESTION = 500;
const MAX_MESSAGE = 2000;
const MAX_ANSWER = 3000;
const STATUS_LABEL = { open: 'بانتظار إجابة الموظف', answered: 'أجاب الموظف', closed: 'مغلقة' };

async function loadItems(db, ids) {
  const by = {};
  for (const id of ids) {
    by[id] = await db.prepare('SELECT id, sort_order, question, answer, answered_at FROM survey_followup_items WHERE followup_id = ? ORDER BY sort_order, id').all(id);
  }
  return by;
}
function out(f, items) {
  const list = items || [];
  return {
    ...f, status_label: STATUS_LABEL[f.status] || f.status,
    questions: list.length, answered: list.filter((i) => i.answer && String(i.answer).trim()).length,
    items: list,
  };
}

function registerAdminFollowupRoutes(router, { db, config, can, wrap, HttpError, bad, str }) {
  // المتابعة تكشف هوية صاحب الإجابة ضمناً، فتتطلب صلاحية رؤية الهويات إضافة إلى الصلاحية الأساسية
  const needBoth = (perm) => (req, res, next) => (can(req.admin, perm) && can(req.admin, 'view_identities')
    ? next() : res.status(403).json({ error: 'ليست لديك صلاحية لهذا الإجراء.' }));

  async function responseOf(rid) {
    const r = await db.prepare(`SELECT r.id, r.survey_id, r.employee_id, r.review_status, s.identity_mode, e.full_name, e.is_active
      FROM survey_responses r JOIN surveys s ON s.id = r.survey_id LEFT JOIN employees e ON e.id = r.employee_id WHERE r.id = ?`).get(Number(rid) || 0);
    if (!r) throw new HttpError(404, 'الإجابة غير موجودة');
    return r;
  }

  router.get('/responses/:rid/followups', needBoth('view_responses'), wrap(async (req, res) => {
    const r = await responseOf(req.params.rid);
    const rows = await db.prepare(`SELECT f.*, a.full_name AS created_by_name FROM survey_followups f LEFT JOIN admin_users a ON a.id = f.created_by
      WHERE f.response_id = ? ORDER BY f.id DESC`).all(r.id);
    const items = await loadItems(db, rows.map((f) => f.id));
    const account = r.employee_id ? await db.prepare('SELECT is_enabled FROM employee_accounts WHERE employee_id = ?').get(r.employee_id) : null;
    res.json({
      eligible: r.identity_mode === 'confidential' && !!r.employee_id && !!r.is_active,
      reason: r.identity_mode !== 'confidential' ? 'الاستبيان مجهول الهوية؛ لا يمكن مراسلة صاحب الإجابة.'
        : !r.employee_id ? 'هذه الإجابة غير مرتبطة بموظف.' : !r.is_active ? 'الموظف غير نشط.' : null,
      employee_name: r.full_name || null,
      has_portal_account: !!(account && account.is_enabled),
      items: rows.map((f) => out(f, items[f.id])),
    });
  }));

  router.post('/responses/:rid/followups', needBoth('review_responses'), wrap(async (req, res) => {
    const r = await responseOf(req.params.rid);
    if (r.identity_mode !== 'confidential') throw bad('الاستبيان مجهول الهوية؛ لا يمكن مراسلة صاحب الإجابة.');
    if (!r.employee_id || !r.is_active) throw bad('هذه الإجابة غير مرتبطة بموظف نشط.');
    const b = req.body || {};
    const message = str(b.message, { max: MAX_MESSAGE, name: 'رد الإدارة' });
    const raw = Array.isArray(b.questions) ? b.questions : [];
    if (raw.length > MAX_QUESTIONS) throw bad(`الحد الأقصى ${MAX_QUESTIONS} سؤالاً في المتابعة الواحدة`);
    const questions = raw.map((q, i) => str(q, { max: MAX_QUESTION, name: `السؤال ${i + 1}` })).filter(Boolean);
    if (!message && !questions.length) throw bad('اكتب رد الإدارة أو سؤالاً واحداً على الأقل');

    const id = await tx(db, async (t) => {
      // رد بلا أسئلة لا ينتظر إجابة، فيُحفظ مغلقاً
      const ins = await t.prepare(`INSERT INTO survey_followups (survey_id, response_id, employee_id, message, status, created_by, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(r.survey_id, r.id, r.employee_id, message, questions.length ? 'open' : 'closed', req.admin.id, questions.length ? null : now());
      const fid = Number(ins.lastInsertRowid);
      let i = 0;
      for (const q of questions) await t.prepare('INSERT INTO survey_followup_items (followup_id, sort_order, question) VALUES (?, ?, ?)').run(fid, i++, q);
      if (r.review_status === 'new') await t.prepare("UPDATE survey_responses SET review_status = 'follow_up', reviewed_by = ?, reviewed_at = ? WHERE id = ?").run(req.admin.id, now(), r.id);
      return fid;
    });
    const title = questions.length ? 'أسئلة متابعة من الإدارة حول مشاركتك في الاستبيان' : 'رد الإدارة على مشاركتك في الاستبيان';
    const preview = message ? (message.length > 140 ? message.slice(0, 140) + '…' : message) : 'نرجو توضيح بعض ملاحظاتك بالإجابة على أسئلة قصيرة.';
    const n = await notifyEmployees(db, config, [r.employee_id], { kind: 'followup', title, body: preview, link: '#/followups/' + id }, { adminId: req.admin.id });
    await audit(db, req, 'followup_sent', { entityType: 'response', entityId: r.id, details: { followup_id: id, questions: questions.length, pushed: n.pushed } });
    const account = await db.prepare('SELECT is_enabled FROM employee_accounts WHERE employee_id = ?').get(r.employee_id);
    res.status(201).json({ id, has_portal_account: !!(account && account.is_enabled), pushed: n.pushed });
  }));

  router.post('/followups/:id/close', needBoth('review_responses'), wrap(async (req, res) => {
    const f = await db.prepare('SELECT id, response_id, status FROM survey_followups WHERE id = ?').get(Number(req.params.id) || 0);
    if (!f) throw new HttpError(404, 'المتابعة غير موجودة');
    if (f.status === 'closed') return res.json({ ok: true });
    await db.prepare("UPDATE survey_followups SET status = 'closed', closed_at = ? WHERE id = ?").run(now(), f.id);
    await audit(db, req, 'followup_closed', { entityType: 'response', entityId: f.response_id, details: { followup_id: f.id } });
    res.json({ ok: true });
  }));

  // قائمة كل المتابعات في الاستبيان (لصفحة "المتابعات الشخصية")
  router.get('/surveys/:id/followups', needBoth('view_responses'), wrap(async (req, res) => {
    const sid = Number(req.params.id) || 0;
    const status = ['open', 'answered', 'closed'].includes(req.query.status) ? req.query.status : null;
    const rows = await db.prepare(`SELECT f.*, e.full_name AS employee_name, e.employee_number, e.job_title, a.full_name AS created_by_name,
        (SELECT COUNT(*) FROM survey_followup_items i WHERE i.followup_id = f.id) AS question_count,
        (SELECT COUNT(*) FROM survey_followup_items i WHERE i.followup_id = f.id AND i.answer IS NOT NULL AND i.answer <> '') AS answer_count
      FROM survey_followups f JOIN employees e ON e.id = f.employee_id LEFT JOIN admin_users a ON a.id = f.created_by
      WHERE f.survey_id = ? ${status ? 'AND f.status = ?' : ''} ORDER BY f.id DESC LIMIT 500`).all(...(status ? [sid, status] : [sid]));
    const counts = { open: 0, answered: 0, closed: 0 };
    for (const c of await db.prepare('SELECT status, COUNT(*) AS c FROM survey_followups WHERE survey_id = ? GROUP BY status').all(sid)) counts[c.status] = Number(c.c);
    res.json({
      counts,
      items: rows.map((f) => ({ ...f, question_count: Number(f.question_count), answer_count: Number(f.answer_count), status_label: STATUS_LABEL[f.status] })),
    });
  }));
}

function registerPortalFollowupRoutes(router, { db, ready, wrap, fail }) {
  const LIST = `SELECT f.id, f.message, f.status, f.created_at, f.answered_at, f.closed_at, s.title AS survey_title
    FROM survey_followups f JOIN surveys s ON s.id = f.survey_id`;

  router.get('/followups', ready, wrap(async (req, res) => {
    const rows = await db.prepare(`${LIST} WHERE f.employee_id = ? ORDER BY f.id DESC LIMIT 50`).all(req.emp.id);
    const items = await loadItems(db, rows.map((f) => f.id));
    res.json({ items: rows.map((f) => { const o = out(f, items[f.id]); delete o.items; return o; }) });
  }));

  router.get('/followups/:id', ready, wrap(async (req, res) => {
    const f = await db.prepare(`${LIST} WHERE f.id = ? AND f.employee_id = ?`).get(Number(req.params.id) || 0, req.emp.id);
    if (!f) return fail(res, 404, 'المتابعة غير موجودة.');
    const items = await loadItems(db, [f.id]);
    res.json(out(f, items[f.id]));
  }));

  router.post('/followups/:id/answers', ready, wrap(async (req, res) => {
    const f = await db.prepare('SELECT id, status FROM survey_followups WHERE id = ? AND employee_id = ?').get(Number(req.params.id) || 0, req.emp.id);
    if (!f) return fail(res, 404, 'المتابعة غير موجودة.');
    if (f.status === 'closed') return fail(res, 409, 'أُغلقت هذه المتابعة ولم يعد بالإمكان تعديل الإجابات.');
    const items = await db.prepare('SELECT id FROM survey_followup_items WHERE followup_id = ?').all(f.id);
    if (!items.length) return fail(res, 400, 'لا توجد أسئلة في هذه المتابعة.');
    const given = req.body && typeof req.body.answers === 'object' && req.body.answers ? req.body.answers : {};
    const vals = {};
    for (const it of items) {
      const v = given[it.id] == null ? '' : String(given[it.id]).trim();
      if (v.length > MAX_ANSWER) return fail(res, 400, `الإجابة أطول من المسموح (${MAX_ANSWER} حرف).`);
      vals[it.id] = v;
    }
    if (!Object.values(vals).some(Boolean)) return fail(res, 400, 'اكتب إجابة سؤال واحد على الأقل.');
    const t0 = now();
    await tx(db, async (t) => {
      for (const it of items) {
        await t.prepare('UPDATE survey_followup_items SET answer = ?, answered_at = ? WHERE id = ?').run(vals[it.id] || null, vals[it.id] ? t0 : null, it.id);
      }
      await t.prepare("UPDATE survey_followups SET status = 'answered', answered_at = ? WHERE id = ?").run(t0, f.id);
    });
    res.json({ ok: true });
  }));
}

/** عدد المتابعات التي تنتظر إجابة الموظف (لبطاقة الرئيسية في البوابة) */
async function openFollowups(db, employeeId) {
  return db.prepare(`SELECT f.id, f.created_at, (SELECT COUNT(*) FROM survey_followup_items i WHERE i.followup_id = f.id) AS questions
    FROM survey_followups f WHERE f.employee_id = ? AND f.status = 'open' ORDER BY f.id DESC LIMIT 5`).all(employeeId);
}

module.exports = { registerAdminFollowupRoutes, registerPortalFollowupRoutes, openFollowups, STATUS_LABEL };
