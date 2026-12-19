'use strict';
/* إدارة المناديب — المرحلة الأولى (قراءة فقط).
 * المصدر: نظام المناديب القائم (تطبيق المناديب) الذي يشارك قاعدة البيانات نفسها.
 * في الإنتاج تُقرأ البيانات من عروض ag_* في مخطط hudhaifa_hr (فوق جداول public) — لا يكتب هذا القسم على نظام المناديب.
 * القواعد المحاسبية كما في AccountingService.js للتطبيق القديم:
 *   تحصيل لشركة: AGT_ مدين ← COMP_ دائن | تحصيل من مديون: AGT_ مدين ← DEBTOR_SETTLEMENT دائن
 *   إيداع بنكي: COMP_ مدين ← AGT_ دائن  | سحب بنكي: AGT_ مدين ← COMP_ دائن
 *   مصروف: EXP_GENERAL مدين ← AGT_ دائن  | تسليم بين مندوبين: AGT_(المستلم) مدين ← AGT_(المرسل) دائن
 *   تسليم عهدة خارجي: DEBTOR_SETTLEMENT أو GENERAL_FUND مدين ← AGT_ دائن
 * رصيد حساب المندوب (AGT_) = مجموع المدين − مجموع الدائن = النقد الذي في عهدته.
 */

const TZ_OFFSET_H = 3; // التطبيق القديم يعمل بتوقيت الرياض (UTC+3)
const CURRENCY = 'ر.س';

const TYPE_LABEL = {
  collection: 'تحصيل', deposit: 'إيداع بنكي', bank_withdrawal: 'سحب بنكي', expense: 'مصروفات', receipt: 'تحويل',
  delivery: 'تسليم عهدة بين المناديب', refund_settlement: 'تسوية استرداد', failed_deposit_refund: 'استرداد إيداع فاشل',
  journal_entry: 'قيد محاسبي', external_handover: 'تسليم عهدة', debtor_manual_adjustment: 'تعديل رصيد مديون',
};
// أثر العملية على عهدة المندوب: +1 تزيد النقد لديه، −1 تنقصه (يُستخدم للعرض فقط؛ الرصيد الفعلي من دفتر الأستاذ)
const TYPE_DIRECTION = { collection: 1, bank_withdrawal: 1, deposit: -1, expense: -1, external_handover: -1 };
const ROLE_LABEL = { agent: 'مندوب', admin: 'مدير النظام', admin_assistant: 'مساعد إداري' };
const APPROVAL_LABEL = { approved: 'معتمدة', pending: 'بانتظار الاعتماد', rejected: 'مرفوضة' };
const FAILED_STATUS = { pending: 'معلّق', claimed: 'قيد المطالبة', bank_processing: 'إجراءات البنك', partial_refund: 'استرداد جزئي', refunded: 'تم الاسترداد', rejected: 'مرفوض' };
const TRANSFER_STATUS = { pending: 'بانتظار الرد', approved: 'مقبول', accepted: 'مقبول', rejected: 'مرفوض', cancelled: 'ملغى' };

const ACC = { agent: (id) => 'AGT_' + id, company: (id) => 'COMP_' + id };

function today() { return new Date(Date.now() + TZ_OFFSET_H * 3600000).toISOString().slice(0, 10); }
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function isDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')); }
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const truthy = (v) => v === true || v === 1 || v === '1' || v === 't' || v === 'true';

// العمليات «الفعّالة» في الإحصاءات: معتمدة وغير معكوسة وليست قيد عكس
const LIVE = "(t.approval_status IS NULL OR t.approval_status = 'approved') AND (t.is_reversed IS NULL OR NOT t.is_reversed) AND t.reverses_id IS NULL";

async function users(db) {
  const rows = await db.prepare(`SELECT u.id, u.username, u.display_name, u.role, u.is_active, u.last_login, u.account_number, b.balance,
      l.employee_id, e.full_name AS employee_name, e.employee_number, e.is_active AS employee_active
    FROM ag_users u LEFT JOIN ag_balances b ON b.account_id = 'AGT_' || u.id
    LEFT JOIN agent_links l ON l.agent_id = u.id LEFT JOIN employees e ON e.id = l.employee_id
    ORDER BY CASE u.role WHEN 'agent' THEN 0 WHEN 'admin_assistant' THEN 1 ELSE 2 END, u.display_name`).all();
  return rows.map((u) => ({
    ...u, is_active: truthy(u.is_active), balance: r2(u.balance), role_label: ROLE_LABEL[u.role] || u.role,
    employee: u.employee_id ? { id: u.employee_id, full_name: u.employee_name, employee_number: u.employee_number, is_active: truthy(u.employee_active) } : null,
  })).map(({ employee_name, employee_number, employee_active, ...u }) => u); // eslint-disable-line no-unused-vars
}

async function nameMaps(db) {
  const [us, cs, bs] = await Promise.all([
    db.prepare('SELECT id, display_name, username FROM ag_users').all(),
    db.prepare('SELECT id, name FROM ag_companies').all(),
    db.prepare('SELECT id, name, account_number, company_id FROM ag_bank_accounts').all(),
  ]);
  const m = (rows, f) => Object.fromEntries(rows.map((r) => [r.id, f(r)]));
  return { users: m(us, (r) => r.display_name || r.username), companies: m(cs, (r) => r.name), banks: m(bs, (r) => r.name + (r.account_number ? ' — ' + r.account_number : '')) };
}

function decorate(t, names) {
  return {
    ...t, amount: r2(t.amount), is_reversed: truthy(t.is_reversed),
    type_label: TYPE_LABEL[t.type] || t.type, approval_label: APPROVAL_LABEL[t.approval_status] || t.approval_status,
    agent_name: names.users[t.agent_id] || null, company_name: names.companies[t.company_id] || null, bank_name: names.banks[t.bank_account_id] || null,
    from_agent_name: names.users[t.from_agent_id] || null, to_agent_name: names.users[t.to_agent_id] || null, executed_by_name: names.users[t.executed_by] || null,
  };
}

/** شروط فلترة سجل العمليات (مشتركة بين القائمة والتصدير) */
function txFilter(q) {
  const where = [], args = [];
  if (q.from) { where.push('t.date >= ?'); args.push(q.from); }
  if (q.to) { where.push('t.date <= ?'); args.push(q.to); }
  if (q.type) { where.push('t.type = ?'); args.push(q.type); }
  if (q.agent) { where.push('(t.agent_id = ? OR t.from_agent_id = ? OR t.to_agent_id = ?)'); args.push(q.agent, q.agent, q.agent); }
  if (q.company) { where.push('t.company_id = ?'); args.push(q.company); }
  if (q.bank) { where.push('t.bank_account_id = ?'); args.push(q.bank); }
  if (q.status === 'reversed') where.push('(t.is_reversed OR t.reverses_id IS NOT NULL)');
  else if (q.status === 'pending' || q.status === 'rejected') { where.push('t.approval_status = ?'); args.push(q.status); }
  else if (q.status === 'live') where.push(LIVE);
  if (q.q) {
    const like = '%' + String(q.q).toLowerCase() + '%';
    where.push('(LOWER(COALESCE(t.customer_name, \'\')) LIKE ? OR LOWER(COALESCE(t.details, \'\')) LIKE ? OR LOWER(COALESCE(t.expense_type, \'\')) LIKE ?)');
    args.push(like, like, like);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

async function transactions(db, q, { limit = 50, offset = 0 } = {}) {
  const f = txFilter(q);
  const [rows, tot, names] = await Promise.all([
    db.prepare(`SELECT t.* FROM ag_transactions t ${f.sql} ORDER BY t.date DESC, t.time DESC, t.created_at DESC LIMIT ? OFFSET ?`).all(...f.args, limit, offset),
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN ${LIVE} THEN t.amount ELSE 0 END), 0) AS amount FROM ag_transactions t ${f.sql}`).get(...f.args),
    nameMaps(db),
  ]);
  return { items: rows.map((t) => decorate(t, names)), total: Number(tot.n), total_amount: r2(tot.amount) };
}

/** ملخص يوم (أو فترة): مجموع وعدد كل نوع من العمليات الفعّالة */
async function totalsByType(db, from, to, agentId) {
  const args = [from, to]; let extra = '';
  if (agentId) { extra = ' AND (t.agent_id = ? OR t.from_agent_id = ? OR t.to_agent_id = ?)'; args.push(agentId, agentId, agentId); }
  const rows = await db.prepare(`SELECT t.type, COUNT(*) AS n, COALESCE(SUM(t.amount), 0) AS amount FROM ag_transactions t
    WHERE t.date >= ? AND t.date <= ? AND ${LIVE}${extra} GROUP BY t.type`).all(...args);
  const out = {};
  for (const r of rows) out[r.type] = { count: Number(r.n), amount: r2(r.amount), label: TYPE_LABEL[r.type] || r.type };
  return out;
}

/** استهلاك السقف اليومي لكل حساب بنكي (نفس حساب التطبيق القديم: إيداعات اليوم غير المعكوسة) */
async function banks(db, date) {
  const [rows, comps] = await Promise.all([
    db.prepare(`SELECT b.*, COALESCE((SELECT SUM(t.amount) FROM ag_transactions t WHERE t.bank_account_id = b.id AND t.type = 'deposit' AND t.date = ?
        AND (t.is_reversed IS NULL OR NOT t.is_reversed) AND t.reverses_id IS NULL), 0) AS used,
        (SELECT COUNT(*) FROM ag_transactions t WHERE t.bank_account_id = b.id AND t.type = 'deposit' AND t.date = ?
        AND (t.is_reversed IS NULL OR NOT t.is_reversed) AND t.reverses_id IS NULL) AS used_count
      FROM ag_bank_accounts b ORDER BY b.name`).all(date, date),
    db.prepare("SELECT c.id, c.name, c.account_number, b.balance FROM ag_companies c LEFT JOIN ag_balances b ON b.account_id = 'COMP_' || c.id ORDER BY c.name").all(),
  ]);
  const cname = Object.fromEntries(comps.map((c) => [c.id, c.name]));
  const bankRows = rows.map((b) => {
    const ceiling = r2(b.financial_ceiling), used = r2(b.used);
    return { id: b.id, name: b.name, account_number: b.account_number, internal_account_number: b.internal_account_number, company_id: b.company_id,
      company_name: cname[b.company_id] || null, card_holder: b.card_holder, card_last4: b.card_last4, reset_time: b.reset_time,
      ceiling, used, used_count: Number(b.used_count), remaining: r2(Math.max(0, ceiling - used)), pct: ceiling > 0 ? Math.round((used / ceiling) * 1000) / 10 : null };
  });
  return { date, banks: bankRows, companies: comps.map((c) => ({ ...c, balance: r2(c.balance), banks: bankRows.filter((b) => b.company_id === c.id).length })) };
}

async function overview(db, date) {
  const from14 = addDays(date, -13);
  const [list, day, trendRows, failed, transfers, pending, special] = await Promise.all([
    users(db),
    totalsByType(db, date, date),
    db.prepare(`SELECT t.date, t.type, COALESCE(SUM(t.amount), 0) AS amount FROM ag_transactions t
      WHERE t.date >= ? AND t.date <= ? AND ${LIVE} AND t.type IN ('collection','deposit','expense') GROUP BY t.date, t.type`).all(from14, date),
    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM ag_failed_deposits WHERE status NOT IN ('refunded','rejected')").get(),
    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM ag_transfer_requests WHERE status = 'pending'").get(),
    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM ag_transactions WHERE approval_status = 'pending'").get(),
    db.prepare("SELECT account_id, balance FROM ag_balances WHERE account_id IN ('DEBTOR_SETTLEMENT','GENERAL_FUND','EXP_GENERAL')").all(),
  ]);
  const perAgent = await db.prepare(`SELECT t.agent_id, t.type, COUNT(*) AS n, COALESCE(SUM(t.amount), 0) AS amount FROM ag_transactions t
    WHERE t.date = ? AND ${LIVE} AND t.agent_id IS NOT NULL GROUP BY t.agent_id, t.type`).all(date);
  const act = {};
  for (const r of perAgent) { (act[r.agent_id] = act[r.agent_id] || {})[r.type] = { count: Number(r.n), amount: r2(r.amount) }; }
  const agents = list.filter((u) => u.role === 'agent');
  const days = [];
  for (let i = 0; i < 14; i++) days.push(addDays(from14, i));
  const series = { collection: days.map(() => 0), deposit: days.map(() => 0), expense: days.map(() => 0) };
  for (const r of trendRows) { const i = days.indexOf(r.date); if (i >= 0 && series[r.type]) series[r.type][i] = r2(r.amount); }
  const balances = Object.fromEntries(special.map((s) => [s.account_id, r2(s.balance)]));
  return {
    date, currency: CURRENCY, day,
    kpis: {
      agents_active: agents.filter((a) => a.is_active).length, agents_total: agents.length,
      cash_with_agents: r2(list.reduce((s, u) => s + (u.balance > 0 ? u.balance : 0), 0)),
      negative_agents: list.filter((u) => u.balance < 0).length,
      failed_open: { count: Number(failed.n), amount: r2(failed.amount) },
      transfers_pending: { count: Number(transfers.n), amount: r2(transfers.amount) },
      approvals_pending: { count: Number(pending.n), amount: r2(pending.amount) },
      unlinked: agents.filter((a) => !a.employee).length,
      debtor_settlement: balances.DEBTOR_SETTLEMENT ?? 0, general_fund: balances.GENERAL_FUND ?? 0, expenses_total: balances.EXP_GENERAL ?? 0,
    },
    trend: { days, series },
    users: list.map((u) => ({ ...u, today: act[u.id] || {} })),
  };
}

/** كشف حساب مستخدم (AGT_): رصيد افتتاحي قبل الفترة + الحركات بالرصيد الجاري */
async function statement(db, userId, from, to) {
  const acc = ACC.agent(userId);
  const [open, rows, names] = await Promise.all([
    db.prepare('SELECT COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0) AS b FROM ag_ledger WHERE account_id = ? AND date < ?').get(acc, from),
    db.prepare(`SELECT l.id, l.voucher_number, l.date, l.debit, l.credit, l.description, l.reference_id, l.created_at,
        t.type, t.time, t.customer_name, t.details, t.company_id, t.bank_account_id, t.from_agent_id, t.to_agent_id, t.is_reversed, t.reverses_id, t.expense_type
      FROM ag_ledger l LEFT JOIN ag_transactions t ON t.id = l.reference_id
      WHERE l.account_id = ? AND l.date >= ? AND l.date <= ? ORDER BY l.date, l.created_at, l.id LIMIT 5000`).all(acc, from, to),
    nameMaps(db),
  ]);
  let bal = r2(open.b), debit = 0, credit = 0;
  const items = rows.map((r) => {
    debit += Number(r.debit) || 0; credit += Number(r.credit) || 0;
    bal = r2(bal + (Number(r.debit) || 0) - (Number(r.credit) || 0));
    return { ...r, debit: r2(r.debit), credit: r2(r.credit), balance: bal, is_reversed: truthy(r.is_reversed), type_label: TYPE_LABEL[r.type] || r.type || 'قيد',
      company_name: names.companies[r.company_id] || null, bank_name: names.banks[r.bank_account_id] || null,
      counterparty: r.from_agent_id && r.from_agent_id !== userId ? names.users[r.from_agent_id] : r.to_agent_id && r.to_agent_id !== userId ? names.users[r.to_agent_id] : null };
  });
  return { account_id: acc, from, to, opening: r2(open.b), debit: r2(debit), credit: r2(credit), closing: bal, items, truncated: rows.length >= 5000 };
}

async function agentDetail(db, id, from, to) {
  const u = (await users(db)).find((x) => x.id === id);
  if (!u) return null;
  const [st, totals, failed, transfers] = await Promise.all([
    statement(db, id, from, to),
    totalsByType(db, from, to, id),
    db.prepare('SELECT * FROM ag_failed_deposits WHERE agent_id = ? ORDER BY date DESC, created_at DESC LIMIT 50').all(id),
    db.prepare('SELECT * FROM ag_transfer_requests WHERE from_user_id = ? OR to_user_id = ? ORDER BY created_at DESC LIMIT 50').all(id, id),
  ]);
  const names = await nameMaps(db);
  return {
    user: u, statement: st, totals,
    failed: failed.map((f) => ({ ...f, amount: r2(f.amount), status_label: FAILED_STATUS[f.status] || f.status, bank_name: names.banks[f.bank_account_id] || null })),
    transfers: transfers.map((t) => ({ ...t, amount: r2(t.amount), status_label: TRANSFER_STATUS[t.status] || t.status,
      direction: t.from_user_id === id ? 'out' : 'in', other_name: names.users[t.from_user_id === id ? t.to_user_id : t.from_user_id] || null })),
  };
}

async function debtors(db, q) {
  const args = []; let where = '';
  if (q) { where = 'WHERE LOWER(name) LIKE ? OR LOWER(COALESCE(region, \'\')) LIKE ? OR COALESCE(phone, \'\') LIKE ?'; const l = '%' + String(q).toLowerCase() + '%'; args.push(l, l, l); }
  const [rows, names, last] = await Promise.all([
    db.prepare(`SELECT * FROM ag_debtors ${where} ORDER BY debt_amount DESC, name`).all(...args),
    nameMaps(db),
    db.prepare(`SELECT t.customer_id, MAX(t.date) AS last_date, COUNT(*) AS n FROM ag_transactions t WHERE t.type = 'collection' AND t.customer_id IS NOT NULL AND ${LIVE} GROUP BY t.customer_id`).all(),
  ]);
  const lastMap = Object.fromEntries(last.map((r) => [r.customer_id, r]));
  const items = rows.map((d) => {
    let ids = [];
    try { ids = JSON.parse(d.assigned_agents || '[]'); } catch { ids = []; }
    if (!Array.isArray(ids)) ids = [];
    const l = lastMap[d.id];
    return { id: d.id, name: d.name, debt_amount: r2(d.debt_amount), region: d.region, phone: d.phone, whatsapp: d.whatsapp, updated_at: d.updated_at,
      agents: ids.map((x) => names.users[x]).filter(Boolean), last_collection: l ? l.last_date : null, collections: l ? Number(l.n) : 0 };
  });
  return { items, total_debt: r2(items.reduce((s, d) => s + (d.debt_amount > 0 ? d.debt_amount : 0), 0)), count: items.length, with_debt: items.filter((d) => d.debt_amount > 0).length };
}

async function issues(db) {
  const [failed, transfers, names] = await Promise.all([
    db.prepare('SELECT * FROM ag_failed_deposits ORDER BY date DESC, created_at DESC LIMIT 300').all(),
    db.prepare('SELECT * FROM ag_transfer_requests ORDER BY created_at DESC LIMIT 300').all(),
    nameMaps(db),
  ]);
  return {
    failed: failed.map((f) => ({ ...f, amount: r2(f.amount), refund_amount: f.refund_amount == null ? null : r2(f.refund_amount), status_label: FAILED_STATUS[f.status] || f.status,
      open: !['refunded', 'rejected'].includes(f.status), agent_name: names.users[f.agent_id] || null, bank_name: names.banks[f.bank_account_id] || null })),
    transfers: transfers.map((t) => ({ ...t, amount: r2(t.amount), status_label: TRANSFER_STATUS[t.status] || t.status,
      from_name: names.users[t.from_user_id] || null, to_name: names.users[t.to_user_id] || null })),
  };
}

// ───────── المرحلة الثانية: التنبيهات وتقرير الأداء ─────────
function alertSettings(g) {
  const n = (v, d) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? x : d; };
  return { cash_limit: n(g.agents_cash_limit, 50000), ceiling_pct: n(g.agents_ceiling_pct, 85), failed_days: n(g.agents_failed_days, 3), idle_alert: g.agents_idle_alert !== '0' };
}

/** تنبيهات اليوم المحسوبة من بيانات نظام المناديب وفق الحدود المحددة في الإعدادات */
async function alerts(db, date, cfg) {
  const [list, bk, failed, transfers, pending, active] = await Promise.all([
    users(db),
    banks(db, date),
    db.prepare("SELECT * FROM ag_failed_deposits WHERE status NOT IN ('refunded','rejected') AND date <= ? ORDER BY date").all(addDays(date, -cfg.failed_days)),
    db.prepare("SELECT * FROM ag_transfer_requests WHERE status = 'pending' ORDER BY created_at").all(),
    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM ag_transactions WHERE approval_status = 'pending'").get(),
    db.prepare('SELECT DISTINCT agent_id FROM ag_transactions WHERE date = ? AND agent_id IS NOT NULL').all(date),
  ]);
  const names = Object.fromEntries(list.map((u) => [u.id, u.display_name || u.username]));
  const out = [];
  const agents = list.filter((u) => u.role === 'agent');
  for (const a of agents) {
    if (a.balance > cfg.cash_limit && cfg.cash_limit > 0) {
      out.push({ kind: 'cash_limit', severity: a.balance >= cfg.cash_limit * 2 ? 'danger' : 'warning', agent_id: a.id,
        text: `${names[a.id]}: بعهدته ${r2(a.balance).toLocaleString('en-US')} ${CURRENCY} — تجاوز الحد (${cfg.cash_limit.toLocaleString('en-US')})`, amount: a.balance });
    }
    if (a.balance < 0) out.push({ kind: 'negative', severity: 'warning', agent_id: a.id, text: `${names[a.id]}: رصيد سالب (${r2(a.balance).toLocaleString('en-US')} ${CURRENCY}) — راجع كشف حسابه`, amount: a.balance });
  }
  for (const b of bk.banks) {
    if (b.pct != null && b.pct >= cfg.ceiling_pct) {
      out.push({ kind: 'ceiling', severity: b.pct >= 100 ? 'danger' : 'warning', bank_id: b.id,
        text: `${b.name}: استُهلك ${b.pct}٪ من السقف اليومي (المتبقي ${b.remaining.toLocaleString('en-US')} ${CURRENCY})`, amount: b.used });
    }
  }
  for (const f of failed) {
    const age = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(f.date + 'T00:00:00Z')) / 86400000);
    out.push({ kind: 'failed_old', severity: 'danger', agent_id: f.agent_id,
      text: `إيداع فاشل مفتوح منذ ${age} يوماً: ${r2(f.amount).toLocaleString('en-US')} ${CURRENCY}${names[f.agent_id] ? ' — ' + names[f.agent_id] : ''}`, amount: r2(f.amount) });
  }
  for (const t of transfers) {
    out.push({ kind: 'transfer_pending', severity: 'info', agent_id: t.from_user_id,
      text: `طلب تحويل معلّق: ${names[t.from_user_id] || '—'} ← ${names[t.to_user_id] || '—'} (${r2(t.amount).toLocaleString('en-US')} ${CURRENCY})`, amount: r2(t.amount) });
  }
  if (Number(pending.n)) out.push({ kind: 'approvals', severity: 'info', text: `${pending.n} عملية بانتظار الاعتماد بقيمة ${r2(pending.amount).toLocaleString('en-US')} ${CURRENCY}`, amount: r2(pending.amount) });
  if (cfg.idle_alert) {
    const act = new Set(active.map((r) => r.agent_id));
    const idle = agents.filter((a) => a.is_active && !act.has(a.id));
    if (idle.length) out.push({ kind: 'idle', severity: 'info', agent_ids: idle.map((a) => a.id), text: `بلا أي عملية في ${date}: ${idle.map((a) => names[a.id]).join('، ')}` });
  }
  const rank = { danger: 0, warning: 1, info: 2 };
  out.sort((x, y) => rank[x.severity] - rank[y.severity]);
  return { date, settings: cfg, items: out, counts: { danger: out.filter((a) => a.severity === 'danger').length, warning: out.filter((a) => a.severity === 'warning').length, info: out.filter((a) => a.severity === 'info').length } };
}

function daysBetween(from, to) { return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1; }

/** تقرير أداء المناديب لفترة، مع مقارنة التحصيل بالفترة السابقة المماثلة في الطول */
async function performance(db, from, to) {
  const len = daysBetween(from, to);
  const pTo = addDays(from, -1), pFrom = addDays(pTo, -(len - 1));
  const q = (a, b) => db.prepare(`SELECT t.agent_id, t.type, COUNT(*) AS n, COALESCE(SUM(t.amount), 0) AS amount, COUNT(DISTINCT t.date) AS days
    FROM ag_transactions t WHERE t.date >= ? AND t.date <= ? AND ${LIVE} AND t.agent_id IS NOT NULL GROUP BY t.agent_id, t.type`).all(a, b);
  const [list, cur, prev, daysRows, recv] = await Promise.all([
    users(db), q(from, to), q(pFrom, pTo),
    db.prepare(`SELECT t.agent_id, COUNT(DISTINCT t.date) AS days FROM ag_transactions t WHERE t.date >= ? AND t.date <= ? AND ${LIVE} AND t.agent_id IS NOT NULL GROUP BY t.agent_id`).all(from, to),
    // التسليم بين المناديب: المستلم to_agent_id
    db.prepare(`SELECT t.to_agent_id AS agent_id, COUNT(*) AS n, COALESCE(SUM(t.amount), 0) AS amount FROM ag_transactions t
      WHERE t.type = 'delivery' AND t.date >= ? AND t.date <= ? AND ${LIVE} AND t.to_agent_id IS NOT NULL GROUP BY t.to_agent_id`).all(from, to),
  ]);
  const map = (rows) => { const m = {}; for (const r of rows) (m[r.agent_id] = m[r.agent_id] || {})[r.type] = { count: Number(r.n), amount: r2(r.amount) }; return m; };
  const c = map(cur), p = map(prev);
  const dmap = Object.fromEntries(daysRows.map((r) => [r.agent_id, Number(r.days)]));
  const rmap = Object.fromEntries(recv.map((r) => [r.agent_id, { count: Number(r.n), amount: r2(r.amount) }]));
  const g = (m, id, t) => (m[id] && m[id][t]) || { count: 0, amount: 0 };
  const rows = list.filter((u) => u.role === 'agent').map((u) => {
    const col = g(c, u.id, 'collection'), dep = g(c, u.id, 'deposit'), wd = g(c, u.id, 'bank_withdrawal'), exp = g(c, u.id, 'expense'),
      dlv = g(c, u.id, 'delivery'), ext = g(c, u.id, 'external_handover'), pcol = g(p, u.id, 'collection');
    const days = dmap[u.id] || 0;
    return {
      id: u.id, name: u.display_name || u.username, is_active: u.is_active, employee: u.employee, balance: u.balance,
      collection: col, deposit: dep, bank_withdrawal: wd, expense: exp, delivery_out: dlv, delivery_in: rmap[u.id] || { count: 0, amount: 0 }, external_handover: ext,
      active_days: days, avg_daily_collection: days ? r2(col.amount / days) : 0,
      deposit_ratio: col.amount > 0 ? Math.round((dep.amount / col.amount) * 1000) / 10 : null,
      prev_collection: pcol.amount, collection_change: pcol.amount > 0 ? Math.round(((col.amount - pcol.amount) / pcol.amount) * 1000) / 10 : null,
    };
  }).sort((a, b) => b.collection.amount - a.collection.amount);
  const sum = (k) => r2(rows.reduce((s, r) => s + r[k].amount, 0));
  const totals = { collection: sum('collection'), deposit: sum('deposit'), expense: sum('expense'), bank_withdrawal: sum('bank_withdrawal'), prev_collection: r2(rows.reduce((s, r) => s + r.prev_collection, 0)) };
  totals.collection_change = totals.prev_collection > 0 ? Math.round(((totals.collection - totals.prev_collection) / totals.prev_collection) * 1000) / 10 : null;
  return { from, to, days: len, previous: { from: pFrom, to: pTo }, rows, totals, currency: CURRENCY };
}

/** حساب المندوب المربوط بموظف (لملف الموظف في الموارد البشرية) */
async function byEmployee(db, employeeId) {
  const l = await db.prepare('SELECT agent_id FROM agent_links WHERE employee_id = ?').get(employeeId);
  if (!l) return null;
  const u = (await users(db)).find((x) => x.id === l.agent_id);
  if (!u) return null;
  const to = today(), from = addDays(to, -29);
  const [totals, recent] = await Promise.all([
    totalsByType(db, from, to, u.id),
    db.prepare(`SELECT t.id, t.type, t.amount, t.date, t.time FROM ag_transactions t WHERE (t.agent_id = ? OR t.to_agent_id = ?) AND ${LIVE} ORDER BY t.date DESC, t.time DESC LIMIT 8`).all(u.id, u.id),
  ]);
  return { user: u, from, to, totals, recent: recent.map((t) => ({ ...t, amount: r2(t.amount), type_label: TYPE_LABEL[t.type] || t.type })), currency: CURRENCY };
}

// ───────── بيانات تجريبية (محلياً فقط — الإنتاج يقرأ من نظام المناديب الحقيقي) ─────────
async function seedDemo(db, { days = 45 } = {}) {
  if ((await db.prepare('SELECT COUNT(*) AS n FROM ag_users').get()).n > 0) return;
  let s = 20260611;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  let k = 0;
  const uid = (p) => `demo-${p}-${String(++k).padStart(5, '0')}`;
  const ins = (table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((c) => (typeof row[c] === 'boolean' ? (row[c] ? 'TRUE' : 'FALSE') : '?')).join(', ')})`)
    .run(...Object.values(row).filter((v) => typeof v !== 'boolean'));
  const end = today();
  const ts = (d, h = 9) => `${d}T${String(h).padStart(2, '0')}:${String(Math.floor(rand() * 60)).padStart(2, '0')}:00.000Z`;
  const people = [['admin', 'مدير نظام المناديب (تجريبي)', 'admin'], ['assist', 'مساعد إداري (تجريبي)', 'admin_assistant'],
    ['salem', 'سالم — مندوب تجريبي', 'agent'], ['fahd', 'فهد — مندوب تجريبي', 'agent'], ['nasser', 'ناصر — مندوب تجريبي', 'agent'],
    ['omar', 'عمر — مندوب تجريبي', 'agent'], ['yaser', 'ياسر — مندوب تجريبي', 'agent'], ['hadi', 'هادي — مندوب تجريبي (موقوف)', 'agent']];
  const U = [];
  for (const [username, name, role] of people) {
    const id = uid('a');
    U.push({ id, role });
    await ins('ag_users', { id, username, display_name: name, role, is_active: username !== 'hadi', last_login: ts(end, 8), account_number: String(5000 + U.length), created_at: ts(addDays(end, -days - 5)) });
  }
  const agents = U.filter((u) => u.role === 'agent').slice(0, 5);
  const C = [];
  for (const name of ['شركة التحويلات الأولى (تجريبي)', 'شركة الصرافة المتحدة (تجريبي)', 'شركة الخدمات المالية (تجريبي)']) {
    const id = uid('c'); C.push(id); await ins('ag_companies', { id, name, account_number: String(7000 + C.length) });
  }
  const B = [];
  const bankNames = ['بنك الراجحي', 'البنك الأهلي', 'بنك البلاد', 'بنك الإنماء', 'بنك الرياض', 'البنك العربي'];
  for (let i = 0; i < bankNames.length; i++) {
    const id = uid('b'); B.push({ id, company: C[i % C.length], ceiling: [50000, 80000, 100000, 60000, 40000, 120000][i] });
    await ins('ag_bank_accounts', { id, name: bankNames[i] + ' (تجريبي)', account_number: 'SA' + String(1000000 + i * 7919), internal_account_number: 'B-' + (i + 1), company_id: C[i % C.length],
      financial_ceiling: B[i].ceiling, reset_time: '00:00:00', card_holder: 'حامل بطاقة تجريبي', card_last4: String(1000 + i * 37).slice(-4) });
  }
  const D = [];
  const regions = ['الرياض', 'جدة', 'الدمام', 'مكة', 'المدينة'];
  for (let i = 0; i < 18; i++) {
    const id = uid('d'); const ag = [pick(agents).id];
    D.push({ id, name: `عميل مديون تجريبي ${i + 1}`, debt: Math.round(rand() * 15000) * (i % 6 === 0 ? 0 : 1), agents: ag });
  }
  const ledger = [];
  let v = 0;
  async function tx(row, entries) {
    const id = uid('t');
    await ins('ag_transactions', { id, approval_status: 'approved', is_reversed: false, created_at: ts(row.date, 8 + Math.floor(rand() * 10)), ...row });
    const voucher = 'V' + String(++v).padStart(6, '0');
    for (const [acc, dr, cr] of entries) ledger.push({ id: uid('l'), voucher_number: voucher, date: row.date, account_id: acc, debit: dr, credit: cr, description: TYPE_LABEL[row.type], reference_id: id, created_at: ts(row.date, 18) });
    return id;
  }
  for (const a of agents) await tx({ type: 'journal_entry', amount: 5000, date: addDays(end, -days), agent_id: a.id, details: 'رصيد افتتاحي (عهدة مبدئية)' }, [['AGT_' + a.id, 5000, 0], ['GENERAL_FUND', 0, 5000]]);
  for (let d = days - 1; d >= 0; d--) {
    const date = addDays(end, -d);
    for (const a of agents) {
      if (rand() < 0.12) continue; // يوم إجازة
      const n = 1 + Math.floor(rand() * 4);
      let cash = 0;
      for (let i = 0; i < n; i++) {
        const amt = Math.round(500 + rand() * 6000);
        if (rand() < 0.7) {
          const deb = pick(D);
          await tx({ type: 'collection', amount: amt, date, time: '10:00:00', agent_id: a.id, customer_id: deb.id, customer_name: deb.name, details: 'تحصيل نقدي' }, [['AGT_' + a.id, amt, 0], ['DEBTOR_SETTLEMENT', 0, amt]]);
        } else {
          const c = pick(C);
          await tx({ type: 'collection', amount: amt, date, time: '11:00:00', agent_id: a.id, company_id: c, details: 'تحصيل لصالح شركة' }, [['AGT_' + a.id, amt, 0], ['COMP_' + c, 0, amt]]);
        }
        cash += amt;
      }
      const dep = Math.round(cash * (0.6 + rand() * 0.35));
      if (dep > 0) {
        const b = pick(B);
        await tx({ type: 'deposit', amount: dep, date, time: '15:00:00', agent_id: a.id, company_id: b.company, bank_account_id: b.id, details: 'إيداع بنكي' }, [['COMP_' + b.company, dep, 0], ['AGT_' + a.id, 0, dep]]);
      }
      if (rand() < 0.25) {
        const e = Math.round(30 + rand() * 250);
        await tx({ type: 'expense', amount: e, date, time: '13:00:00', agent_id: a.id, expense_type: pick(['وقود', 'اتصالات', 'صيانة']), details: 'مصروف' }, [['EXP_GENERAL', e, 0], ['AGT_' + a.id, 0, e]]);
      }
      if (rand() < 0.05) {
        const to = pick(agents.filter((x) => x.id !== a.id)); const amt = Math.round(500 + rand() * 2000);
        await tx({ type: 'delivery', amount: amt, date, time: '17:00:00', agent_id: to.id, from_agent_id: a.id, to_agent_id: to.id, details: 'تسليم عهدة' }, [['AGT_' + to.id, amt, 0], ['AGT_' + a.id, 0, amt]]);
      }
    }
  }
  // عملية معكوسة وعملية بانتظار الاعتماد (للعرض)
  await db.prepare("UPDATE ag_transactions SET is_reversed = TRUE WHERE id = (SELECT id FROM ag_transactions WHERE type = 'deposit' ORDER BY date DESC LIMIT 1 OFFSET 3)").run();
  await tx({ type: 'expense', amount: 420, date: end, time: '12:00:00', agent_id: agents[1].id, expense_type: 'صيانة', details: 'إصلاح الدراجة', approval_status: 'pending' }, []);
  for (const l of ledger) await ins('ag_ledger', l);
  // الأرصدة كما يحفظها النظام: مدين − دائن (بعد عكس العملية المعكوسة يدوياً هنا للتبسيط)
  const rev = await db.prepare("SELECT id, amount, agent_id, company_id FROM ag_transactions WHERE is_reversed = TRUE").get();
  if (rev) {
    const vv = 'V' + String(++v).padStart(6, '0');
    for (const [acc, dr, cr] of [['AGT_' + rev.agent_id, rev.amount, 0], ['COMP_' + rev.company_id, 0, rev.amount]]) {
      await ins('ag_ledger', { id: uid('l'), voucher_number: vv, date: end, account_id: acc, debit: dr, credit: cr, description: 'عكس عملية', reference_id: rev.id, created_at: ts(end, 19) });
    }
  }
  await db.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) SELECT account_id, SUM(debit) - SUM(credit), ? FROM ag_ledger GROUP BY account_id').run(ts(end, 20));
  // المديونون
  for (const d of D) await ins('ag_debtors', { id: d.id, name: d.name, debt_amount: d.debt, region: pick(regions), phone: '05' + String(10000000 + Math.floor(rand() * 89999999)), whatsapp: null, assigned_agents: JSON.stringify(d.agents), updated_at: ts(end) });
  // إيداعات فاشلة وطلبات تحويل
  const fstat = ['pending', 'claimed', 'bank_processing', 'refunded', 'rejected'];
  for (let i = 0; i < 5; i++) {
    const b = B[i]; const a = agents[i];
    await ins('ag_failed_deposits', { id: uid('f'), date: addDays(end, -i * 4), time: '14:20:00', bank_account_id: b.id, account_number: 'SA' + String(1000000 + i * 7919), amount: 1500 + i * 700, agent_id: a.id,
      status: fstat[i], refund_amount: fstat[i] === 'refunded' ? 1500 + i * 700 : null, rejection_reason: fstat[i] === 'rejected' ? 'لم يثبت الإيداع لدى البنك' : null, branch_name: 'فرع تجريبي', region: pick(regions), created_at: ts(addDays(end, -i * 4)) });
  }
  for (let i = 0; i < 4; i++) {
    await ins('ag_transfer_requests', { id: uid('r'), from_user_id: agents[i].id, to_user_id: agents[(i + 1) % agents.length].id, amount: 800 + i * 450, reason: 'طلب عهدة لتغطية تحصيل', status: ['pending', 'pending', 'approved', 'rejected'][i],
      rejection_reason: i === 3 ? 'الرصيد غير كافٍ' : null, created_at: ts(addDays(end, -i)) });
  }
}

module.exports = {
  TYPE_LABEL, TYPE_DIRECTION, ROLE_LABEL, APPROVAL_LABEL, FAILED_STATUS, TRANSFER_STATUS, CURRENCY,
  today, addDays, isDate, r2, truthy, users, nameMaps, transactions, txFilter, decorate, totalsByType, banks, overview, statement, agentDetail, debtors, issues, seedDemo, alertSettings, alerts, performance, byEmployee, daysBetween,
};
