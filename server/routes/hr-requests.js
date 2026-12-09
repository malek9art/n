'use strict';
/* طلبات الموظفين:
   - البوابة: /api/portal/requests/...  (الموظف يرى طلباته فقط، ولا يرى الملاحظات الداخلية)
   - الإدارة: /api/admin/hr/requests/... (الشكاوى والتظلمات تتطلب صلاحية إدارة الموارد البشرية حتى للعرض) */
const { now, getSettings, tx } = require('../db');
const { audit } = require('../lib/audit');
const { decodeDocument, CustomerError } = require('../lib/customers');
const HR = require('../lib/hr');
const R = require('../lib/requests');
const { notifyEmployees } = require('../lib/notify');

const DAILY_LIMIT = 15;

function sendAttachment(res, r, download) {
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[r.attachment_mime] || 'bin';
  res.setHeader('Content-Type', r.attachment_mime);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${r.reference}.${ext}"`);
  res.send(Buffer.from(r.attachment));
}

const LIST_COLS = `r.id, r.reference, r.employee_id, r.type, r.status, r.data, r.created_at, r.updated_at,
  r.attachment_size IS NOT NULL AS has_attachment`;
const DETAIL_COLS = `r.id, r.reference, r.employee_id, r.type, r.status, r.data, r.details, r.attachment_name, r.attachment_mime, r.attachment_size,
  r.decided_by, r.decided_at, r.decision_note, r.created_at, r.updated_at`;

async function eventsOf(db, requestId, { includeInternal }) {
  const rows = await db.prepare(`SELECT ev.id, ev.author_type, ev.kind, ev.to_status, ev.body, ev.internal, ev.created_at, a.full_name AS admin_name
    FROM hr_request_events ev LEFT JOIN admin_users a ON a.id = ev.admin_id
    WHERE ev.request_id = ? ${includeInternal ? '' : 'AND ev.internal = 0'} ORDER BY ev.id`).all(requestId);
  return rows.map((e) => ({
    id: e.id, author: e.author_type, kind: e.kind, to_status: e.to_status, to_status_label: e.to_status ? R.STATUS[e.to_status] : null,
    body: e.body, internal: !!e.internal, created_at: e.created_at,
    // اسم الموظف الإداري لا يظهر للموظف؛ يكفي «الموارد البشرية»
    author_name: e.author_type === 'admin' ? (includeInternal ? e.admin_name || 'الإدارة' : 'الموارد البشرية') : null,
  }));
}

// ═════════════ البوابة ═════════════
function registerPortalRequestRoutes(router, { db, config, ready, wrap, fail }) {
  const h = (fn) => wrap(async (req, res, next) => {
    try { return await fn(req, res, next); } catch (e) {
      if (e instanceof HR.HrError) return fail(res, e.status, e.message);
      if (e instanceof CustomerError) return fail(res, 400, e.fields ? Object.values(e.fields)[0] : e.message);
      throw e;
    }
  });
  async function own(req) {
    const r = await db.prepare(`SELECT ${DETAIL_COLS} FROM hr_requests r WHERE r.id = ? AND r.employee_id = ?`).get(Number(req.params.id) || 0, req.emp.id);
    if (!r) throw new HR.HrError('الطلب غير موجود', 404);
    return r;
  }

  router.get('/requests/meta', ready, h(async (req, res) => {
    res.json({ types: R.catalog(), statuses: R.STATUS, leave_balance: await R.leaveBalance(db, req.emp.id, await getSettings(db, 0)), max_attachment: R.MAX_ATTACHMENT });
  }));
  router.get('/requests', ready, h(async (req, res) => {
    const rows = await db.prepare(`SELECT ${LIST_COLS} FROM hr_requests r WHERE r.employee_id = ? ORDER BY r.id DESC LIMIT 200`).all(req.emp.id);
    res.json({ items: rows.map(R.summaryOut) });
  }));
  router.post('/requests', ready, h(async (req, res) => {
    const b = req.body || {};
    const type = String(b.type || '');
    const { data, details } = R.cleanRequest(type, b);
    const since = new Date(Date.now() - 86400000).toISOString();
    if ((await db.prepare('SELECT COUNT(*) c FROM hr_requests WHERE employee_id = ? AND created_at > ?').get(req.emp.id, since)).c >= DAILY_LIMIT) {
      throw new HR.HrError('وصلت إلى الحد اليومي للطلبات. حاول غداً أو تواصل مع الموارد البشرية.', 429);
    }
    if (type === 'leave') {
      const open = await db.prepare("SELECT reference, data FROM hr_requests WHERE employee_id = ? AND type = 'leave' AND status IN ('pending','in_review','approved')").all(req.emp.id);
      const clash = open.find((x) => { const d = HR.parseJSON(x.data, {}); return d.start_date <= data.end_date && d.end_date >= data.start_date; });
      if (clash) throw new HR.HrError(`تتداخل هذه الإجازة مع طلبك ${clash.reference}`);
    }
    const file = b.attachment ? decodeDocument(b.attachment, 'attachment', R.MAX_ATTACHMENT) : null;
    let id; let reference;
    for (let attempt = 0; attempt < 3 && !id; attempt++) {
      reference = await R.nextReference(db);
      try {
        const r = await db.prepare(`INSERT INTO hr_requests (reference, employee_id, type, data, details, attachment, attachment_name, attachment_mime, attachment_size)
                                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(reference, req.emp.id, type, JSON.stringify(data), details, file ? file.content : null, file ? file.filename : null, file ? file.mime : null, file ? file.size : null);
        id = Number(r.lastInsertRowid);
      } catch (e) { if (!/unique|duplicate/i.test(String(e.message)) || attempt === 2) throw e; }
    }
    res.status(201).json({ id, reference });
  }));
  router.get('/requests/:id', ready, h(async (req, res) => {
    const r = await own(req);
    res.json({ request: R.detailOut(r), events: await eventsOf(db, r.id, { includeInternal: false }) });
  }));
  router.get('/requests/:id/attachment', ready, h(async (req, res) => {
    const r = await db.prepare('SELECT reference, attachment, attachment_mime FROM hr_requests WHERE id = ? AND employee_id = ? AND attachment IS NOT NULL').get(Number(req.params.id) || 0, req.emp.id);
    if (!r) return fail(res, 404, 'لا يوجد مرفق.');
    sendAttachment(res, r, req.query.download);
  }));
  router.post('/requests/:id/comments', ready, h(async (req, res) => {
    const r = await own(req);
    if (R.FINAL.includes(r.status)) throw new HR.HrError('أُغلق هذا الطلب، ولا يمكن إضافة رد. قدّم طلباً جديداً إن لزم.');
    const body = String(req.body?.body || '').trim().slice(0, 2000);
    if (body.length < 2) throw new HR.HrError('اكتب الرد أولاً');
    await db.prepare("INSERT INTO hr_request_events (request_id, author_type, kind, body) VALUES (?, 'employee', 'comment', ?)").run(r.id, body);
    await db.prepare('UPDATE hr_requests SET updated_at = ? WHERE id = ?').run(now(), r.id);
    res.status(201).json({ ok: true });
  }));
  router.post('/requests/:id/cancel', ready, h(async (req, res) => {
    const r = await own(req);
    if (r.status !== 'pending') throw new HR.HrError('لا يمكن إلغاء الطلب بعد بدء مراجعته.');
    await db.prepare("UPDATE hr_requests SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), r.id);
    await db.prepare("INSERT INTO hr_request_events (request_id, author_type, kind, to_status, body) VALUES (?, 'employee', 'status', 'cancelled', 'ألغى الموظف الطلب')").run(r.id);
    res.json({ ok: true });
  }));
  void config;
}

// ═════════════ لوحة التحكم ═════════════
function registerAdminRequestRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int, bool }) {
  const h = (fn) => wrap(async (req, res, next) => {
    try { return await fn(req, res, next); } catch (e) {
      if (e instanceof HR.HrError) throw new HttpError(e.status, e.message);
      throw e;
    }
  });
  const seesConfidential = (req) => can(req.admin, 'manage_hr');
  const hiddenTypes = (req) => (seesConfidential(req) ? [] : R.CONFIDENTIAL_TYPES);

  async function getRequest(req) {
    const r = await db.prepare(`SELECT ${DETAIL_COLS}, e.full_name AS employee_name, e.employee_number, e.job_title, d.name AS department_name, a.full_name AS decided_by_name
      FROM hr_requests r JOIN employees e ON e.id = r.employee_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN admin_users a ON a.id = r.decided_by
      WHERE r.id = ?`).get(int(req.params.id, { min: 1, required: true, name: 'الطلب' }));
    if (!r) throw new HttpError(404, 'الطلب غير موجود');
    if (hiddenTypes(req).includes(r.type)) throw new HttpError(403, 'الشكاوى والتظلمات سرية ولا يطّلع عليها إلا مسؤولو الموارد البشرية.');
    return r;
  }

  router.get('/hr/requests/meta', need('view_hr'), h(async (req, res) => {
    res.json({ types: R.catalog(), statuses: R.STATUS, can_manage: can(req.admin, 'manage_hr'), confidential_hidden: !seesConfidential(req) });
  }));

  router.get('/hr/requests', need('view_hr'), h(async (req, res) => {
    const where = []; const p = [];
    const hidden = hiddenTypes(req);
    if (hidden.length) { where.push(`r.type NOT IN (${hidden.map(() => '?').join(',')})`); p.push(...hidden); }
    const base = [...where]; const baseP = [...p];
    const st = String(req.query.status || 'open');
    if (st === 'open') where.push("r.status IN ('pending','in_review')");
    else if (st === 'closed') where.push("r.status IN ('approved','rejected','completed','cancelled')");
    else if (R.STATUS[st]) { where.push('r.status = ?'); p.push(st); }
    if (req.query.type && R.TYPES[req.query.type]) { where.push('r.type = ?'); p.push(String(req.query.type)); }
    if (req.query.employee) { where.push('r.employee_id = ?'); p.push(int(req.query.employee, { min: 1 })); }
    const W = (w) => (w.length ? 'WHERE ' + w.join(' AND ') : '');
    const rows = await db.prepare(`SELECT ${LIST_COLS}, e.full_name AS employee_name, e.employee_number, d.name AS department_name,
        (SELECT COUNT(*) FROM hr_request_events ev WHERE ev.request_id = r.id AND ev.kind = 'comment') AS comments
      FROM hr_requests r JOIN employees e ON e.id = r.employee_id LEFT JOIN departments d ON d.id = e.department_id
      ${W(where)} ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END, r.id DESC LIMIT 500`).all(...p);
    const counts = await db.prepare(`SELECT r.status, COUNT(*) c FROM hr_requests r ${W(base)} GROUP BY r.status`).all(...baseP);
    const by = Object.fromEntries(Object.keys(R.STATUS).map((k) => [k, 0]));
    counts.forEach((c) => { by[c.status] = Number(c.c); });
    res.json({ items: rows.map(R.summaryOut), counts: by });
  }));

  router.get('/hr/requests/:id', need('view_hr'), h(async (req, res) => {
    const r = await getRequest(req);
    const out = R.detailOut(r);
    out.job_title = r.job_title;
    const extra = {};
    if (r.type === 'leave') extra.leave_balance = await R.leaveBalance(db, r.employee_id, await getSettings(db, 0));
    const recent = await db.prepare(`SELECT ${LIST_COLS} FROM hr_requests r WHERE r.employee_id = ? AND r.id != ? ORDER BY r.id DESC LIMIT 5`).all(r.employee_id, r.id);
    extra.other_requests = recent.filter((x) => !hiddenTypes(req).includes(x.type)).map(R.summaryOut);
    await audit(db, req, 'hr_request_viewed', { entityType: 'hr_request', entityId: r.id });
    res.json({ request: out, events: await eventsOf(db, r.id, { includeInternal: true }), ...extra });
  }));

  router.get('/hr/requests/:id/attachment', need('view_hr'), h(async (req, res) => {
    const r = await getRequest(req);
    const row = await db.prepare('SELECT reference, attachment, attachment_mime FROM hr_requests WHERE id = ? AND attachment IS NOT NULL').get(r.id);
    if (!row) throw new HttpError(404, 'لا يوجد مرفق.');
    sendAttachment(res, row, req.query.download);
  }));

  router.post('/hr/requests/:id/status', need('manage_hr'), h(async (req, res) => {
    const r = await getRequest(req);
    const to = String(req.body?.status || '');
    const note = str(req.body?.note, { max: 2000, name: 'الملاحظة' }) || null;
    if (R.FINAL.includes(r.status)) throw bad('هذا الطلب مغلق.');
    const allowed = r.status === 'pending' ? ['in_review', ...R.outcomes(r.type)] : R.outcomes(r.type);
    if (!allowed.includes(to)) throw bad('حالة غير مسموحة لهذا الطلب.');
    if (to === 'rejected' && !note) throw bad('اذكر سبب الرفض ليطّلع عليه الموظف.');
    let data = HR.parseJSON(r.data, {});
    // اعتماد إجازة بعدد أيام مختلف (مثلاً بعد استبعاد العطل)
    if (r.type === 'leave' && to === 'approved' && req.body?.days != null && req.body.days !== '') {
      const days = int(req.body.days, { min: 1, max: 365, name: 'عدد الأيام' });
      if (days !== data.days) data = { ...data, requested_days: data.days, days };
    }
    const final = R.FINAL.includes(to);
    await tx(db, async (t) => {
      await t.prepare(`UPDATE hr_requests SET status = ?, data = ?, updated_at = ?${final ? ', decided_by = ?, decided_at = ?, decision_note = ?' : ''} WHERE id = ?`)
        .run(...[to, JSON.stringify(data), now(), ...(final ? [req.admin.id, now(), note] : []), r.id]);
      await t.prepare("INSERT INTO hr_request_events (request_id, author_type, admin_id, kind, to_status, body) VALUES (?, 'admin', ?, 'status', ?, ?)").run(r.id, req.admin.id, to, note);
    });
    await audit(db, req, 'hr_request_status', { entityType: 'hr_request', entityId: r.id, details: { reference: r.reference, from: r.status, to } });
    const label = R.TYPES[r.type].label;
    const msg = {
      in_review: `طلبك ${r.reference} (${label}) قيد المراجعة الآن.`,
      approved: `تمت الموافقة على طلبك ${r.reference} (${label}).`,
      completed: `تم إنجاز طلبك ${r.reference} (${label}).`,
      rejected: `لم تتم الموافقة على طلبك ${r.reference} (${label}).`,
    }[to];
    const n = await notifyEmployees(db, config, [r.employee_id], {
      kind: 'request', title: `${label}: ${R.STATUS[to]}`, body: msg + (note ? `\n${note}` : ''), link: `#/requests/${r.id}`,
    }, { adminId: req.admin.id });
    res.json({ ok: true, pushed: n.pushed });
  }));

  router.post('/hr/requests/:id/comments', need('manage_hr'), h(async (req, res) => {
    const r = await getRequest(req);
    const body = str(req.body?.body, { max: 2000, required: true, name: 'الرد' });
    const internal = bool(req.body?.internal) ? 1 : 0;
    await db.prepare("INSERT INTO hr_request_events (request_id, author_type, admin_id, kind, body, internal) VALUES (?, 'admin', ?, 'comment', ?, ?)").run(r.id, req.admin.id, body, internal);
    await db.prepare('UPDATE hr_requests SET updated_at = ? WHERE id = ?').run(now(), r.id);
    await audit(db, req, 'hr_request_comment', { entityType: 'hr_request', entityId: r.id, details: { internal: !!internal } });
    if (!internal) {
      await notifyEmployees(db, config, [r.employee_id], {
        kind: 'request', title: `رد على طلبك ${r.reference}`, body: body.slice(0, 300), link: `#/requests/${r.id}`,
      }, { adminId: req.admin.id });
    }
    res.status(201).json({ ok: true });
  }));
}

/** عدد الطلبات المفتوحة (للوحة الموارد البشرية وشارة القائمة). */
async function openRequestCounts(db, { includeConfidential }) {
  const hidden = includeConfidential ? [] : R.CONFIDENTIAL_TYPES;
  const rows = await db.prepare(`SELECT status, COUNT(*) c FROM hr_requests WHERE status IN ('pending','in_review')
    ${hidden.length ? `AND type NOT IN (${hidden.map(() => '?').join(',')})` : ''} GROUP BY status`).all(...hidden);
  const out = { pending: 0, in_review: 0 };
  rows.forEach((r) => { out[r.status] = Number(r.c); });
  return out;
}

module.exports = { registerPortalRequestRoutes, registerAdminRequestRoutes, openRequestCounts };
