'use strict';
/* إدارة المناديب — المرحلة الرابعة: بوابة المندوب داخل بوابة الموظف.
   المندوب يدخل بحساب الموظف المربوط بحسابه في نظام المناديب (agent_links) ويسجّل عملياته بنفسه.
   ثلاثة أوضاع (كما في agent-ops):
   • live  — الإنتاج: دوال hudhaifa_hr.ag_ag_* تنفّذ بهوية المندوب نفسه في النظام القديم، بنفس القيود ونصوص
             القيود والإشعارات حرفياً، وبقيود المندوب (الشركات/البنوك/المستخدمون المسموحون، والمدينون المسندون إليه).
   • demo  — محلياً وفي الاختبارات: نفس القواعد على الجداول التجريبية ag_*.
   • off   — الإنتاج قبل تطبيق ترحيل المرحلة الرابعة: البوابة تعرض البيانات فقط. */
const crypto = require('crypto');
const { tx } = require('../db');
const AG = require('./agents');
const { OpError } = require('./agent-ops');

const TYPES = ['collection', 'deposit', 'bank_withdrawal', 'expense', 'delivery', 'external_handover'];
const EXPENSE_TYPES = { GENERAL: 'عام', TRANSPORT: 'مواصلات', MAINTENANCE: 'صيانة', SUPPLIES: 'قرطاسية' };
const DESTINATIONS = { debtor_settlement: { account: 'DEBTOR_SETTLEMENT', label: 'حساب تسوية العملاء' }, general_fund: { account: 'GENERAL_FUND', label: 'الصندوق الرئيسي' } };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cached = null; let cachedAt = 0;
async function mode(db) {
  if (cached && (cached !== 'off' || Date.now() - cachedAt < 60000)) return cached;
  let m = 'demo';
  if (db.dialect === 'pg') {
    const f = await db.prepare("SELECT to_regprocedure('ag_ag_tx(integer,text,numeric,jsonb)') IS NOT NULL AS ok").get();
    if (f && (f.ok === true || f.ok === 't')) m = 'live';
    else {
      const t = await db.prepare("SELECT table_type FROM information_schema.tables WHERE table_name = 'ag_transactions' AND table_schema = current_schema()").get();
      m = t && t.table_type === 'BASE TABLE' ? 'demo' : 'off';
    }
  }
  cached = m; cachedAt = Date.now();
  return m;
}
function resetMode() { cached = null; }

const list = (s) => { const a = String(s || '').split(',').map((x) => x.trim()).filter(Boolean); return a.length ? a : null; };
const allowed = (lst, id) => !lst || lst.includes(String(id));
const fmt = (n) => { const v = Math.round(Number(n) || 0); return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US') + ' ر.س'; };

/** حساب المندوب المربوط بالموظف: null = غير مربوط؛ active=false = الحساب موقوف أو ليس مندوباً */
async function linkOf(db, empId) {
  const r = await db.prepare(`SELECT l.agent_id, u.display_name, u.username, u.role, u.is_active, u.account_number
    FROM agent_links l LEFT JOIN ag_users u ON u.id = l.agent_id WHERE l.employee_id = ?`).get(empId);
  if (!r) return null;
  return { agent_id: r.agent_id, name: r.display_name || r.username || 'مندوب', account_number: r.account_number || null,
    active: r.role === 'agent' && AG.truthy(r.is_active) };
}

async function limitsOf(db, agentId) {
  let r = null;
  try { r = await db.prepare('SELECT allowed_companies, allowed_banks, allowed_users FROM ag_user_limits WHERE id = ?').get(agentId); } catch { r = null; }
  return { companies: list(r && r.allowed_companies), banks: list(r && r.allowed_banks), users: list(r && r.allowed_users) };
}

const LIVE_TX = "(t.approval_status IS NULL OR t.approval_status = 'approved') AND (t.is_reversed IS NULL OR NOT t.is_reversed)";

/** كل ما تحتاجه شاشة المندوب في طلب واحد */
async function snapshot(db, link) {
  const me = link.agent_id; const acc = 'AGT_' + me; const d = AG.today();
  const lim = await limitsOf(db, me);
  const since = AG.addDays(d, -59);
  const [bal, ledger, banks, used, companies, debtors, users, transfers, failed, todays, ops, usage, closed] = await Promise.all([
    db.prepare('SELECT balance FROM ag_balances WHERE account_id = ?').get(acc),
    db.prepare(`SELECT l.id, l.voucher_number, l.date, l.debit, l.credit, l.description, l.created_at, t.type
      FROM ag_ledger l LEFT JOIN ag_transactions t ON t.id = l.reference_id WHERE l.account_id = ? ORDER BY l.date DESC, l.created_at DESC LIMIT 40`).all(acc),
    db.prepare('SELECT id, name, account_number, company_id, financial_ceiling FROM ag_bank_accounts ORDER BY name').all(),
    db.prepare(`SELECT t.bank_account_id AS id, COALESCE(SUM(t.amount), 0) AS used FROM ag_transactions t
      WHERE t.type = 'deposit' AND t.date = ? AND (t.is_reversed IS NULL OR NOT t.is_reversed) GROUP BY t.bank_account_id`).all(d),
    db.prepare('SELECT id, name FROM ag_companies ORDER BY name').all(),
    db.prepare("SELECT id, name, debt_amount, region FROM ag_debtors WHERE assigned_agents LIKE ? ORDER BY name").all('%"' + me + '"%'),
    db.prepare('SELECT id, display_name, username, role, is_active FROM ag_users WHERE id <> ? ORDER BY display_name').all(me),
    db.prepare(`SELECT id, from_user_id, to_user_id, amount, reason, status, rejection_reason, created_at FROM ag_transfer_requests
      WHERE from_user_id = ? OR to_user_id = ? ORDER BY created_at DESC LIMIT 30`).all(me, me),
    db.prepare(`SELECT id, date, time, bank_account_id, amount, status, refund_amount, rejection_reason, branch_name, created_at FROM ag_failed_deposits
      WHERE agent_id = ? ORDER BY created_at DESC LIMIT 30`).all(me),
    db.prepare(`SELECT t.type, COUNT(*) AS n, COALESCE(SUM(t.amount), 0) AS total FROM ag_transactions t
      WHERE t.agent_id = ? AND t.date = ? AND ${LIVE_TX} GROUP BY t.type`).all(me, d),
    // عمليات اليوم التي سجّلها المندوب بنفسه (لأزرار التعديل والإلغاء)
    db.prepare(`SELECT t.id, t.type, t.amount, t.time, t.company_id, t.bank_account_id, t.customer_id, t.customer_name, t.to_agent_id, t.expense_type, t.details,
        t.is_reversed, t.approval_status, t.executed_by, t.created_at,
        CASE WHEN t.type = 'delivery' AND EXISTS (SELECT 1 FROM ag_transfer_requests r WHERE r.id = t.id
          OR (r.status = 'approved' AND r.amount = t.amount AND ((r.from_user_id = t.agent_id AND r.to_user_id = t.to_agent_id) OR (r.to_user_id = t.agent_id AND r.from_user_id = t.to_agent_id)))) THEN 1 ELSE 0 END AS from_request
      FROM ag_transactions t WHERE t.agent_id = ? AND t.date = ? AND t.reverses_id IS NULL ORDER BY t.created_at DESC LIMIT 60`).all(me, d),
    // الأكثر استخداماً خلال 60 يوماً (لترتيب القوائم)
    db.prepare(`SELECT COALESCE(t.bank_account_id, '') AS b, COALESCE(t.company_id, '') AS c, COALESCE(t.to_agent_id, '') AS u, COUNT(*) AS n FROM ag_transactions t
      WHERE t.agent_id = ? AND t.date >= ? AND ${LIVE_TX} GROUP BY t.bank_account_id, t.company_id, t.to_agent_id`).all(me, since),
    db.prepare('SELECT MAX(date) AS d FROM ag_daily_closings').get(),
  ]);
  const lastClosed = closed && closed.d ? String(closed.d).slice(0, 10) : null;
  const dayOpen = !lastClosed || d > lastClosed;
  const freq = { b: {}, c: {}, u: {} };
  for (const r of usage) for (const k of ['b', 'c', 'u']) if (r[k]) freq[k][r[k]] = (freq[k][r[k]] || 0) + Number(r.n);
  const byUse = (k) => (a, b) => (freq[k][b.id] || 0) - (freq[k][a.id] || 0);
  const usedBy = Object.fromEntries(used.map((u) => [u.id, AG.r2(u.used)]));
  const names = Object.fromEntries(users.map((u) => [u.id, u.display_name || u.username]));
  names[me] = link.name;
  const bankName = Object.fromEntries(banks.map((b) => [b.id, b.name]));
  const cmpName = Object.fromEntries(companies.map((c) => [c.id, c.name]));
  return {
    agent: { id: me, name: link.name, account_number: link.account_number },
    date: d, balance: AG.r2(bal && bal.balance), currency: 'ر.س',
    today: todays.map((t) => ({ type: t.type, label: TYPE_LABEL(t.type), count: Number(t.n), total: AG.r2(t.total) })),
    statement: ledger.map((l) => ({ id: l.id, voucher: l.voucher_number, date: l.date, debit: AG.r2(l.debit), credit: AG.r2(l.credit), description: l.description, type: l.type || null })),
    banks: banks.filter((b) => allowed(lim.banks, b.id)).map((b) => ({ id: b.id, name: b.name, account_number: b.account_number || null, has_company: !!b.company_id,
      ceiling: AG.r2(b.financial_ceiling), used_today: usedBy[b.id] || 0, uses: freq.b[b.id] || 0 })).sort(byUse('b')),
    companies: companies.filter((c) => allowed(lim.companies, c.id)).map((c) => ({ ...c, uses: freq.c[c.id] || 0 })).sort(byUse('c')),
    debtors: debtors.map((x) => ({ id: x.id, name: x.name, debt: AG.r2(x.debt_amount), region: x.region || null })),
    users: users.filter((u) => AG.truthy(u.is_active) && allowed(lim.users, u.id)).map((u) => ({ id: u.id, name: u.display_name || u.username, role: u.role, uses: freq.u[u.id] || 0 })).sort(byUse('u')),
    last_closed: lastClosed,
    ops: ops.map((t) => {
      const reversed = AG.truthy(t.is_reversed);
      const status = reversed ? 'cancelled' : t.approval_status && t.approval_status !== 'approved' ? t.approval_status : 'ok';
      const target = t.type === 'deposit' || t.type === 'bank_withdrawal' ? bankName[t.bank_account_id] : t.type === 'delivery' ? names[t.to_agent_id]
        : t.type === 'collection' ? t.customer_name || cmpName[t.company_id] : t.type === 'expense' ? t.expense_type : t.details;
      return { id: t.id, type: t.type, label: TYPE_LABEL(t.type), amount: AG.r2(t.amount), time: t.time ? String(t.time).slice(0, 5) : '', target: target || null,
        details: t.details || null, status, from_request: !!Number(t.from_request),
        can_change: status === 'ok' && dayOpen && t.executed_by === me && TYPES.includes(t.type) && !(t.type === 'delivery' && Number(t.from_request)) };
    }),
    transfers: transfers.map((t) => ({ id: t.id, direction: t.to_user_id === me ? 'in' : 'out', other: names[t.to_user_id === me ? t.from_user_id : t.to_user_id] || '—',
      amount: AG.r2(t.amount), reason: t.reason || null, status: t.status, rejection_reason: t.rejection_reason || null, created_at: t.created_at })),
    failed: failed.map((f) => ({ ...f, amount: AG.r2(f.amount), refund_amount: f.refund_amount == null ? null : AG.r2(f.refund_amount), bank_name: bankName[f.bank_account_id] || '—' })),
    expense_types: EXPENSE_TYPES,
    restricted: { companies: !!lim.companies, banks: !!lim.banks, users: !!lim.users },
  };
}
const TYPE_LABEL = (t) => ({ collection: 'تحصيل', deposit: 'إيداع بنكي', bank_withdrawal: 'سحب بنكي', expense: 'مصروفات', delivery: 'تسليم عهدة',
  external_handover: 'تسليم عهدة خارجي', failed_deposit_refund: 'استرداد إيداع فاشل', journal_entry: 'قيد محاسبي' }[t] || t);

// ───────── التحقق المشترك من المدخلات (قبل أي وضع) ─────────
function amountOf(v) {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n <= 0) throw new OpError('المبلغ يجب أن يكون رقماً موجباً');
  if (n > 100000000) throw new OpError('المبلغ كبير بشكل غير منطقي');
  return n;
}
const txt = (v, max = 300) => { const s = String(v == null ? '' : v).trim(); return s ? s.slice(0, max) : null; };

function cleanTx(body) {
  const type = String(body.type || '');
  if (!TYPES.includes(type)) throw new OpError('نوع العملية غير مدعوم');
  const key = String(body.key || '');
  if (!UUID_RE.test(key)) throw new OpError('مفتاح العملية غير صالح');
  const data = { key, details: txt(body.details) };
  for (const f of ['company_id', 'debtor_id', 'bank_account_id', 'to_user_id']) data[f] = txt(body[f], 64);
  data.customer_name = txt(body.customer_name, 120);
  data.expense_type = txt(body.expense_type, 60);
  data.destination = txt(body.destination, 30);
  data.party = txt(body.party, 120);
  return { type, amount: amountOf(body.amount), data };
}

// ───────── محرك الوضع التجريبي ─────────
const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const timeNow = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(11, 19);
let vseq = 0;
const voucher = () => 'V' + AG.today().replace(/-/g, '') + String(80000 + (++vseq % 10000)).padStart(5, '0');

async function post(t, entries, refId) {
  for (const e of entries) {
    await t.prepare('INSERT INTO ag_ledger (id, voucher_number, date, account_id, debit, credit, description, reference_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uid(), e.voucher, e.date, e.account, e.debit || 0, e.credit || 0, e.description, refId, nowIso());
    await t.prepare(`INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET balance = ag_balances.balance + excluded.balance, last_updated = excluded.last_updated`)
      .run(e.account, (e.debit || 0) - (e.credit || 0), nowIso());
  }
}
async function notify(t, target, title, body, type, metadata) {
  await t.prepare('INSERT INTO ag_demo_notifications (id, title, body, type, target, read_by, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uid(), title, body, type, JSON.stringify([String(target)]), '[]', metadata ? JSON.stringify(metadata) : null, nowIso());
}
async function userRow(t, id) { return id ? t.prepare('SELECT id, display_name, username, role, is_active FROM ag_users WHERE id = ?').get(id) : null; }
const nm = (u, def) => (u && (u.display_name || u.username)) || def;

const NO_LIMITS = { companies: null, banks: null, users: null };
/** بناء العملية وقيودها (نفس ag_tx_build): exec = المنفّذ، me = المندوب، date = تاريخ العملية، enforce = تطبيق قيود المندوب */
async function build(t, { exec, me, name, date, enforce }, { type, amount, data }) {
      const lim = enforce ? await limitsOf(t, me) : NO_LIMITS;
      if (await t.prepare('SELECT id FROM ag_transactions WHERE id = ?').get(data.key)) return { success: true, duplicate: true, transaction_id: data.key };
      const d = date; const v = voucher(); const E = (account, debit, credit, description) => ({ voucher: v, date: d, account, debit, credit, description });
      const row = { type, amount, agent_id: me, details: data.details };
      let entries; let warn = null; let debtor = null; let to = null;
      if (type === 'deposit' || type === 'bank_withdrawal') {
        if (!data.bank_account_id) throw new OpError(type === 'deposit' ? 'الحساب البنكي مطلوب للإيداع' : 'الحساب البنكي مطلوب للسحب البنكي');
        const b = await t.prepare('SELECT * FROM ag_bank_accounts WHERE id = ?').get(data.bank_account_id);
        if (!b) throw new OpError('الحساب البنكي غير موجود');
        if (!allowed(lim.banks, b.id)) throw new OpError('هذا الحساب البنكي غير مسموح لك', 403);
        if (!b.company_id) throw new OpError(type === 'deposit' ? 'الحساب البنكي غير مرتبط بشركة — لا يمكن ترحيل الإيداع' : 'الحساب البنكي غير مرتبط بشركة — لا يمكن ترحيل السحب');
        Object.assign(row, { bank_account_id: b.id, company_id: b.company_id });
        if (type === 'deposit') {
          const u = await t.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ag_transactions WHERE type = 'deposit' AND bank_account_id = ? AND date = ? AND (is_reversed IS NULL OR NOT is_reversed)`).get(b.id, d);
          const used = Number(u.s) || 0; const ceil = Number(b.financial_ceiling) || 0;
          if (ceil > 0 && used + amount > ceil) warn = { ceiling: ceil, used_before: used, over_by: AG.r2(used + amount - ceil) };
          entries = [E('COMP_' + b.company_id, amount, 0, 'إيداع بنكي — خروج المال من عهدة الشركة إلى البنك'), E('AGT_' + me, 0, amount, 'إيداع بنكي — إخلاء عهدة المندوب')];
        } else {
          entries = [E('AGT_' + me, amount, 0, 'سحب بنكي — زيادة عهدة المندوب (استلم نقداً من البنك)'), E('COMP_' + b.company_id, 0, amount, 'سحب بنكي — الشركة استلمت من البنك عبر المندوب')];
        }
      } else if (type === 'collection') {
        if (!data.company_id && !data.debtor_id) throw new OpError('التحصيل يتطلب تحديد شركة أو عميل مديون');
        if (data.company_id && data.debtor_id) throw new OpError('اختر شركة أو عميلاً مديناً، لا كليهما');
        if (data.company_id) {
          if (!(await t.prepare('SELECT id FROM ag_companies WHERE id = ?').get(data.company_id))) throw new OpError('الشركة غير موجودة');
          if (!allowed(lim.companies, data.company_id)) throw new OpError('هذه الشركة غير مسموحة لك', 403);
          Object.assign(row, { company_id: data.company_id, customer_name: data.customer_name });
          entries = [E('AGT_' + me, amount, 0, `تحصيل من عميل${data.customer_name ? ': ' + data.customer_name : ''} — لصالح الشركة`), E('COMP_' + data.company_id, 0, amount, 'تحصيل من عميل لصالح الشركة')];
        } else {
          debtor = await t.prepare('SELECT * FROM ag_debtors WHERE id = ?').get(data.debtor_id);
          if (!debtor) throw new OpError('العميل المدين غير موجود');
          let ags = []; try { ags = JSON.parse(debtor.assigned_agents || '[]'); } catch { ags = []; }
          if (enforce && (!Array.isArray(ags) || !ags.map(String).includes(String(me)))) throw new OpError('هذا العميل غير مسند إليك', 403);
          const cn = debtor.name || debtor.id;
          Object.assign(row, { customer_id: debtor.id, customer_name: cn });
          entries = [E('AGT_' + me, amount, 0, 'تحصيل من مدين: ' + cn), E('DEBTOR_SETTLEMENT', 0, amount, 'تسوية دين العميل: ' + cn)];
        }
      } else if (type === 'expense') {
        if (!data.expense_type) throw new OpError('اختر نوع المصروف');
        const et = data.expense_type.replace(/\s+/g, '_').slice(0, 60);
        Object.assign(row, { expense_type: et, details: data.details || '' });
        const desc = `عليكم مصروفات نوع ${et} بواسطة ${name}`;
        entries = [E('EXP_GENERAL', amount, 0, desc), E('AGT_' + me, 0, amount, desc)];
      } else if (type === 'delivery') {
        if (!data.to_user_id) throw new OpError('التسليم يتطلب تحديد المندوب المستلم');
        if (data.to_user_id === me) throw new OpError('لا يمكن التسليم لنفسك');
        to = await userRow(t, data.to_user_id);
        if (!to || !AG.truthy(to.is_active)) throw new OpError('المستلم غير موجود أو غير نشط');
        if (!allowed(lim.users, to.id)) throw new OpError('هذا المستلم غير مسموح لك', 403);
        const notes = data.details ? ` (${data.details})` : '';
        Object.assign(row, { from_agent_id: me, to_agent_id: to.id });
        entries = [E('AGT_' + to.id, amount, 0, `عليكم تسليم عهدة من حساب ${name}${notes}`), E('AGT_' + me, 0, amount, `لكم تسليم عهدة من حسابكم إلى حساب ${nm(to, 'المستلم')}${notes}`)];
      } else {
        const dest = data.destination || 'debtor_settlement';
        if (!DESTINATIONS[dest]) throw new OpError('جهة التسليم غير صالحة');
        if (!data.party) throw new OpError('اسم الجهة/الشخص المستلم مطلوب');
        const D = DESTINATIONS[dest];
        Object.assign(row, { expense_type: dest, details: data.party });
        entries = [E(D.account, amount, 0, `تسليم عهدة إلى ${D.label} — ${data.party}`), E('AGT_' + me, 0, amount, `إخلاء عهدة ${name} — تسليم إلى ${D.label}`)];
      }
      await t.prepare(`INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, company_id, bank_account_id, customer_id, customer_name, from_agent_id, to_agent_id, expense_type, details, is_reversed, approval_status, executed_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`)
        .run(data.key, type, amount, d, timeNow(), me, row.company_id || null, row.bank_account_id || null, row.customer_id || null, row.customer_name || null,
          row.from_agent_id || null, row.to_agent_id || null, row.expense_type || null, row.details == null ? null : row.details, false, exec, nowIso());
      await post(t, entries, data.key);
      if (debtor) await t.prepare('UPDATE ag_debtors SET debt_amount = ? WHERE id = ?').run(Math.max(0, (Number(debtor.debt_amount) || 0) - amount), debtor.id);
      if (to) await notify(t, to.id, '💰 تسليم عهدة وارد', `قام ${name} بتسليم عهدة بمبلغ ${fmt(amount)} إلى حسابك. العملية مكتملة.`, 'success', { transaction_id: data.key, type: 'direct_transfer', amount });
      return { success: true, transaction_id: data.key, voucher: v, ceiling_warning: warn };
}

const demo = {
  async tx(db, link, c) {
    return tx(db, (t) => build(t, { exec: link.agent_id, me: link.agent_id, name: link.name, date: AG.today(), enforce: true }, c));
  },
  async request(db, link, to, amount, reason) {
    return tx(db, async (t) => {
      const me = link.agent_id; const lim = await limitsOf(t, me);
      if (!to || to === me) throw new OpError('اختر المستخدم المطلوب منه');
      const u = await userRow(t, to);
      if (!u || !AG.truthy(u.is_active)) throw new OpError('المستخدم غير موجود أو غير نشط');
      if (!allowed(lim.users, to)) throw new OpError('هذا المستخدم غير مسموح لك', 403);
      const id = uid();
      await t.prepare("INSERT INTO ag_transfer_requests (id, from_user_id, to_user_id, amount, reason, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)").run(id, me, to, amount, reason, nowIso());
      await notify(t, to, '📨 طلب عهدة', `${link.name} يطلب عهدة منك بمبلغ ${fmt(amount)}. السبب: ${reason || 'غير محدد'}`, 'info', { request_id: id, type: 'transfer_request', amount });
      return { success: true, request_id: id };
    });
  },
  async respond(db, link, reqId, accept, reason) {
    return tx(db, async (t) => {
      const me = link.agent_id;
      const q = await t.prepare('SELECT * FROM ag_transfer_requests WHERE id = ?').get(reqId);
      if (!q) throw new OpError('طلب العهدة غير موجود', 404);
      if (q.to_user_id !== me) throw new OpError('ليس لديك صلاحية للرد على هذا الطلب', 403);
      if (q.status !== 'pending') throw new OpError(`لا يمكن ${accept ? 'قبول' : 'رفض'} طلب بحالة ${q.status}`);
      if (!accept) {
        await t.prepare("UPDATE ag_transfer_requests SET status = 'rejected', rejection_reason = COALESCE(?, rejection_reason) WHERE id = ?").run(reason, q.id);
        if (q.from_user_id !== me) await notify(t, q.from_user_id, '❌ رُفض طلب العهدة', `${link.name} رفض طلب عهدة بمبلغ ${fmt(q.amount)}.` + (reason ? '\nالسبب: ' + reason : ''), 'warning');
        return { success: true };
      }
      const recv = nm(await userRow(t, q.from_user_id), 'الطالب');
      const details = q.reason || 'قبول طلب عهدة'; const notes = ` (${details})`; const v = voucher(); const d = AG.today(); const id = q.id; // كالإنتاج: مفتاح العملية = معرّف الطلب
      await t.prepare(`INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, from_agent_id, to_agent_id, details, is_reversed, approval_status, executed_by, created_at)
        VALUES (?, 'delivery', ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`).run(id, q.amount, d, timeNow(), me, me, q.from_user_id, details, false, me, nowIso());
      await post(t, [
        { voucher: v, date: d, account: 'AGT_' + q.from_user_id, debit: q.amount, description: `عليكم تسليم عهدة من حساب ${link.name}${notes}` },
        { voucher: v, date: d, account: 'AGT_' + me, credit: q.amount, description: `لكم تسليم عهدة من حسابكم إلى حساب ${recv}${notes}` },
      ], id);
      await t.prepare("UPDATE ag_transfer_requests SET status = 'approved' WHERE id = ?").run(q.id);
      if (q.from_user_id !== me) await notify(t, q.from_user_id, '✅ تم قبول طلب العهدة', `${link.name} قبل طلب عهدة بمبلغ ${fmt(q.amount)} إليك.`, 'success');
      return { success: true, transaction_id: id, voucher: v };
    });
  },
  async failed(db, link, f) {
    return tx(db, async (t) => {
      const lim = await limitsOf(t, link.agent_id);
      const b = await t.prepare('SELECT id, account_number FROM ag_bank_accounts WHERE id = ?').get(f.bank_account_id);
      if (!b) throw new OpError('الحساب البنكي غير موجود');
      if (!allowed(lim.banks, b.id)) throw new OpError('هذا الحساب البنكي غير مسموح لك', 403);
      const id = uid();
      await t.prepare(`INSERT INTO ag_failed_deposits (id, date, time, bank_account_id, account_number, amount, agent_id, status, branch_name, region, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`).run(id, f.date, f.time, b.id, f.account_number || b.account_number || null, f.amount, link.agent_id, f.branch_name, f.region, nowIso());
      return { success: true, id };
    });
  },
  async notifications(db, link) {
    const rows = await db.prepare('SELECT id, title, body, type, target, read_by, metadata, created_at FROM ag_demo_notifications ORDER BY created_at DESC LIMIT 100').all();
    const me = String(link.agent_id); const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
    return rows.filter((n) => { const tg = parse(n.target, []); return tg === 'all' || (Array.isArray(tg) && tg.map(String).includes(me)); }).slice(0, 30)
      .map((n) => ({ id: n.id, title: n.title, body: n.body, type: n.type, metadata: parse(n.metadata, null), created_at: n.created_at, read: parse(n.read_by, []).map(String).includes(me) }));
  },
  async readAll(db, link) {
    const all = await demo.notifications(db, link); const me = String(link.agent_id); let n = 0;
    for (const x of all.filter((y) => !y.read)) {
      const r = await db.prepare('SELECT read_by FROM ag_demo_notifications WHERE id = ?').get(x.id);
      let rb = []; try { rb = JSON.parse(r.read_by || '[]'); } catch { rb = []; }
      rb.push(me); await db.prepare('UPDATE ag_demo_notifications SET read_by = ? WHERE id = ?').run(JSON.stringify(rb), x.id); n++;
    }
    return n;
  },
};

// ───────── الوضع الحي ─────────
async function live(db, sql, params) {
  try {
    const row = await db.prepare(sql).get(...params);
    const r = row ? row.r : null;
    return typeof r === 'string' ? JSON.parse(r) : r;
  } catch (e) {
    if (e && (e.code === 'P0001' || e.code === '42501')) throw new OpError(String(e.message), e.code === '42501' ? 403 : 400);
    if (e && e.code === '22P02') throw new OpError('بيانات غير صالحة');
    throw e;
  }
}

async function ctx(db, empId) {
  const m = await mode(db);
  const link = await linkOf(db, empId);
  if (!link) throw new OpError('حسابك غير مربوط بحساب مندوب', 403);
  if (!link.active) throw new OpError('حساب المندوب المربوط غير نشط', 403);
  return { m, link };
}
function writable(m) { if (m === 'off') throw new OpError('تسجيل العمليات من البوابة غير مفعّل بعد', 503); }
function needId(m, id) { if (!id || (m === 'live' && !UUID_RE.test(String(id)))) throw new OpError('معرّف غير صالح'); }

async function record(db, empId, body) {
  const { m, link } = await ctx(db, empId); writable(m);
  const c = cleanTx(body || {});
  if (m === 'live') {
    for (const f of ['company_id', 'debtor_id', 'bank_account_id', 'to_user_id']) if (c.data[f] && !UUID_RE.test(c.data[f])) throw new OpError('بيانات غير صالحة');
    return { mode: m, link, type: c.type, amount: c.amount, result: await live(db, 'SELECT ag_ag_tx(?, ?, ?, ?::jsonb) AS r', [empId, c.type, c.amount, JSON.stringify(c.data)]) };
  }
  return { mode: m, link, type: c.type, amount: c.amount, result: await demo.tx(db, link, c) };
}
async function request(db, empId, body) {
  const { m, link } = await ctx(db, empId); writable(m);
  const amount = amountOf(body.amount); const to = txt(body.to_user_id, 64); const reason = txt(body.reason);
  if (!to) throw new OpError('اختر المستخدم المطلوب منه');
  if (m === 'live') { needId(m, to); return { mode: m, link, result: await live(db, 'SELECT ag_ag_transfer_request(?, ?::uuid, ?, ?) AS r', [empId, to, amount, reason]) }; }
  return { mode: m, link, result: await demo.request(db, link, to, amount, reason) };
}
async function respond(db, empId, reqId, body) {
  const { m, link } = await ctx(db, empId); writable(m); needId(m, reqId);
  const accept = body.accept === true; const reason = txt(body.reason);
  if (m === 'live') return { mode: m, link, result: await live(db, 'SELECT ag_ag_transfer_respond(?, ?::uuid, ?::boolean, ?) AS r', [empId, reqId, accept, reason]) };
  return { mode: m, link, result: await demo.respond(db, link, reqId, accept, reason) };
}
async function failedDeposit(db, empId, body) {
  const { m, link } = await ctx(db, empId); writable(m);
  const f = { bank_account_id: txt(body.bank_account_id, 64), amount: amountOf(body.amount), date: txt(body.date, 10), time: txt(body.time, 8),
    account_number: txt(body.account_number, 40), branch_name: txt(body.branch_name, 80), branch_number: txt(body.branch_number, 40),
    region: txt(body.region, 80), device_number: txt(body.device_number, 40) };
  if (!f.bank_account_id) throw new OpError('اختر الحساب البنكي');
  if (!AG.isDate(f.date)) throw new OpError('التاريخ مطلوب');
  if (f.date > AG.today()) throw new OpError('التاريخ في المستقبل');
  if (f.time && !/^\d{2}:\d{2}(:\d{2})?$/.test(f.time)) throw new OpError('الوقت غير صالح');
  if (m === 'live') { needId(m, f.bank_account_id); return { mode: m, link, result: await live(db, 'SELECT ag_ag_failed_deposit(?, ?::jsonb) AS r', [empId, JSON.stringify(f)]) }; }
  return { mode: m, link, result: await demo.failed(db, link, f) };
}
async function notifications(db, empId) {
  const { m, link } = await ctx(db, empId);
  if (m === 'off') return [];
  if (m === 'live') return (await live(db, 'SELECT ag_ag_notifications(?, 30) AS r', [empId])) || [];
  return demo.notifications(db, link);
}
async function readAll(db, empId) {
  const { m, link } = await ctx(db, empId); writable(m);
  if (m === 'live') { const row = await db.prepare('SELECT ag_ag_notifications_read(?) AS r').get(empId); return Number(row && row.r) || 0; }
  return demo.readAll(db, link);
}

// ───────── مفضلة المندوب (في نظامنا فقط؛ لا تمس نظام المناديب) ─────────
const FAV_KINDS = ['company', 'debtor', 'bank'];
const FAV_MAX = 60;
async function favorites(db, empId) {
  const rows = await db.prepare('SELECT kind, ref_id FROM agent_favorites WHERE employee_id = ? ORDER BY created_at').all(empId);
  const out = { company: [], debtor: [], bank: [] };
  for (const r of rows) if (out[r.kind]) out[r.kind].push(String(r.ref_id));
  return out;
}
/** إضافة/إزالة عنصر من المفضلة — يُقبل فقط ما يظهر للمندوب فعلاً في قوائمه */
async function setFavorite(db, empId, link, body) {
  const kind = String((body && body.kind) || '');
  const id = String((body && body.id) || '').trim();
  const on = !(body && (body.on === false || body.on === 'false' || body.on === 0));
  if (!FAV_KINDS.includes(kind)) throw new OpError('نوع المفضلة غير صالح.', 400);
  if (!id || id.length > 64) throw new OpError('العنصر غير صالح.', 400);
  if (!on) {
    await db.prepare('DELETE FROM agent_favorites WHERE employee_id = ? AND kind = ? AND ref_id = ?').run(empId, kind, id);
    return favorites(db, empId);
  }
  const me = link.agent_id;
  const lim = await limitsOf(db, me);
  let ok = false;
  if (kind === 'company') ok = !!(await db.prepare('SELECT id FROM ag_companies WHERE id = ?').get(id)) && allowed(lim.companies, id);
  else if (kind === 'bank') ok = !!(await db.prepare('SELECT id FROM ag_bank_accounts WHERE id = ?').get(id)) && allowed(lim.banks, id);
  else ok = !!(await db.prepare('SELECT id FROM ag_debtors WHERE id = ? AND assigned_agents LIKE ?').get(id, '%"' + me + '"%'));
  if (!ok) throw new OpError('العنصر غير متاح لك.', 404);
  const n = await db.prepare('SELECT COUNT(*) AS n FROM agent_favorites WHERE employee_id = ? AND kind = ?').get(empId, kind);
  if (Number(n && n.n) >= FAV_MAX) throw new OpError('وصلت للحد الأعلى للمفضلة (' + FAV_MAX + ').', 400);
  await db.prepare('INSERT INTO agent_favorites (employee_id, kind, ref_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(empId, kind, id);
  return favorites(db, empId);
}

// ───────── الرصيد الافتتاحي الملزم عند فتح البوابة ─────────
// بعد تصفير عمليات المناديب: يُدخل كل مندوب رصيد عهدته الافتتاحي كما في آخر رسالة في صندوقه على
// مجموعة الواتساب، قبل تسجيل أي عملية. يُسجَّل مرة واحدة كقيد (مدين عهدته / دائن الأرصدة الافتتاحية).
const OPENING_NOTICE = {
  key: 'opening-2027',
  title: 'رصيدك الافتتاحي',
  text: 'يرجى إضافة الرصيد الذي في عهدتك كرصيد افتتاحي في صندوقك على مجموعة الواتس اب قبل أن تبدأ بتقييد أي عملية.',
  field: 'الرصيد الافتتاحي (كما في آخر رسالة في صندوقك على الواتساب)',
  confirm: 'تسجيل الرصيد الافتتاحي',
};
async function pendingNotice(db, empId) {
  const r = await db.prepare('SELECT 1 AS x FROM agent_notice_acks WHERE employee_id = ? AND notice = ?').get(empId, OPENING_NOTICE.key);
  return r ? null : OPENING_NOTICE;
}
function openingAmount(v) {
  const n = Number(String(v == null ? '' : v).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٫]/g, '.').replace(/[,،٬\s]/g, ''));
  if (v === '' || v == null || !Number.isFinite(n) || n < 0) throw new OpError('أدخل الرصيد الافتتاحي (صفر أو أكثر)');
  if (n > 100000000) throw new OpError('المبلغ كبير جداً — راجع الرقم');
  return Math.round(n * 100) / 100;
}
/** تسجيل الرصيد الافتتاحي مرة واحدة: قيد + إقرار */
async function setOpening(db, empId, body) {
  const { m, link } = await ctx(db, empId); writable(m);
  if (String((body && body.key) || '') !== OPENING_NOTICE.key) throw new OpError('تنبيه غير معروف');
  const amount = openingAmount(body && body.amount);
  if (m === 'live') return { mode: m, link, amount, result: await live(db, 'SELECT ag_ag_opening(?, ?, ?) AS r', [empId, OPENING_NOTICE.key, amount]) };
  return { mode: m, link, amount, result: await tx(db, async (t) => {
    if (await t.prepare('SELECT 1 AS x FROM agent_notice_acks WHERE employee_id = ? AND notice = ?').get(empId, OPENING_NOTICE.key)) {
      throw new OpError('سجّلت رصيدك الافتتاحي من قبل — لتصحيحه تواصل مع الإدارة');
    }
    let txId = null; let v = null;
    if (amount > 0) {
      txId = uid(); v = 'V' + AG.today().replace(/-/g, '') + String(70000 + Math.floor(Math.random() * 9999)).padStart(5, '0');
      const details = 'رصيد افتتاحي (من صندوق الواتساب) — ' + link.name;
      const d = AG.today();
      await t.prepare("INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, details, is_reversed, approval_status, executed_by, created_at) VALUES (?, 'journal_entry', ?, ?, ?, ?, ?, FALSE, 'approved', ?, ?)")
        .run(txId, amount, d, new Date().toISOString().slice(11, 19), link.agent_id, details, link.agent_id, nowIso());
      await post(t, [{ voucher: v, date: d, account: 'AGT_' + link.agent_id, debit: amount, description: details },
        { voucher: v, date: d, account: 'CAPITAL_OPENING', credit: amount, description: details }], txId);
    }
    await t.prepare('INSERT INTO agent_notice_acks (employee_id, notice, amount, transaction_id) VALUES (?, ?, ?, ?)').run(empId, OPENING_NOTICE.key, amount, txId);
    return { success: true, amount, transaction_id: txId, voucher: v };
  }) };
}
async function requireNoticeAck(db, empId) {
  if (await pendingNotice(db, empId)) throw new OpError(OPENING_NOTICE.text, 409);
}
async function noticeAcks(db) {
  return db.prepare('SELECT employee_id, amount, acked_at FROM agent_notice_acks WHERE notice = ?').all(OPENING_NOTICE.key);
}

module.exports = { OPENING_NOTICE, pendingNotice, setOpening, openingAmount, requireNoticeAck, noticeAcks, favorites, setFavorite, FAV_KINDS, mode, resetMode, linkOf, limitsOf, snapshot, record, request, respond, failedDeposit, notifications, readAll, cleanTx, amountOf, txt, build, notify, post, live, UUID_RE, TYPE_LABEL, fmt, EXPENSE_TYPES, TYPES, LIVE_TX };
