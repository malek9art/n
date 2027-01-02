'use strict';
const { isUniqueViolation } = require('./agent-portal');
/* إدارة المناديب — /api/admin/agents/...
   الاطلاع view_agents، التصدير export_agents، ربط المندوب بملفه الوظيفي manage_agents.
   المرحلة الثالثة: تنفيذ العمليات operate_agents — تمر حصراً عبر lib/agent-ops (دوال hudhaifa_hr.ag_op_*
   في الإنتاج) وبهوية حساب الإدارة المربوط بالمستخدم؛ ربط المشغّلين للمالك فقط (manage_admins). */
const ExcelJS = require('exceljs');
const { tx, getSettings, setSetting } = require('../db');
const { audit } = require('../lib/audit');
const AG = require('../lib/agents');
const AP = require('../lib/agent-portal');
const OPS = require('../lib/agent-ops');
const CH = require('../lib/agent-changes');
const ST = require('../lib/agent-statements');
const { registerAgentMasterRoutes } = require('./agent-master');

function registerAdminAgentRoutes(router, { db, need, wrap, HttpError, bad, int }) {
  const date = (v, def) => {
    if (v == null || v === '') return def;
    if (!AG.isDate(String(v))) throw bad('التاريخ غير صحيح');
    return String(v);
  };
  const id = (v) => {
    const s = String(v || '');
    if (!/^[A-Za-z0-9-]{1,64}$/.test(s)) throw bad('معرّف غير صالح');
    return s;
  };
  const opt = (v) => (v == null || v === '' ? '' : id(v));
  function range(q, days = 30) {
    const to = date(q.to, AG.today());
    const from = date(q.from, AG.addDays(to, -(days - 1)));
    if (from > to) throw bad('بداية الفترة بعد نهايتها');
    return { from, to };
  }
  function txQuery(q) {
    const r = { from: date(q.from, ''), to: date(q.to, ''), type: q.type ? String(q.type) : '', agent: opt(q.agent), company: opt(q.company), bank: opt(q.bank),
      status: ['live', 'pending', 'rejected', 'reversed'].includes(q.status) ? q.status : '', q: q.q ? String(q.q).slice(0, 80) : '' };
    if (r.type && !AG.TYPE_LABEL[r.type]) throw bad('نوع العملية غير صالح');
    return r;
  }

  router.get('/agents/meta', need('view_agents'), wrap(async (req, res) => {
    const [us, cs, bs] = await Promise.all([
      AG.users(db),
      db.prepare('SELECT id, name FROM ag_companies ORDER BY name').all(),
      db.prepare('SELECT id, name, account_number, company_id FROM ag_bank_accounts ORDER BY name').all(),
    ]);
    res.json({
      currency: AG.CURRENCY, today: AG.today(), types: AG.TYPE_LABEL, roles: AG.ROLE_LABEL, expense_types: AP.EXPENSE_TYPES,
      users: us.map((u) => ({ id: u.id, name: u.display_name || u.username, role: u.role, is_active: u.is_active })), companies: cs, banks: bs,
    });
  }));

  router.get('/agents/overview', need('view_agents'), wrap(async (req, res) => {
    res.json(await AG.overview(db, date(req.query.date, AG.today())));
  }));

  router.get('/agents/users', need('view_agents'), wrap(async (req, res) => {
    const [items, acks] = await Promise.all([AG.users(db), AP.noticeAcks(db)]);
    const acked = new Map(acks.map((a) => [Number(a.employee_id), { at: a.acked_at, amount: a.amount == null ? null : Math.round(Number(a.amount) * 100) / 100 }]));
    for (const u of items) u.opening_ack = u.employee ? (acked.get(Number(u.employee.id)) || null) : null;
    res.json({ items, currency: AG.CURRENCY });
  }));

  router.get('/agents/users/:id', need('view_agents'), wrap(async (req, res) => {
    const { from, to } = range(req.query);
    const d = await AG.agentDetail(db, id(req.params.id), from, to);
    if (!d) throw new HttpError(404, 'المستخدم غير موجود في نظام المناديب');
    res.json({ ...d, currency: AG.CURRENCY });
  }));

  // ربط حساب المندوب بملفه الوظيفي (أو فك الربط بإرسال employee_id = null)
  router.put('/agents/users/:id/link', need('manage_agents'), wrap(async (req, res) => {
    const agentId = id(req.params.id);
    const u = await db.prepare('SELECT id, display_name, username FROM ag_users WHERE id = ?').get(agentId);
    if (!u) throw new HttpError(404, 'المستخدم غير موجود في نظام المناديب');
    const raw = req.body ? req.body.employee_id : null;
    const empId = raw == null || raw === '' ? null : int(raw, { min: 1, required: true, name: 'الموظف' });
    let emp = null;
    if (empId) {
      emp = await db.prepare('SELECT id, full_name, employee_number FROM employees WHERE id = ?').get(empId);
      if (!emp) throw bad('الموظف غير موجود');
      const other = await db.prepare('SELECT agent_id FROM agent_links WHERE employee_id = ? AND agent_id <> ?').get(empId, agentId);
      if (other) {
        const o = await db.prepare('SELECT display_name, username FROM ag_users WHERE id = ?').get(other.agent_id);
        throw bad(`هذا الموظف مربوط بحساب مندوب آخر${o ? ' (' + (o.display_name || o.username) + ')' : ''}. افصل الربط هناك أولاً.`);
      }
    }
    const before = await db.prepare('SELECT employee_id FROM agent_links WHERE agent_id = ?').get(agentId);
    await tx(db, async (t) => {
      await t.prepare('DELETE FROM agent_links WHERE agent_id = ?').run(agentId);
      if (empId) await t.prepare('INSERT INTO agent_links (agent_id, employee_id, linked_by) VALUES (?, ?, ?)').run(agentId, empId, req.admin.id);
    });
    await audit(db, req, empId ? 'agent_linked' : 'agent_unlinked', { entityType: 'agent', entityId: null,
      details: { agent: u.display_name || u.username, employee: emp ? `${emp.full_name} (${emp.employee_number})` : null, previous_employee_id: before ? before.employee_id : null } });
    res.json({ ok: true, employee: emp });
  }));

  router.get('/agents/link-options', need('manage_agents'), wrap(async (req, res) => {
    const rows = await db.prepare(`SELECT e.id, e.full_name, e.employee_number, e.is_active, d.name AS department_name, l.agent_id
      FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN agent_links l ON l.employee_id = e.id
      ORDER BY e.is_active DESC, e.full_name`).all();
    res.json({ items: rows.map((r) => ({ ...r, is_active: !!r.is_active })) });
  }));

  router.get('/agents/transactions', need('view_agents'), wrap(async (req, res) => {
    const q = txQuery(req.query);
    const page = Math.max(1, Number(req.query.page) || 1), per = 50;
    const r = await AG.transactions(db, q, { limit: per, offset: (page - 1) * per });
    res.json({ ...r, page, per_page: per, pages: Math.max(1, Math.ceil(r.total / per)), currency: AG.CURRENCY });
  }));

  router.get('/agents/transactions/export.xlsx', need('export_agents'), wrap(async (req, res) => {
    const q = txQuery(req.query);
    const r = await AG.transactions(db, q, { limit: 20000, offset: 0 });
    const wb = new ExcelJS.Workbook();
    wb.creator = 'أبو حذيفة — إدارة المناديب';
    const ws = wb.addWorksheet('العمليات', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'التاريخ', key: 'date', width: 12 }, { header: 'الوقت', key: 'time', width: 9 }, { header: 'النوع', key: 'type_label', width: 18 },
      { header: `المبلغ (${AG.CURRENCY})`, key: 'amount', width: 14, style: { numFmt: '#,##0.00' } }, { header: 'المندوب', key: 'agent_name', width: 24 },
      { header: 'الشركة', key: 'company_name', width: 24 }, { header: 'الحساب البنكي', key: 'bank_name', width: 28 }, { header: 'العميل', key: 'customer_name', width: 24 },
      { header: 'من', key: 'from_agent_name', width: 20 }, { header: 'إلى', key: 'to_agent_name', width: 20 }, { header: 'نوع المصروف', key: 'expense_type', width: 14 },
      { header: 'التفاصيل', key: 'details', width: 34 }, { header: 'الحالة', key: 'status', width: 16 },
    ];
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
    head.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    for (const t of r.items) {
      ws.addRow({ ...t, time: t.time ? String(t.time).slice(0, 5) : '', status: t.is_reversed || t.reverses_id ? 'معكوسة' : t.approval_label || '' });
    }
    await audit(db, req, 'agents_export', { entityType: 'agents', details: { filters: q, rows: r.items.length } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="agents-transactions-${AG.today()}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));

  router.get('/agents/banks', need('view_agents'), wrap(async (req, res) => {
    res.json({ ...(await AG.banks(db, date(req.query.date, AG.today()))), currency: AG.CURRENCY });
  }));

  router.get('/agents/debtors', need('view_agents'), wrap(async (req, res) => {
    res.json({ ...(await AG.debtors(db, req.query.q ? String(req.query.q).slice(0, 80) : '')), currency: AG.CURRENCY });
  }));

  router.get('/agents/issues', need('view_agents'), wrap(async (req, res) => {
    res.json({ ...(await AG.issues(db)), currency: AG.CURRENCY });
  }));

  // ───────── المرحلة الثانية ─────────
  const cfg = async () => AG.alertSettings(await getSettings(db, 0));

  router.get('/agents/alerts', need('view_agents'), wrap(async (req, res) => {
    res.json({ ...(await AG.alerts(db, date(req.query.date, AG.today()), await cfg())), currency: AG.CURRENCY });
  }));

  router.put('/agents/alert-settings', need('manage_agents'), wrap(async (req, res) => {
    const b = req.body || {};
    const num = (v, name, max) => {
      const x = Number(v);
      if (!Number.isFinite(x) || x < 0 || x > max) throw bad(`قيمة «${name}» غير صحيحة`);
      return String(Math.round(x));
    };
    const vals = {
      agents_cash_limit: num(b.cash_limit, 'حد العهدة النقدية', 100000000),
      agents_ceiling_pct: num(b.ceiling_pct, 'نسبة السقف', 100),
      agents_failed_days: num(b.failed_days, 'أيام الإيداع الفاشل', 365),
      agents_idle_alert: b.idle_alert ? '1' : '0',
    };
    for (const [k, v] of Object.entries(vals)) await setSetting(db, 0, k, v);
    await audit(db, req, 'agents_alert_settings', { entityType: 'settings', details: vals });
    res.json({ ok: true, settings: await cfg() });
  }));

  function perfRange(q) {
    const r = range(q, 30);
    if (AG.daysBetween(r.from, r.to) > 366) throw bad('أقصى مدة للتقرير سنة واحدة');
    return r;
  }
  router.get('/agents/performance', need('view_agents'), wrap(async (req, res) => {
    const { from, to } = perfRange(req.query);
    res.json(await AG.performance(db, from, to));
  }));

  router.get('/agents/performance/export.xlsx', need('export_agents'), wrap(async (req, res) => {
    const { from, to } = perfRange(req.query);
    const r = await AG.performance(db, from, to);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'أبو حذيفة — إدارة المناديب';
    const ws = wb.addWorksheet('أداء المناديب', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }] });
    ws.mergeCells('A1:N1');
    ws.getCell('A1').value = `تقرير أداء المناديب من ${from} إلى ${to} (المبالغ بـ${AG.CURRENCY}) — المقارنة مع ${r.previous.from} إلى ${r.previous.to}`;
    ws.getCell('A1').font = { bold: true, size: 12 };
    const cols = [['المندوب', 26], ['الملف الوظيفي', 24], ['أيام النشاط', 10], ['التحصيل', 14], ['عدد', 7], ['متوسط يومي', 13], ['الفترة السابقة', 14], ['التغير ٪', 10],
      ['الإيداع', 14], ['نسبة الإيداع ٪', 12], ['السحب البنكي', 13], ['المصروفات', 12], ['تسليم صادر', 12], ['الرصيد الحالي', 14]];
    ws.getRow(2).values = cols.map((c) => c[0]);
    cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; });
    const head = ws.getRow(2);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
    head.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    for (const x of r.rows) {
      ws.addRow([x.name, x.employee ? `${x.employee.full_name} (${x.employee.employee_number})` : '', x.active_days, x.collection.amount, x.collection.count, x.avg_daily_collection,
        x.prev_collection, x.collection_change, x.deposit.amount, x.deposit_ratio, x.bank_withdrawal.amount, x.expense.amount, x.delivery_out.amount, x.balance]);
    }
    const t = ws.addRow(['الإجمالي', '', '', r.totals.collection, '', '', r.totals.prev_collection, r.totals.collection_change, r.totals.deposit, '', r.totals.bank_withdrawal, r.totals.expense, '', '']);
    t.font = { bold: true };
    for (const i of [4, 6, 7, 9, 11, 12, 13, 14]) ws.getColumn(i).numFmt = '#,##0.00';
    await audit(db, req, 'agents_export', { entityType: 'agents', details: { report: 'performance', from, to, rows: r.rows.length } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="agents-performance-${from}-${to}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));

  // بطاقة المندوب في ملف الموظف (الموارد البشرية)
  router.get('/agents/by-employee/:eid', need('view_agents'), wrap(async (req, res) => {
    const eid = int(req.params.eid, { min: 1, required: true, name: 'الموظف' });
    res.json({ agent: await AG.byEmployee(db, eid) });
  }));

  // ───────── المرحلة الثالثة: تنفيذ العمليات ─────────
  const text = (v, max = 300) => (v == null ? '' : String(v).trim().slice(0, max));
  async function exec(req, op, target, extra, action, details) {
    let out;
    try {
      out = await OPS.run(db, req.admin.id, op, target, extra);
    } catch (e) {
      if (e instanceof OPS.OpError) throw new HttpError(e.status, e.message);
      throw e;
    }
    await audit(db, req, action, { entityType: 'agent_op', entityId: null,
      details: { ...details, target, operator: out.operator.name, mode: out.mode, voucher: out.result && out.result.voucher ? out.result.voucher : undefined } });
    return { ok: true, mode: out.mode, result: out.result };
  }

  router.get('/agents/ops/status', need('view_agents'), wrap(async (req, res) => {
    const [mode, operator] = await Promise.all([OPS.mode(db), OPS.operatorOf(db, req.admin.id)]);
    res.json({ mode, operator, fd_next: OPS.FD_NEXT, fd_labels: OPS.FD_LABEL });
  }));

  router.post('/agents/transactions/:id/approve', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id);
    const x = await db.prepare('SELECT type, amount, agent_id FROM ag_transactions WHERE id = ?').get(t);
    res.json(await exec(req, 'approve', t, {}, 'agent_tx_approved', { type: x && x.type, amount: x && x.amount }));
  }));
  router.post('/agents/transactions/:id/reject', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id); const reason = text(req.body && req.body.reason);
    if (!reason) throw bad('سبب الرفض مطلوب');
    const x = await db.prepare('SELECT type, amount FROM ag_transactions WHERE id = ?').get(t);
    res.json(await exec(req, 'reject', t, { reason }, 'agent_tx_rejected', { type: x && x.type, amount: x && x.amount, reason }));
  }));
  router.post('/agents/transactions/:id/reverse', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id);
    if (!req.body || req.body.confirm !== true) throw bad('يلزم تأكيد العكس');
    const x = await db.prepare('SELECT type, amount FROM ag_transactions WHERE id = ?').get(t);
    res.json(await exec(req, 'reverse', t, {}, 'agent_tx_reversed', { type: x && x.type, amount: x && x.amount }));
  }));
  router.post('/agents/transfers/:id/approve', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id);
    const q = await db.prepare('SELECT amount FROM ag_transfer_requests WHERE id = ?').get(t);
    res.json(await exec(req, 'transferApprove', t, {}, 'agent_transfer_approved', { amount: q && q.amount }));
  }));
  router.post('/agents/transfers/:id/reject', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id); const reason = text(req.body && req.body.reason);
    const q = await db.prepare('SELECT amount FROM ag_transfer_requests WHERE id = ?').get(t);
    res.json(await exec(req, 'transferReject', t, { reason }, 'agent_transfer_rejected', { amount: q && q.amount, reason: reason || null }));
  }));
  router.post('/agents/failed/:id/status', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id); const b = req.body || {};
    const status = String(b.status || '');
    if (!OPS.FD_LABEL[status]) throw bad('الحالة غير صالحة');
    let refund = null;
    if (status === 'partial_refund' || status === 'refunded') {
      refund = Number(b.refund);
      if (!Number.isFinite(refund) || refund <= 0) throw bad('يجب إدخال المبلغ المسترد');
      refund = Math.round(refund * 100) / 100;
    }
    const extra = { status, refund, bank_resp: text(b.bank_resp, 500) || null, reject_reason: text(b.reject_reason) || null };
    res.json(await exec(req, 'fdStatus', t, extra, 'agent_failed_deposit_status', { status, refund, reject_reason: extra.reject_reason }));
  }));

  // ربط مستخدمي اللوحة بحسابات الإدارة في نظام المناديب — للمالك فقط
  router.get('/agents/operators', need('manage_admins'), wrap(async (req, res) => {
    const [admins, cands] = await Promise.all([
      db.prepare(`SELECT a.id, a.username, a.full_name, a.role, a.scopes, a.is_active, o.ag_user_id, o.linked_at
        FROM admin_users a LEFT JOIN agent_operators o ON o.admin_id = a.id ORDER BY a.is_active DESC, a.full_name`).all(),
      db.prepare("SELECT id, username, display_name, role, is_active FROM ag_users WHERE role IN ('admin', 'admin_assistant') ORDER BY display_name").all(),
    ]);
    const cmap = Object.fromEntries(cands.map((c) => [c.id, c]));
    const { can } = require('./admin');
    res.json({
      mode: await OPS.mode(db),
      admins: admins.map((a) => ({ id: a.id, username: a.username, full_name: a.full_name, role: a.role, is_active: AG.truthy(a.is_active),
        can_operate: can(a, 'operate_agents'), ag_user_id: a.ag_user_id || null, linked_at: a.linked_at || null,
        ag_user: a.ag_user_id && cmap[a.ag_user_id] ? { name: cmap[a.ag_user_id].display_name || cmap[a.ag_user_id].username, role: cmap[a.ag_user_id].role, is_active: AG.truthy(cmap[a.ag_user_id].is_active) } : null })),
      candidates: cands.map((c) => ({ id: c.id, name: c.display_name || c.username, username: c.username, role: c.role, role_label: AG.ROLE_LABEL[c.role] || c.role, is_active: AG.truthy(c.is_active) })),
    });
  }));
  router.put('/agents/operators/:adminId', need('manage_admins'), wrap(async (req, res) => {
    const adminId = int(req.params.adminId, { min: 1, required: true, name: 'المستخدم' });
    const a = await db.prepare('SELECT id, username, full_name FROM admin_users WHERE id = ?').get(adminId);
    if (!a) throw new HttpError(404, 'المستخدم غير موجود');
    const raw = req.body ? req.body.ag_user_id : null;
    const agId = raw == null || raw === '' ? null : id(raw);
    let u = null;
    if (agId) {
      u = await db.prepare('SELECT id, display_name, username, role, is_active FROM ag_users WHERE id = ?').get(agId);
      if (!u || !['admin', 'admin_assistant'].includes(u.role)) throw bad('الحساب المختار ليس حساب إدارة في نظام المناديب');
      if (!AG.truthy(u.is_active)) throw bad('حساب الإدارة المختار غير نشط في نظام المناديب');
      const other = await db.prepare('SELECT admin_id FROM agent_operators WHERE ag_user_id = ? AND admin_id <> ?').get(agId, adminId);
      if (other) throw bad('هذا الحساب مربوط بمستخدم آخر في اللوحة. افصل الربط هناك أولاً.');
    }
    const before = await db.prepare('SELECT ag_user_id FROM agent_operators WHERE admin_id = ?').get(adminId);
    await tx(db, async (t) => {
      await t.prepare('DELETE FROM agent_operators WHERE admin_id = ?').run(adminId);
      if (agId) await t.prepare('INSERT INTO agent_operators (admin_id, ag_user_id, linked_by) VALUES (?, ?, ?)').run(adminId, agId, req.admin.id);
    });
    await audit(db, req, agId ? 'agent_operator_linked' : 'agent_operator_unlinked', { entityType: 'admin_user', entityId: adminId,
      details: { admin: a.username, ag_user: u ? (u.display_name || u.username) : null, previous: before ? before.ag_user_id : null } });
    res.json({ ok: true });
  }));

  // ───────── المرحلة التكميلية: تسجيل عملية نيابة عن مندوب، تعديل العمليات، الكشوف ─────────
  async function change(req, fn, action, details) {
    let out;
    try { out = await fn(); } catch (e) {
      if (e instanceof OPS.OpError) throw new HttpError(e.status, e.message);
      if (isUniqueViolation(e) && req.body && req.body.key) return { ok: true, result: { success: true, duplicate: true } }; // إرسال متزامن مكرر
      throw e;
    }
    const r = out.result || {};
    if (!r.duplicate) {
      await audit(db, req, action, { entityType: 'agent_op', entityId: null,
        details: { ...details, operator: out.operator.name, mode: out.mode, voucher: r.voucher || undefined, transaction: r.transaction_id || undefined, replaced: r.replaced || undefined } });
    }
    return { ok: true, mode: out.mode, result: r };
  }
  router.get('/agents/changes/status', need('view_agents'), wrap(async (req, res) => {
    res.json({ mode: await CH.mode(db), last_closed: await CH.lastClosed(db), today: AG.today() });
  }));
  router.post('/agents/transactions', need('operate_agents'), wrap(async (req, res) => {
    const b = req.body || {};
    const u = b.agent_id ? await db.prepare('SELECT display_name, username FROM ag_users WHERE id = ?').get(String(b.agent_id).slice(0, 64)) : null;
    const out = await change(req, () => CH.adminTx(db, req.admin.id, b), 'agent_tx_admin_entry',
      { agent: u ? (u.display_name || u.username) : null, type: b.type, amount: Number(b.amount) || null, date: b.date || AG.today() });
    res.status(out.result.duplicate ? 200 : 201).json(out);
  }));
  router.post('/agents/transactions/:id/edit', need('operate_agents'), wrap(async (req, res) => {
    const t = id(req.params.id); const b = req.body || {};
    const x = await db.prepare('SELECT type, amount, date, agent_id FROM ag_transactions WHERE id = ?').get(t);
    if (!x) throw new HttpError(404, 'العملية غير موجودة');
    res.json(await change(req, () => CH.adminEdit(db, req.admin.id, t, b), 'agent_tx_edited',
      { type: x.type, old_amount: Number(x.amount), amount: Number(b.amount) || null, old_date: x.date, date: b.date || x.date }));
  }));

  function stRange(q) {
    const r = range(q, 30);
    if (AG.daysBetween(r.from, r.to) > 366) throw bad('أقصى مدة للكشف سنة واحدة');
    return r;
  }
  async function statementOf(req) {
    const kind = req.params.kind;
    if (kind !== 'company' && kind !== 'bank') throw new HttpError(404, 'نوع الكشف غير معروف');
    const { from, to } = stRange(req.query);
    const r = await ST[kind](db, id(req.params.id), from, to);
    if (!r) throw new HttpError(404, kind === 'company' ? 'الشركة غير موجودة' : 'الحساب البنكي غير موجود');
    return r;
  }
  router.get('/agents/statements/:kind/:id', need('view_agents'), wrap(async (req, res) => {
    res.json({ ...(await statementOf(req)), currency: AG.CURRENCY });
  }));
  router.get('/agents/statements/:kind/:id/export.xlsx', need('export_agents'), wrap(async (req, res) => {
    const r = await statementOf(req);
    const isBank = r.kind === 'bank';
    const wb = new ExcelJS.Workbook();
    wb.creator = 'أبو حذيفة — إدارة المناديب';
    const ws = wb.addWorksheet(isBank ? 'كشف حساب بنكي' : 'كشف شركة', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 3 }] });
    const cols = isBank
      ? [['التاريخ', 12], ['الوقت', 8], ['النوع', 14], ['المندوب', 24], ['إيداع', 14], ['سحب', 14], ['الرصيد', 15], ['التفاصيل', 34]]
      : [['التاريخ', 12], ['الوقت', 8], ['رقم القيد', 18], ['النوع', 14], ['المندوب', 22], ['البيان', 40], ['مدين', 14], ['دائن', 14], ['الرصيد', 15]];
    const last = String.fromCharCode(64 + cols.length);
    ws.mergeCells(`A1:${last}1`);
    ws.getCell('A1').value = `${isBank ? 'كشف الحساب البنكي' : 'كشف الشركة'}: ${r.entity.name}${r.entity.account_number ? ' — ' + r.entity.account_number : ''} — من ${r.from} إلى ${r.to} (${AG.CURRENCY})`;
    ws.getCell('A1').font = { bold: true, size: 12 };
    ws.mergeCells(`A2:${last}2`);
    ws.getCell('A2').value = `الرصيد الافتتاحي: ${r.opening} — ${isBank ? 'الإيداعات' : 'المدين'}: ${r.debit} — ${isBank ? 'السحوبات' : 'الدائن'}: ${r.credit} — الرصيد الختامي: ${r.closing}`;
    ws.getRow(3).values = cols.map((c) => c[0]);
    cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; });
    const head = ws.getRow(3);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
    head.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    for (const x of r.items) {
      ws.addRow(isBank ? [x.date, x.time, x.type_label, x.agent_name || '', x.deposit || null, x.withdrawal || null, x.balance, x.details || '']
        : [x.date, x.time, x.voucher_number || '', x.type_label, x.agent_name || '', x.description || '', x.debit || null, x.credit || null, x.balance]);
    }
    for (const i of (isBank ? [5, 6, 7] : [7, 8, 9])) ws.getColumn(i).numFmt = '#,##0.00';
    await audit(db, req, 'agents_export', { entityType: 'agents', details: { report: r.kind + '_statement', entity: r.entity.name, from: r.from, to: r.to, rows: r.items.length } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="agents-${r.kind}-statement-${r.from}-${r.to}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));
  router.get('/agents/companies/custody', need('view_agents'), wrap(async (req, res) => {
    res.json({ ...(await ST.custody(db, date(req.query.date, AG.today()))), currency: AG.CURRENCY });
  }));

  // المرحلة الخامسة: البيانات الأساسية والقيود والإقفال
  registerAgentMasterRoutes(router, { db, need, wrap, bad, HttpError });
}

module.exports = { registerAdminAgentRoutes };
