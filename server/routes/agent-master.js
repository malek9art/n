'use strict';
/* إدارة المناديب — المرحلة الخامسة: /api/admin/agents/md/* و /api/admin/agents/journal...
   العرض view_agents، تعديل البيانات الأساسية manage_agents، القيود اليدوية والإقفال اليومي journal_agents
   (نطاق مستقل يُمنح لكل مستخدم على حدة)، أرشيف الفترة export_agents.
   كل كتابة تمر عبر lib/agent-master وبهوية حساب الإدارة المربوط بالمستخدم. */
const ExcelJS = require('exceljs');
const { audit } = require('../lib/audit');
const AG = require('../lib/agents');
const OPS = require('../lib/agent-ops');
const MD = require('../lib/agent-master');
const YC = require('../lib/agent-yearclose');

function registerAgentMasterRoutes(router, { db, need, wrap, bad, HttpError }) {
  const can = (a, perm) => require('./admin').can(a, perm);
  const id = (v) => {
    const s = String(v || '');
    if (!/^[A-Za-z0-9-]{1,64}$/.test(s)) throw bad('معرّف غير صالح');
    return s;
  };
  const KIND_LABEL = { bank: 'حساب بنكي', company: 'شركة', debtor: 'عميل مدين', expense: 'نوع مصروف' };

  async function exec(req, op, args, action, details) {
    let out;
    try { out = await MD.run(db, req.admin.id, op, args); } catch (e) {
      if (e instanceof OPS.OpError) throw new HttpError(e.status || 400, e.message);
      throw e;
    }
    await audit(db, req, action, { entityType: 'agents', details: { ...details, operator: out.operator.name, mode: out.mode,
      voucher: out.result && out.result.voucher ? out.result.voucher : undefined } });
    return { ok: true, mode: out.mode, result: out.result };
  }
  async function status(req) {
    const [mode, operator] = await Promise.all([MD.mode(db), OPS.operatorOf(db, req.admin.id)]);
    return { mode, operator, ready: mode !== 'off' && !!(operator && operator.valid) };
  }

  // ═════ البيانات الأساسية ═════
  router.get('/agents/md', need('view_agents'), wrap(async (req, res) => {
    const [st, snap] = await Promise.all([status(req), MD.snapshot(db)]);
    if (!can(req.admin, 'manage_agents')) snap.employees = [];
    res.json({ ...st, can_edit: can(req.admin, 'manage_agents') && st.ready, currency: AG.CURRENCY, ...snap });
  }));

  router.post('/agents/md/agents', need('manage_agents'), wrap(async (req, res) => {
    const data = MD.cleanAgent(req.body || {}, true);
    const r = await exec(req, 'agentSave', { id: null, data }, 'agent_account_created',
      { name: data.display_name, opening_balance: data.opening_balance || 0, employee_id: data.employee_id });
    res.status(201).json(r);
  }));
  router.put('/agents/md/agents/:id', need('manage_agents'), wrap(async (req, res) => {
    const data = MD.cleanAgent(req.body || {}, false);
    res.json(await exec(req, 'agentSave', { id: id(req.params.id), data }, 'agent_account_updated',
      { agent_id: req.params.id, name: data.display_name, is_active: data.is_active,
        limits: { companies: data.allowed_companies.length, banks: data.allowed_banks.length, users: data.allowed_users.length } }));
  }));

  router.post('/agents/md/banks', need('manage_agents'), wrap(async (req, res) => {
    const data = MD.cleanBank(req.body || {});
    res.status(201).json(await exec(req, 'bankSave', { id: null, data }, 'agent_bank_created', { name: data.name, ceiling: data.financial_ceiling }));
  }));
  router.put('/agents/md/banks/:id', need('manage_agents'), wrap(async (req, res) => {
    const data = MD.cleanBank(req.body || {});
    res.json(await exec(req, 'bankSave', { id: id(req.params.id), data }, 'agent_bank_updated', { bank_id: req.params.id, name: data.name, ceiling: data.financial_ceiling }));
  }));

  router.post('/agents/md/companies', need('manage_agents'), wrap(async (req, res) => {
    const name = String((req.body && req.body.name) || '').trim().slice(0, 100);
    if (!name) throw bad('اسم الشركة مطلوب');
    res.status(201).json(await exec(req, 'companySave', { id: null, name }, 'agent_company_created', { name }));
  }));
  router.put('/agents/md/companies/:id', need('manage_agents'), wrap(async (req, res) => {
    const name = String((req.body && req.body.name) || '').trim().slice(0, 100);
    if (!name) throw bad('اسم الشركة مطلوب');
    res.json(await exec(req, 'companySave', { id: id(req.params.id), name }, 'agent_company_updated', { company_id: req.params.id, name }));
  }));

  router.post('/agents/md/debtors', need('manage_agents'), wrap(async (req, res) => {
    const data = MD.cleanDebtor(req.body || {});
    res.status(201).json(await exec(req, 'debtorSave', { id: null, data }, 'agent_debtor_created', { name: data.name, debt_amount: data.debt_amount, agents: data.assigned_agents.length }));
  }));
  router.put('/agents/md/debtors/:id', need('manage_agents'), wrap(async (req, res) => {
    const data = MD.cleanDebtor(req.body || {});
    res.json(await exec(req, 'debtorSave', { id: id(req.params.id), data }, 'agent_debtor_updated',
      { debtor_id: req.params.id, name: data.name, debt_amount: data.debt_amount, agents: data.assigned_agents.length }));
  }));

  router.post('/agents/md/expenses', need('manage_agents'), wrap(async (req, res) => {
    const name = String((req.body && req.body.name) || '').trim().slice(0, 60);
    if (!name) throw bad('اسم نوع المصروف مطلوب');
    res.status(201).json(await exec(req, 'expenseCreate', { name }, 'agent_expense_type_created', { name }));
  }));

  // حذف آمن لحساب مندوب (بلا أي أثر) — وإلا يُطلب إيقافه
  router.delete('/agents/md/agents/:id', need('manage_agents'), wrap(async (req, res) => {
    const target = id(req.params.id);
    res.json(await exec(req, 'agentDelete', { id: target }, 'agent_account_deleted', { agent_id: target }));
  }));
  router.delete('/agents/md/:kind/:id', need('manage_agents'), wrap(async (req, res) => {
    const kind = { banks: 'bank', companies: 'company', debtors: 'debtor', expenses: 'expense' }[req.params.kind];
    if (!kind) throw bad('نوع غير صالح');
    const target = id(req.params.id);
    res.json(await exec(req, 'remove', { kind, id: target }, 'agent_master_deleted', { kind: KIND_LABEL[kind], id: target }));
  }));

  router.put('/agents/md/expenses/:id', need('manage_agents'), wrap(async (req, res) => {
    const name = String((req.body && req.body.name) || '').trim().slice(0, 60);
    if (!name) throw bad('اسم نوع المصروف مطلوب');
    res.json(await exec(req, 'expenseRename', { id: id(req.params.id), name }, 'agent_expense_type_renamed', { expense_id: req.params.id, name }));
  }));

  // ═════ الدفعة الثانية: وظائف الإدارة الناقصة مقارنة بالتطبيق القديم ═════
  const cleaned = (fn, b) => { try { return fn(b || {}); } catch (e) { if (e instanceof OPS.OpError) throw bad(e.message); throw e; } };

  // كلمة مرور المندوب في التطبيق القديم — لا تُسجَّل في أي سجل
  router.post('/agents/md/agents/:id/password', need('manage_agents'), wrap(async (req, res) => {
    const target = id(req.params.id);
    const password = cleaned((b) => MD.cleanPassword(b.password), req.body);
    if (!req.body || req.body.password_confirm !== password) throw bad('تأكيد كلمة المرور غير مطابق');
    res.json(await exec(req, 'agentPassword', { id: target, password }, 'agent_password_reset', { agent_id: target }));
  }));

  // إشعار للمناديب (للكل أو لمحددين)
  router.post('/agents/notify', need('operate_agents'), wrap(async (req, res) => {
    const data = cleaned(MD.cleanNotify, req.body);
    res.status(201).json(await exec(req, 'notify', { data }, 'agent_notification_sent',
      { title: data.title, type: data.type, target: data.target === 'all' ? 'all' : data.target.length }));
  }));

  // الإيداعات الفاشلة: إضافة وتعديل وحذف آمن
  router.post('/agents/failed', need('operate_agents'), wrap(async (req, res) => {
    const data = cleaned(MD.cleanFd, req.body);
    res.status(201).json(await exec(req, 'fdSave', { id: null, data }, 'agent_failed_deposit_created', { amount: data.amount, date: data.date, agent_id: data.agent_id }));
  }));
  router.put('/agents/failed/:id', need('operate_agents'), wrap(async (req, res) => {
    const data = cleaned(MD.cleanFd, req.body);
    res.json(await exec(req, 'fdSave', { id: id(req.params.id), data }, 'agent_failed_deposit_updated', { fd_id: req.params.id, amount: data.amount, date: data.date }));
  }));
  router.delete('/agents/failed/:id', need('operate_agents'), wrap(async (req, res) => {
    const target = id(req.params.id);
    res.json(await exec(req, 'fdDelete', { id: target }, 'agent_failed_deposit_deleted', { fd_id: target }));
  }));

  // ═════ القيود اليدوية والإقفال اليومي ═════
  router.get('/agents/journal', need('journal_agents'), wrap(async (req, res) => {
    const [st, accounts, recent, closed] = await Promise.all([status(req), MD.chart(db), MD.journals(db), MD.closings(db)]);
    res.json({ ...st, today: AG.today(), currency: AG.CURRENCY, accounts, journals: recent, closings: closed,
      last_closed: closed.length ? closed[0].date : null, can_post: st.ready, can_close: st.ready && st.operator.role === 'admin' });
  }));
  router.post('/agents/journal', need('journal_agents'), wrap(async (req, res) => {
    let data;
    try { data = MD.cleanJournal(req.body || {}); } catch (e) { if (e instanceof OPS.OpError) throw bad(e.message); throw e; }
    const r = await exec(req, 'journal', { data }, 'agent_journal_posted',
      { amount: data.total, date: data.date, lines: data.lines.map((l) => `${l.account_id}: ${l.debit ? 'مدين ' + l.debit : 'دائن ' + l.credit}`), description: data.description });
    res.status(r.result && r.result.duplicate ? 200 : 201).json(r);
  }));
  router.post('/agents/close', need('journal_agents'), wrap(async (req, res) => {
    const date = String((req.body && req.body.date) || '');
    if (!AG.isDate(date)) throw bad('التاريخ غير صحيح');
    if (!req.body || req.body.confirm !== date) throw bad('اكتب تاريخ اليوم المراد إقفاله للتأكيد');
    res.json(await exec(req, 'close', { date }, 'agent_daily_close', { date }));
  }));

  // أرشيف فترة (للحفظ قبل أي إقفال أو للمراجعة): العمليات + القيود + الأرصدة الحالية
  router.get('/agents/archive.xlsx', need('export_agents'), wrap(async (req, res) => {
    const to = req.query.to && AG.isDate(String(req.query.to)) ? String(req.query.to) : AG.today();
    const from = req.query.from && AG.isDate(String(req.query.from)) ? String(req.query.from) : AG.addDays(to, -30);
    if (from > to) throw bad('بداية الفترة بعد نهايتها');
    if (AG.daysBetween(from, to) > 366) throw bad('الفترة القصوى للأرشيف سنة واحدة');
    const [txs, ledger, accounts] = await Promise.all([
      AG.transactions(db, { from, to }, { limit: 100000, offset: 0 }),
      db.prepare('SELECT voucher_number, date, account_id, debit, credit, description, reference_id FROM ag_ledger WHERE date >= ? AND date <= ? ORDER BY date, voucher_number').all(from, to),
      MD.chart(db),
    ]);
    const names = Object.fromEntries(accounts.map((a) => [a.account_id, a.name]));
    const wb = new ExcelJS.Workbook();
    wb.creator = 'أبو حذيفة — إدارة المناديب';
    const sheet = (title, cols, rows) => {
      const ws = wb.addWorksheet(title, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
      ws.columns = cols;
      const head = ws.getRow(1);
      head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
      head.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      rows.forEach((r) => ws.addRow(r));
    };
    const money = { numFmt: '#,##0.00' };
    sheet('العمليات', [
      { header: 'التاريخ', key: 'date', width: 12 }, { header: 'الوقت', key: 'time', width: 9 }, { header: 'النوع', key: 'type_label', width: 18 },
      { header: `المبلغ (${AG.CURRENCY})`, key: 'amount', width: 14, style: money }, { header: 'المندوب', key: 'agent_name', width: 24 },
      { header: 'الشركة', key: 'company_name', width: 22 }, { header: 'الحساب البنكي', key: 'bank_name', width: 26 }, { header: 'العميل', key: 'customer_name', width: 22 },
      { header: 'التفاصيل', key: 'details', width: 34 }, { header: 'الحالة', key: 'status', width: 14 }, { header: 'المعرّف', key: 'id', width: 38 },
    ], txs.items.map((t) => ({ ...t, time: t.time ? String(t.time).slice(0, 5) : '', status: t.is_reversed || t.reverses_id ? 'معكوسة' : t.approval_label || '' })));
    sheet('القيود', [
      { header: 'التاريخ', key: 'date', width: 12 }, { header: 'السند', key: 'voucher_number', width: 18 }, { header: 'الحساب', key: 'name', width: 30 },
      { header: 'رمز الحساب', key: 'account_id', width: 42 }, { header: 'مدين', key: 'debit', width: 14, style: money }, { header: 'دائن', key: 'credit', width: 14, style: money },
      { header: 'البيان', key: 'description', width: 44 }, { header: 'العملية', key: 'reference_id', width: 38 },
    ], ledger.map((l) => ({ ...l, name: names[l.account_id] || l.account_id, debit: AG.r2(l.debit), credit: AG.r2(l.credit) })));
    sheet('الأرصدة الحالية', [
      { header: 'المجموعة', key: 'group_label', width: 18 }, { header: 'الحساب', key: 'name', width: 34 }, { header: 'رمز الحساب', key: 'account_id', width: 42 },
      { header: `الرصيد (${AG.CURRENCY})`, key: 'balance', width: 16, style: money },
    ], accounts);
    await audit(db, req, 'agents_archive_export', { entityType: 'agents', details: { from, to, transactions: txs.items.length, ledger: ledger.length } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="agents-archive-${from}_${to}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));
  // ═════ الإقفال السنوي (للمالك فقط، وبحساب «مدير النظام» المربوط) ═════
  const yc = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof OPS.OpError) throw new HttpError(e.status || 400, e.message);
      throw e;
    }
  };
  router.get('/agents/year-close', need('manage_admins'), wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await yc(() => YC.preview(db, req.admin.id, req.query.year)));
  }));
  // ملف الأرشيف يُنزَّل لجهاز المدير فقط ولا يُحفظ في الخادم
  router.post('/agents/year-close/archive', need('manage_admins'), wrap(async (req, res) => {
    const a = await yc(() => YC.buildArchive(db, req.admin.id, req.body && req.body.year, req.admin.full_name || req.admin.username));
    await audit(db, req, 'agents_year_archive', { entityType: 'agents', details: { year: Number(req.body.year), archive: a.id, sha256: a.sha256, bytes: a.bytes, counts: a.counts, mode: a.mode } });
    res.set('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${a.filename}"`);
    res.setHeader('X-Archive-Id', a.id);
    res.setHeader('X-Archive-Sha256', a.sha256);
    res.send(a.buf);
  }));
  router.post('/agents/year-close/execute', need('manage_admins'), wrap(async (req, res) => {
    const out = await yc(() => YC.close(db, req.admin.id, req.body && req.body.year, req.body || {}));
    await audit(db, req, 'agents_year_close', { entityType: 'agents', details: { year: out.result.year, operator: out.operator, mode: out.mode, options: out.options, result: out.result } });
    res.json({ ok: true, mode: out.mode, result: out.result });
  }));
}

module.exports = { registerAgentMasterRoutes };
