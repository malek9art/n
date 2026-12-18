'use strict';
/* إدارة المناديب — المرحلة الأولى (قراءة فقط من نظام المناديب):
   /api/admin/agents/...  الاطلاع view_agents، التصدير export_agents، ربط المندوب بملفه الوظيفي manage_agents.
   لا يوجد أي مسار يكتب على بيانات نظام المناديب؛ الكتابة الوحيدة هي جدول الربط agent_links في مخطط النظام. */
const ExcelJS = require('exceljs');
const { tx, getSettings, setSetting } = require('../db');
const { audit } = require('../lib/audit');
const AG = require('../lib/agents');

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
      currency: AG.CURRENCY, today: AG.today(), types: AG.TYPE_LABEL, roles: AG.ROLE_LABEL,
      users: us.map((u) => ({ id: u.id, name: u.display_name || u.username, role: u.role, is_active: u.is_active })), companies: cs, banks: bs,
    });
  }));

  router.get('/agents/overview', need('view_agents'), wrap(async (req, res) => {
    res.json(await AG.overview(db, date(req.query.date, AG.today())));
  }));

  router.get('/agents/users', need('view_agents'), wrap(async (req, res) => {
    res.json({ items: await AG.users(db), currency: AG.CURRENCY });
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
}

module.exports = { registerAdminAgentRoutes };
