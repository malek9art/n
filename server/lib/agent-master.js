'use strict';
/* إدارة المناديب — المرحلة الخامسة: البيانات الأساسية (المناديب، البنوك، الشركات، المدينون، أنواع المصروفات)،
   القيود المحاسبية اليدوية، والإقفال اليومي.
   الأوضاع كما في agent-ops:
   • live — الإنتاج: دوال hudhaifa_hr.ag_md_* بهوية حساب الإدارة المربوط (سجل التدقيق والإشعارات في النظام القديم).
   • demo — محلياً وفي الاختبارات: نفس القواعد على الجداول التجريبية ag_*.
   • off  — الإنتاج قبل تطبيق الترحيل: عرض فقط.
   بيانات بطاقات البنوك (الرقم الكامل والرمز السري) لا تُقرأ ولا تُكتب هنا إطلاقاً. */
const crypto = require('crypto');
const { tx } = require('../db');
const AG = require('./agents');
const OPS = require('./agent-ops');

const { OpError } = OPS;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYSTEM_ACCOUNTS = {
  GENERAL_FUND: 'الصندوق العام', CAPITAL_OPENING: 'رأس المال — الأرصدة الافتتاحية', DEBTOR_SETTLEMENT: 'تسويات المديونين',
  SETTLEMENTS: 'التسويات', CASH_GENERAL: 'الخزينة النقدية', COMP_GENERAL: 'حساب الشركات العام', EXP_GENERAL: 'مصروفات عامة',
};
const GROUP_LABEL = { agent: 'المناديب', company: 'الشركات', bank: 'الحسابات البنكية', debtor: 'المدينون', expense: 'المصروفات', system: 'حسابات النظام', other: 'حسابات أخرى' };

let cached = null; let cachedAt = 0;
async function mode(db) {
  if (cached && (cached !== 'off' || Date.now() - cachedAt < 60000)) return cached;
  let m = 'demo';
  if (db.dialect === 'pg') {
    const f = await db.prepare("SELECT to_regprocedure('ag_md_journal(integer,jsonb)') IS NOT NULL AS ok").get();
    if (f && (f.ok === true || f.ok === 't')) m = 'live';
    else {
      const t = await db.prepare("SELECT table_type FROM information_schema.tables WHERE table_name = 'ag_expense_accounts' AND table_schema = current_schema()").get();
      m = t && t.table_type === 'BASE TABLE' ? 'demo' : 'off';
    }
  }
  cached = m; cachedAt = Date.now();
  return m;
}
function resetMode() { cached = null; b2Cached = null; }

const csv = (v) => (v == null ? [] : String(v).replace(/[{}"]/g, '').split(',').map((x) => x.trim()).filter(Boolean));
const parseJsonArr = (v) => { try { const a = typeof v === 'string' ? JSON.parse(v || '[]') : v; return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const timeNow = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(11, 19);
let vseq = 0;
const voucher = () => 'V' + AG.today().replace(/-/g, '') + String(80000 + (++vseq % 10000)).padStart(5, '0');
const fmt = (n) => { const v = Math.round(Number(n) || 0); return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US') + ' ر.س'; };
const r2 = AG.r2;

// ───────── القراءة ─────────

/** كل ما تحتاجه صفحة البيانات الأساسية */
async function snapshot(db) {
  const [users, limits, banks, comps, debtors, exps, bals, links, emps] = await Promise.all([
    db.prepare("SELECT id, username, display_name, role, is_active, account_number, created_at FROM ag_users ORDER BY display_name").all(),
    db.prepare('SELECT id, allowed_companies, allowed_banks, allowed_users FROM ag_user_limits').all().catch(() => []),
    db.prepare('SELECT id, name, account_number, internal_account_number, company_id, financial_ceiling, reset_time, card_last4 FROM ag_bank_accounts ORDER BY name').all(),
    db.prepare('SELECT id, name, account_number FROM ag_companies ORDER BY name').all(),
    db.prepare('SELECT id, name, debt_amount, region, phone, whatsapp, assigned_agents, updated_at FROM ag_debtors ORDER BY name').all(),
    db.prepare('SELECT id, name, code, created_at FROM ag_expense_accounts ORDER BY name').all(),
    db.prepare('SELECT account_id, balance FROM ag_balances').all(),
    db.prepare('SELECT l.agent_id, e.id, e.full_name, e.employee_number FROM agent_links l JOIN employees e ON e.id = l.employee_id').all(),
    db.prepare('SELECT e.id, e.full_name, e.employee_number, e.is_active FROM employees e LEFT JOIN agent_links l ON l.employee_id = e.id WHERE l.agent_id IS NULL ORDER BY e.is_active DESC, e.full_name').all(),
  ]);
  const bal = Object.fromEntries(bals.map((b) => [b.account_id, r2(b.balance)]));
  const lim = Object.fromEntries(limits.map((l) => [l.id, l]));
  const link = Object.fromEntries(links.map((l) => [l.agent_id, { id: l.id, full_name: l.full_name, employee_number: l.employee_number }]));
  const cname = Object.fromEntries(comps.map((c) => [c.id, c.name]));
  const uname = Object.fromEntries(users.map((u) => [u.id, u.display_name || u.username]));
  return {
    agents: users.filter((u) => u.role === 'agent').map((u) => ({
      id: u.id, name: u.display_name || u.username, username: u.username, account_number: u.account_number, is_active: AG.truthy(u.is_active),
      created_at: u.created_at, balance: bal['AGT_' + u.id] || 0, employee: link[u.id] || null,
      allowed_companies: csv(lim[u.id] && lim[u.id].allowed_companies), allowed_banks: csv(lim[u.id] && lim[u.id].allowed_banks), allowed_users: csv(lim[u.id] && lim[u.id].allowed_users),
    })),
    banks: banks.map((b) => ({ id: b.id, name: b.name, account_number: b.account_number, internal_account_number: b.internal_account_number,
      company_id: b.company_id, company_name: cname[b.company_id] || null, ceiling: r2(b.financial_ceiling), reset_time: String(b.reset_time || '00:00:00').slice(0, 5),
      card_last4: b.card_last4 || null, balance: bal['BNK_' + b.id] || 0 })),
    companies: comps.map((c) => ({ id: c.id, name: c.name, account_number: c.account_number, balance: bal['COMP_' + c.id] || 0, banks: banks.filter((b) => b.company_id === c.id).length })),
    debtors: debtors.map((d) => {
      const ids = parseJsonArr(d.assigned_agents);
      return { id: d.id, name: d.name, debt_amount: r2(d.debt_amount), region: d.region, phone: d.phone, whatsapp: d.whatsapp, updated_at: d.updated_at,
        assigned_agents: ids, agent_names: ids.map((i) => uname[i]).filter(Boolean) };
    }),
    expenses: exps.map((e) => ({ id: e.id, name: e.name, code: e.code, account_id: 'EXP_' + e.code, balance: bal['EXP_' + e.code] || 0 })),
    employees: emps.map((e) => ({ id: e.id, full_name: e.full_name, employee_number: e.employee_number, is_active: AG.truthy(e.is_active) })),
  };
}

/** دليل الحسابات: كل الحسابات في الدفتر بأسماء مفهومة (لاختيار أطراف القيد) */
async function chart(db) {
  const [bals, users, comps, banks, debtors, exps] = await Promise.all([
    db.prepare('SELECT account_id, balance FROM ag_balances').all(),
    db.prepare('SELECT id, display_name, username, role, is_active FROM ag_users').all(),
    db.prepare('SELECT id, name FROM ag_companies').all(),
    db.prepare('SELECT id, name, account_number FROM ag_bank_accounts').all(),
    db.prepare('SELECT id, name FROM ag_debtors').all(),
    db.prepare('SELECT name, code FROM ag_expense_accounts').all(),
  ]);
  const names = {};
  for (const u of users) names['AGT_' + u.id] = { name: (u.display_name || u.username) + (AG.truthy(u.is_active) ? '' : ' (موقوف)'), group: 'agent' };
  for (const c of comps) names['COMP_' + c.id] = { name: c.name, group: 'company' };
  for (const b of banks) names['BNK_' + b.id] = { name: b.name + (b.account_number ? ' — ' + b.account_number : ''), group: 'bank' };
  for (const d of debtors) names['CUST_' + d.id] = { name: d.name, group: 'debtor' };
  for (const e of exps) names['EXP_' + e.code] = { name: e.name, group: 'expense' };
  for (const k of Object.keys(SYSTEM_ACCOUNTS)) names[k] = names[k] || { name: SYSTEM_ACCOUNTS[k], group: k.startsWith('EXP_') ? 'expense' : 'system' };
  const bal = Object.fromEntries(bals.map((b) => [b.account_id, r2(b.balance)]));
  const ids = new Set([...Object.keys(bal), ...users.filter((u) => u.role === 'agent').map((u) => 'AGT_' + u.id), 'GENERAL_FUND', 'CAPITAL_OPENING']);
  const out = [...ids].map((id) => {
    const n = names[id] || { name: id, group: 'other' };
    return { account_id: id, name: n.name, group: n.group, group_label: GROUP_LABEL[n.group], balance: bal[id] || 0 };
  });
  const order = ['agent', 'company', 'bank', 'debtor', 'expense', 'system', 'other'];
  out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name, 'ar'));
  return out;
}

async function closings(db, limit = 60) {
  const rows = await db.prepare('SELECT id, date, closing_data, created_at FROM ag_daily_closings ORDER BY date DESC LIMIT ?').all(limit);
  return rows.map((r) => {
    let data = {}; try { data = JSON.parse(r.closing_data || '{}') || {}; } catch { data = {}; }
    const sum = (p) => r2(Object.keys(data).filter((k) => k.startsWith(p)).reduce((s, k) => s + (Number(data[k]) || 0), 0));
    return { id: r.id, date: r.date, created_at: r.created_at, accounts: Object.keys(data).length, agents_cash: sum('AGT_'), companies: sum('COMP_'), debtors: sum('CUST_') };
  });
}

/** آخر القيود اليدوية مع سطورها */
async function journals(db, limit = 30) {
  const rows = await db.prepare("SELECT id, amount, date, time, details, executed_by, agent_id, is_reversed, created_at FROM ag_transactions WHERE type = 'journal_entry' ORDER BY date DESC, created_at DESC LIMIT ?").all(limit);
  if (!rows.length) return [];
  const [lines, names] = await Promise.all([
    db.prepare(`SELECT reference_id, voucher_number, account_id, debit, credit FROM ag_ledger WHERE reference_id IN (${rows.map(() => '?').join(',')}) ORDER BY voucher_number, debit DESC`).all(...rows.map((r) => r.id)),
    chart(db).then((c) => Object.fromEntries(c.map((a) => [a.account_id, a.name]))),
  ]);
  const users = await db.prepare('SELECT id, display_name, username FROM ag_users').all();
  const un = Object.fromEntries(users.map((u) => [u.id, u.display_name || u.username]));
  return rows.map((r) => {
    const ls = lines.filter((l) => l.reference_id === r.id);
    return { id: r.id, amount: r2(r.amount), date: r.date, details: r.details, is_reversed: AG.truthy(r.is_reversed), executed_by_name: un[r.executed_by] || null,
      voucher: ls.length ? ls[0].voucher_number : null,
      lines: ls.map((l) => ({ account_id: l.account_id, name: names[l.account_id] || l.account_id, debit: r2(l.debit), credit: r2(l.credit), voucher: l.voucher_number })) };
  });
}

// ───────── التحقق المشترك ─────────
const str = (v, max = 120) => (v == null ? '' : String(v).trim().slice(0, max));
function ids(v, name) {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new OpError(`قائمة ${name} غير صالحة`);
  const out = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
  if (out.length > 200 || out.some((x) => !/^[A-Za-z0-9-]{1,64}$/.test(x))) throw new OpError(`قائمة ${name} غير صالحة`);
  return out;
}
function num(v, { name, min = 0, def = null } = {}) {
  if (v == null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > 1e12) throw new OpError(`${name} غير صالح`);
  return r2(n);
}
function cleanAgent(b, isNew) {
  const out = { display_name: str(b.display_name, 80), allowed_companies: ids(b.allowed_companies, 'الشركات'), allowed_banks: ids(b.allowed_banks, 'البنوك'), allowed_users: ids(b.allowed_users, 'الزملاء') };
  if (out.display_name.length < 2) throw new OpError('اسم المندوب مطلوب (حرفان على الأقل)');
  if (isNew) {
    out.username = str(b.username, 120).toLowerCase();
    if (out.username && !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(out.username)) throw new OpError('اسم الدخول يجب أن يكون بصيغة بريد إلكتروني');
    out.opening_balance = num(b.opening_balance, { name: 'الرصيد الافتتاحي', def: 0 });
    out.employee_id = b.employee_id == null || b.employee_id === '' ? null : Number(b.employee_id);
    if (out.employee_id != null && !(Number.isInteger(out.employee_id) && out.employee_id > 0)) throw new OpError('الموظف غير صالح');
  } else if (b.is_active != null) out.is_active = !!b.is_active;
  return out;
}
const NOTIF_TYPES = ['info', 'warning', 'success', 'error'];
function cleanNotify(b) {
  const out = { title: str(b.title, 120), body: str(b.body, 1000), type: NOTIF_TYPES.includes(b.type) ? b.type : 'info' };
  if (!out.title) throw new OpError('العنوان مطلوب');
  if (!out.body) throw new OpError('النص مطلوب');
  if (b.target === 'all') out.target = 'all';
  else {
    out.target = ids(b.target, 'المناديب');
    if (!out.target.length) throw new OpError('اختر مندوباً واحداً على الأقل');
  }
  return out;
}
function cleanFd(b) {
  const out = { agent_id: str(b.agent_id, 64), bank_account_id: str(b.bank_account_id, 64), amount: num(b.amount, { name: 'المبلغ', min: 0 }),
    date: str(b.date, 10), time: str(b.time, 8) || null, account_number: str(b.account_number, 60) || null,
    branch_name: str(b.branch_name, 100) || null, region: str(b.region, 100) || null };
  if (!out.bank_account_id) throw new OpError('الحساب البنكي مطلوب');
  if (!(out.amount > 0)) throw new OpError('المبلغ مطلوب وأكبر من صفر');
  if (!AG.isDate(out.date)) throw new OpError('التاريخ مطلوب');
  if (out.date > AG.today()) throw new OpError('لا يمكن تسجيل إيداع بتاريخ مستقبلي');
  if (!out.agent_id) throw new OpError('يجب تحديد المندوب');
  if (out.time && !/^\d{2}:\d{2}(:\d{2})?$/.test(out.time)) throw new OpError('الوقت غير صالح');
  return out;
}
function cleanPassword(v) {
  const p = v == null ? '' : String(v);
  if (p.length < 8) throw new OpError('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
  if (p.length > 72) throw new OpError('كلمة المرور طويلة جداً');
  if (!/[A-Za-z\u0600-\u06FF]/.test(p) || !/\d/.test(p)) throw new OpError('كلمة المرور يجب أن تحتوي على حروف وأرقام');
  return p;
}

function cleanBank(b) {
  const out = { name: str(b.name, 100), account_number: str(b.account_number, 60) || null, company_id: str(b.company_id, 64) || null,
    financial_ceiling: num(b.financial_ceiling, { name: 'السقف المالي', min: 0 }), reset_time: str(b.reset_time, 8) || '00:00' };
  if (!out.name) throw new OpError('اسم الحساب مطلوب');
  if (!(out.financial_ceiling >= 1)) throw new OpError('السقف المالي مطلوب');
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(out.reset_time)) throw new OpError('وقت التصفير غير صالح');
  return out;
}
function cleanDebtor(b) {
  const out = { name: str(b.name, 120), debt_amount: num(b.debt_amount, { name: 'مبلغ الدين', def: 0 }), region: str(b.region, 60) || null,
    phone: str(b.phone, 30) || null, whatsapp: str(b.whatsapp, 30) || null, website: str(b.website, 200) || null, assigned_agents: ids(b.assigned_agents, 'المناديب') };
  if (!out.name) throw new OpError('الاسم مطلوب');
  return out;
}
function cleanJournal(b) {
  const key = str(b.key, 64);
  if (!UUID_RE.test(key)) throw new OpError('مفتاح العملية مطلوب');
  const date = b.date ? String(b.date) : AG.today();
  if (!AG.isDate(date)) throw new OpError('التاريخ غير صحيح');
  if (date > AG.today()) throw new OpError('لا يمكن ترحيل قيد بتاريخ مستقبلي');
  if (!Array.isArray(b.lines)) throw new OpError('سطور القيد مطلوبة');
  if (b.lines.length > 30) throw new OpError('عدد سطور القيد كبير جداً');
  const lines = [];
  for (const l of b.lines) {
    const acc = str(l && l.account_id, 80);
    if (!acc) continue;
    if (!/^[A-Za-z0-9_\-\u0600-\u06FF]{2,80}$/.test(acc)) throw new OpError('حساب غير صالح');
    const debit = num(l.debit, { name: 'المبلغ', def: 0 }); const credit = num(l.credit, { name: 'المبلغ', def: 0 });
    if (debit > 0 && credit > 0) throw new OpError('كل سطر يجب أن يكون مدين أو دائن فقط، ليس كليهما');
    if (!(debit > 0) && !(credit > 0)) throw new OpError('أدخل مبلغاً مديناً أو دائناً لكل سطر');
    lines.push({ account_id: acc, debit, credit });
  }
  if (lines.length < 2) throw new OpError('القيد يجب أن يحتوي سطرين على الأقل');
  const td = r2(lines.reduce((s, l) => s + l.debit, 0)); const tc = r2(lines.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(td - tc) > 0.01) throw new OpError(`القيد غير متوازن — المدين (${fmt(td)}) ≠ الدائن (${fmt(tc)})`);
  if (new Set(lines.map((l) => l.account_id)).size < 2) throw new OpError('لا يمكن أن يكون طرفا القيد الحساب نفسه');
  return { key, date, description: str(b.description, 300) || null, lines, total: td };
}

// ───────── محرك الوضع التجريبي ─────────
async function demoNotify(t, title, body, target, metadata) {
  await t.prepare('INSERT INTO ag_demo_notifications (id, title, body, type, target, read_by, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uid(), title, body, 'info', JSON.stringify(target), '[]', metadata ? JSON.stringify(metadata) : null, nowIso());
}
async function demoCheck(t, kind, list) {
  for (const id of list) {
    const row = kind === 'company' ? await t.prepare('SELECT 1 AS ok FROM ag_companies WHERE id = ?').get(id)
      : kind === 'bank' ? await t.prepare('SELECT 1 AS ok FROM ag_bank_accounts WHERE id = ?').get(id)
        : await t.prepare("SELECT 1 AS ok FROM ag_users WHERE id = ? AND role = 'agent'").get(id);
    if (!row) throw new OpError(kind === 'company' ? 'شركة غير موجودة في القائمة' : kind === 'bank' ? 'حساب بنكي غير موجود في القائمة' : 'مندوب غير موجود في القائمة');
  }
}
async function demoPost(t, row, entries) {
  const id = uid();
  await t.prepare(`INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, details, is_reversed, approval_status, executed_by, created_at)
    VALUES (?, 'journal_entry', ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`).run(id, row.amount, row.date, timeNow(), row.agent_id, row.details, false, row.executed_by, nowIso());
  for (const e of entries) {
    await t.prepare('INSERT INTO ag_ledger (id, voucher_number, date, account_id, debit, credit, description, reference_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uid(), row.voucher, row.date, e.account_id, e.debit || 0, e.credit || 0, row.details, id, nowIso());
    await t.prepare(`INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET balance = ag_balances.balance + excluded.balance, last_updated = excluded.last_updated`)
      .run(e.account_id, (e.debit || 0) - (e.credit || 0), nowIso());
  }
  return id;
}
const setCsv = (a) => a.join(',');

const demo = {
  async agentSave(db, op, adminId, id, d) {
    return tx(db, async (t) => {
      await demoCheck(t, 'company', d.allowed_companies); await demoCheck(t, 'bank', d.allowed_banks); await demoCheck(t, 'agent', d.allowed_users);
      if (!id) {
        if (d.username && await t.prepare('SELECT 1 AS ok FROM ag_users WHERE LOWER(username) = ?').get(d.username)) throw new OpError('اسم الدخول مستخدم مسبقاً');
        if (d.employee_id) {
          if (!await t.prepare('SELECT 1 AS ok FROM employees WHERE id = ?').get(d.employee_id)) throw new OpError('الموظف غير موجود');
          if (await t.prepare('SELECT 1 AS ok FROM agent_links WHERE employee_id = ?').get(d.employee_id)) throw new OpError('هذا الموظف مربوط بحساب مندوب آخر');
        }
        const n = Number((await t.prepare("SELECT COUNT(*) AS n FROM ag_users WHERE role = 'agent'").get()).n) + 101;
        let acc = 'AGT' + String(n).padStart(6, '0');
        while (await t.prepare('SELECT 1 AS ok FROM ag_users WHERE account_number = ?').get(acc)) acc = 'AGT' + String(Number(acc.slice(3)) + 1).padStart(6, '0');
        const newId = uid(); const username = d.username || acc.toLowerCase() + '@agents.hudhaifa.local';
        await t.prepare('INSERT INTO ag_users (id, username, display_name, role, is_active, account_number, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(newId, username, d.display_name, 'agent', true, acc, nowIso());
        await t.prepare('INSERT INTO ag_user_limits (id, allowed_companies, allowed_banks, allowed_users) VALUES (?, ?, ?, ?)')
          .run(newId, setCsv(d.allowed_companies), setCsv(d.allowed_banks), setCsv(d.allowed_users));
        await t.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, 0, ?) ON CONFLICT (account_id) DO NOTHING').run('AGT_' + newId, nowIso());
        if (d.opening_balance > 0) {
          const details = 'رصيد افتتاحي — ' + d.display_name;
          await demoPost(t, { amount: d.opening_balance, date: AG.today(), agent_id: newId, details, executed_by: op, voucher: voucher() },
            [{ account_id: 'AGT_' + newId, debit: d.opening_balance }, { account_id: 'CAPITAL_OPENING', credit: d.opening_balance }]);
        }
        if (d.employee_id) await t.prepare('INSERT INTO agent_links (agent_id, employee_id, linked_by) VALUES (?, ?, ?)').run(newId, d.employee_id, adminId);
        return { success: true, id: newId, account_number: acc, username, created: true };
      }
      const u = await t.prepare("SELECT id FROM ag_users WHERE id = ? AND role = 'agent'").get(id);
      if (!u) throw new OpError('حساب المندوب غير موجود', 404);
      if (d.allowed_users.includes(id)) throw new OpError('لا يمكن أن يكون المندوب ضمن قائمة زملائه');
      if (d.is_active != null) await t.prepare('UPDATE ag_users SET display_name = ?, is_active = ? WHERE id = ?').run(d.display_name, d.is_active, id);
      else await t.prepare('UPDATE ag_users SET display_name = ? WHERE id = ?').run(d.display_name, id);
      await t.prepare('DELETE FROM ag_user_limits WHERE id = ?').run(id);
      await t.prepare('INSERT INTO ag_user_limits (id, allowed_companies, allowed_banks, allowed_users) VALUES (?, ?, ?, ?)')
        .run(id, setCsv(d.allowed_companies), setCsv(d.allowed_banks), setCsv(d.allowed_users));
      return { success: true, id, created: false };
    });
  },
  async bankSave(db, op, id, d) {
    return tx(db, async (t) => {
      if (d.company_id && !await t.prepare('SELECT 1 AS ok FROM ag_companies WHERE id = ?').get(d.company_id)) throw new OpError('الشركة غير موجودة');
      if (d.account_number && await t.prepare('SELECT 1 AS ok FROM ag_bank_accounts WHERE account_number = ? AND id <> ?').get(d.account_number, id || '')) throw new OpError('رقم الحساب مستخدم لحساب بنكي آخر');
      const reset = d.reset_time.length === 5 ? d.reset_time + ':00' : d.reset_time;
      if (!id) {
        const nid = uid();
        await t.prepare('INSERT INTO ag_bank_accounts (id, name, account_number, company_id, financial_ceiling, reset_time) VALUES (?, ?, ?, ?, ?, ?)')
          .run(nid, d.name, d.account_number, d.company_id, d.financial_ceiling, reset);
        await t.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, 0, ?) ON CONFLICT (account_id) DO NOTHING').run('BNK_' + nid, nowIso());
        return { success: true, id: nid, created: true };
      }
      const r = await t.prepare('UPDATE ag_bank_accounts SET name = ?, account_number = ?, company_id = ?, financial_ceiling = ?, reset_time = ? WHERE id = ?')
        .run(d.name, d.account_number, d.company_id, d.financial_ceiling, reset, id);
      if (!r.changes) throw new OpError('الحساب البنكي غير موجود', 404);
      return { success: true, id, created: false };
    });
  },
  async companySave(db, op, id, name) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT 1 AS ok FROM ag_companies WHERE LOWER(TRIM(name)) = LOWER(?) AND id <> ?').get(name, id || '')) throw new OpError('توجد شركة بنفس الاسم');
      if (!id) {
        const nid = uid(); const n = Number((await t.prepare('SELECT COUNT(*) AS n FROM ag_companies').get()).n) + 101;
        const acc = 'COM' + String(n).padStart(6, '0');
        await t.prepare('INSERT INTO ag_companies (id, name, account_number) VALUES (?, ?, ?)').run(nid, name, acc);
        await t.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, 0, ?) ON CONFLICT (account_id) DO NOTHING').run('COMP_' + nid, nowIso());
        return { success: true, id: nid, account_number: acc, created: true };
      }
      const r = await t.prepare('UPDATE ag_companies SET name = ? WHERE id = ?').run(name, id);
      if (!r.changes) throw new OpError('الشركة غير موجودة', 404);
      return { success: true, id, created: false };
    });
  },
  async debtorSave(db, op, id, d) {
    return tx(db, async (t) => {
      await demoCheck(t, 'agent', d.assigned_agents);
      let prev = [], prevAmt = 0, did = id;
      if (!id) {
        did = uid();
        await t.prepare('INSERT INTO ag_debtors (id, name, debt_amount, region, phone, whatsapp, assigned_agents, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(did, d.name, d.debt_amount, d.region, d.phone, d.whatsapp, JSON.stringify(d.assigned_agents), nowIso());
        await t.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, ?, ?) ON CONFLICT (account_id) DO NOTHING').run('CUST_' + did, d.debt_amount, nowIso());
      } else {
        const p = await t.prepare('SELECT assigned_agents, debt_amount FROM ag_debtors WHERE id = ?').get(id);
        if (!p) throw new OpError('العميل المدين غير موجود', 404);
        prev = parseJsonArr(p.assigned_agents); prevAmt = Number(p.debt_amount) || 0;
        await t.prepare('UPDATE ag_debtors SET name = ?, debt_amount = ?, region = ?, phone = ?, whatsapp = ?, assigned_agents = ?, updated_at = ? WHERE id = ?')
          .run(d.name, d.debt_amount, d.region, d.phone, d.whatsapp, JSON.stringify(d.assigned_agents), nowIso(), id);
      }
      const fresh = d.assigned_agents.filter((x) => !prev.includes(x));
      if (fresh.length) await demoNotify(t, 'تم تعيينك لعميل مدين: ' + d.name, 'لديك عميل مدين جديد مُعيَّن لك: ' + d.name + (d.region ? ' — المنطقة: ' + d.region : ''), fresh);
      if (id && Math.abs(d.debt_amount - prevAmt) >= 0.01) {
        const all = await t.prepare('SELECT metadata, created_at FROM ag_demo_notifications').all();
        const sent = all.some((n) => String(n.metadata || '').includes('debtors_daily_update') && String(n.created_at).slice(0, 10) === new Date().toISOString().slice(0, 10));
        if (!sent) {
          const ag = new Set(); for (const r of await t.prepare('SELECT assigned_agents FROM ag_debtors').all()) parseJsonArr(r.assigned_agents).forEach((x) => ag.add(x));
          if (ag.size) await demoNotify(t, '📋 تحديث أرصدة المديونين', 'تم تحديث أرصدة العملاء المديونين يمكنك البدء بعملية التحصيل', [...ag], { type: 'debtors_daily_update' });
        }
      }
      return { success: true, id: did, created: !id, notified: fresh.length };
    });
  },
  async expenseCreate(db, op, name) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT 1 AS ok FROM ag_expense_accounts WHERE LOWER(TRIM(name)) = LOWER(?)').get(name)) throw new OpError('يوجد نوع مصروف بنفس الاسم');
      const code = name.replace(/[\s\-–—]+/g, '_').replace(/[^A-Za-z0-9_\u0600-\u06FF]/g, '').toUpperCase().slice(0, 15) + '_' + crypto.randomBytes(2).toString('hex');
      const id = uid();
      await t.prepare('INSERT INTO ag_expense_accounts (id, name, code, created_at) VALUES (?, ?, ?, ?)').run(id, name, code, nowIso());
      await t.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, 0, ?) ON CONFLICT (account_id) DO NOTHING').run('EXP_' + code, nowIso());
      return { success: true, id, code, account_id: 'EXP_' + code };
    });
  },
  async remove(db, op, kind, id) {
    return tx(db, async (t) => {
      let acc;
      if (kind === 'bank') {
        if (!await t.prepare('SELECT 1 AS ok FROM ag_bank_accounts WHERE id = ?').get(id)) throw new OpError('الحساب البنكي غير موجود', 404);
        if (await t.prepare('SELECT 1 AS ok FROM ag_transactions WHERE bank_account_id = ?').get(id) || await t.prepare('SELECT 1 AS ok FROM ag_failed_deposits WHERE bank_account_id = ?').get(id)) {
          throw new OpError('لا يمكن حذف حساب بنكي عليه عمليات — عدّله بدلاً من ذلك');
        }
        acc = 'BNK_' + id;
      } else if (kind === 'company') {
        if (!await t.prepare('SELECT 1 AS ok FROM ag_companies WHERE id = ?').get(id)) throw new OpError('الشركة غير موجودة', 404);
        if (await t.prepare('SELECT 1 AS ok FROM ag_bank_accounts WHERE company_id = ?').get(id)) throw new OpError('لا يمكن حذف شركة مرتبطة بحسابات بنكية');
        if (await t.prepare('SELECT 1 AS ok FROM ag_transactions WHERE company_id = ?').get(id)) throw new OpError('لا يمكن حذف شركة عليها عمليات');
        acc = 'COMP_' + id;
      } else if (kind === 'debtor') {
        if (!await t.prepare('SELECT 1 AS ok FROM ag_debtors WHERE id = ?').get(id)) throw new OpError('العميل المدين غير موجود', 404);
        if (await t.prepare('SELECT 1 AS ok FROM ag_transactions WHERE customer_id = ?').get(id)) throw new OpError('لا يمكن حذف عميل مدين عليه تحصيلات');
        acc = 'CUST_' + id;
      } else {
        const e = await t.prepare('SELECT code FROM ag_expense_accounts WHERE id = ?').get(id);
        if (!e) throw new OpError('نوع المصروف غير موجود', 404);
        acc = 'EXP_' + e.code;
      }
      if (await t.prepare('SELECT 1 AS ok FROM ag_ledger WHERE account_id = ?').get(acc)) throw new OpError('لا يمكن الحذف: يوجد قيود محاسبية على هذا الحساب');
      const table = { bank: 'ag_bank_accounts', company: 'ag_companies', debtor: 'ag_debtors', expense: 'ag_expense_accounts' }[kind];
      await t.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
      const r = await t.prepare('DELETE FROM ag_balances WHERE account_id = ?').run(acc);
      return { success: true, balance_row_removed: r.changes > 0 };
    });
  },
  async journal(db, op, j) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT 1 AS ok FROM ag_transactions WHERE id = ?').get(j.key)) return { success: true, duplicate: true };
      const last = await t.prepare('SELECT MAX(date) AS d FROM ag_daily_closings').get();
      if (last && last.d && j.date <= last.d) throw new OpError(`لا يمكن ترحيل قيد بتاريخ يوم مُقفل (آخر إقفال: ${last.d})`);
      for (const l of j.lines) {
        const ok = await t.prepare('SELECT 1 AS ok FROM ag_balances WHERE account_id = ?').get(l.account_id)
          || ['GENERAL_FUND', 'CAPITAL_OPENING'].includes(l.account_id)
          || (l.account_id.startsWith('AGT_') && await t.prepare('SELECT 1 AS ok FROM ag_users WHERE id = ?').get(l.account_id.slice(4)));
        if (!ok) throw new OpError(`الحساب ${l.account_id} غير موجود في دليل الحسابات`);
      }
      const ag = j.lines.find((l) => l.account_id.startsWith('AGT_') && l.credit > 0) || j.lines.find((l) => l.account_id.startsWith('AGT_'));
      const v = voucher(); const details = j.description || 'قيد محاسبي يدوي';
      await t.prepare(`INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, details, is_reversed, approval_status, executed_by, created_at)
        VALUES (?, 'journal_entry', ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`).run(j.key, j.total, j.date, timeNow(), ag ? ag.account_id.slice(4) : op, details, false, op, nowIso());
      for (const e of j.lines) {
        await t.prepare('INSERT INTO ag_ledger (id, voucher_number, date, account_id, debit, credit, description, reference_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(uid(), v, j.date, e.account_id, e.debit, e.credit, details, j.key, nowIso());
        await t.prepare(`INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, ?, ?)
          ON CONFLICT (account_id) DO UPDATE SET balance = ag_balances.balance + excluded.balance, last_updated = excluded.last_updated`)
          .run(e.account_id, e.debit - e.credit, nowIso());
      }
      return { success: true, duplicate: false, transaction_id: j.key, voucher: v, amount: j.total };
    });
  },
  async notify(db, op, n) {
    return tx(db, async (t) => {
      if (n.target !== 'all') await demoCheck(t, 'agent', n.target);
      const id = uid();
      await t.prepare('INSERT INTO ag_demo_notifications (id, title, body, type, target, read_by, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, n.title, n.body, n.type, JSON.stringify(n.target), '[]', JSON.stringify({ sender_id: op, type: 'admin_broadcast' }), nowIso());
      return { success: true, id, recipients: n.target === 'all' ? null : n.target.length };
    });
  },
  async fdSave(db, op, id, d) {
    return tx(db, async (t) => {
      if (!await t.prepare("SELECT 1 AS ok FROM ag_users WHERE id = ? AND role = 'agent'").get(d.agent_id)) throw new OpError('المندوب غير موجود');
      const bank = await t.prepare('SELECT account_number FROM ag_bank_accounts WHERE id = ?').get(d.bank_account_id);
      if (!bank) throw new OpError('الحساب البنكي غير موجود');
      const acc = d.account_number || bank.account_number || null;
      if (!id) {
        const nid = uid();
        await t.prepare(`INSERT INTO ag_failed_deposits (id, date, time, bank_account_id, account_number, amount, agent_id, status, refund_amount, branch_name, region, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)`).run(nid, d.date, d.time, d.bank_account_id, acc, d.amount, d.agent_id, d.branch_name, d.region, nowIso());
        return { success: true, id: nid, created: true };
      }
      const f = await t.prepare('SELECT status, refund_amount FROM ag_failed_deposits WHERE id = ?').get(id);
      if (!f) throw new OpError('الإيداع الفاشل غير موجود', 404);
      if ((Number(f.refund_amount) || 0) > 0 || f.status === 'refunded') throw new OpError('لا يمكن تعديل إيداع بدأ استرداده — البيانات المالية مرتبطة بقيود الاسترداد');
      await t.prepare('UPDATE ag_failed_deposits SET date = ?, time = ?, bank_account_id = ?, account_number = ?, amount = ?, agent_id = ?, branch_name = ?, region = ? WHERE id = ?')
        .run(d.date, d.time, d.bank_account_id, acc, d.amount, d.agent_id, d.branch_name, d.region, id);
      return { success: true, id, created: false };
    });
  },
  async fdDelete(db, op, id) {
    return tx(db, async (t) => {
      const f = await t.prepare('SELECT status, refund_amount FROM ag_failed_deposits WHERE id = ?').get(id);
      if (!f) throw new OpError('الإيداع الفاشل غير موجود', 404);
      if ((Number(f.refund_amount) || 0) > 0) throw new OpError('لا يمكن حذف إيداع عليه استرداد — يبقى في السجل للمراجعة');
      if (!['pending', 'rejected', 'claimed'].includes(f.status)) throw new OpError('لا يمكن حذف إيداع في مرحلة «إجراءات البنك» — غيّر حالته أولاً');
      await t.prepare('DELETE FROM ag_failed_deposits WHERE id = ?').run(id);
      return { success: true };
    });
  },
  async expenseRename(db, op, id, name) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT 1 AS ok FROM ag_expense_accounts WHERE LOWER(TRIM(name)) = LOWER(?) AND id <> ?').get(name, id)) throw new OpError('يوجد نوع مصروف بنفس الاسم');
      const r = await t.prepare('UPDATE ag_expense_accounts SET name = ? WHERE id = ?').run(name, id);
      if (!r.changes) throw new OpError('نوع المصروف غير موجود', 404);
      return { success: true, id };
    });
  },
  async agentDelete(db, op, id) {
    return tx(db, async (t) => {
      if (!await t.prepare("SELECT 1 AS ok FROM ag_users WHERE id = ? AND role = 'agent'").get(id)) throw new OpError('حساب المندوب غير موجود', 404);
      const acc = 'AGT_' + id;
      if (await t.prepare('SELECT 1 AS ok FROM ag_transactions WHERE agent_id = ? OR from_agent_id = ? OR to_agent_id = ? OR executed_by = ?').get(id, id, id, id)
        || await t.prepare('SELECT 1 AS ok FROM ag_ledger WHERE account_id = ?').get(acc)
        || await t.prepare('SELECT 1 AS ok FROM ag_failed_deposits WHERE agent_id = ?').get(id)) {
        throw new OpError('لا يمكن حذف مندوب له عمليات مسجّلة — أوقف الحساب بدلاً من ذلك ليبقى سجله');
      }
      const b = await t.prepare('SELECT balance FROM ag_balances WHERE account_id = ?').get(acc);
      if (b && Math.abs(Number(b.balance) || 0) >= 0.01) throw new OpError('لا يمكن حذف مندوب رصيده غير صفري — أوقف الحساب بدلاً من ذلك');
      for (const d of await t.prepare('SELECT assigned_agents FROM ag_debtors').all()) {
        if (parseJsonArr(d.assigned_agents).includes(id)) throw new OpError('المندوب مُعيَّن لعملاء مدينين — أزل التعيين أولاً أو أوقف الحساب');
      }
      for (const l of await t.prepare('SELECT id, allowed_users FROM ag_user_limits').all()) {
        const list = csv(l.allowed_users);
        if (list.includes(id)) await t.prepare('UPDATE ag_user_limits SET allowed_users = ? WHERE id = ?').run(setCsv(list.filter((x) => x !== id)), l.id);
      }
      await t.prepare('DELETE FROM ag_user_limits WHERE id = ?').run(id);
      await t.prepare('DELETE FROM ag_balances WHERE account_id = ?').run(acc);
      await t.prepare('DELETE FROM agent_links WHERE agent_id = ?').run(id);
      await t.prepare('DELETE FROM ag_users WHERE id = ?').run(id);
      return { success: true };
    });
  },
  async agentPassword(db, op, id) {
    if (!await db.prepare("SELECT 1 AS ok FROM ag_users WHERE id = ? AND role = 'agent'").get(id)) throw new OpError('حساب المندوب غير موجود', 404);
    return { success: true, demo: true };
  },
  async close(db, op, date) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT 1 AS ok FROM ag_daily_closings WHERE date = ?').get(date)) throw new OpError(`فشل الإقفال اليومي: تم إقفال هذا اليوم مسبقاً: ${date}`);
      const bals = await t.prepare('SELECT account_id, balance FROM ag_balances').all();
      await t.prepare('INSERT INTO ag_daily_closings (id, date, closing_data, created_at) VALUES (?, ?, ?, ?)')
        .run(uid(), date, JSON.stringify(Object.fromEntries(bals.map((b) => [b.account_id, r2(b.balance)]))), nowIso());
      return { success: true, date, message: 'تم الإقفال اليومي بنجاح' };
    });
  },
};

// ───────── الوضع الحي ─────────
const LIVE_SQL = {
  agentSave: 'SELECT ag_md_agent_save(?, ?::uuid, ?::jsonb) AS r',
  bankSave: 'SELECT ag_md_bank_save(?, ?::uuid, ?::jsonb) AS r',
  companySave: 'SELECT ag_md_company_save(?, ?::uuid, ?) AS r',
  debtorSave: 'SELECT ag_md_debtor_save(?, ?::uuid, ?::jsonb) AS r',
  expenseCreate: 'SELECT ag_md_expense_create(?, ?) AS r',
  remove: 'SELECT ag_md_delete(?, ?, ?::uuid) AS r',
  journal: 'SELECT ag_md_journal(?, ?::jsonb) AS r',
  close: 'SELECT ag_md_daily_close(?, ?::date) AS r',
  notify: 'SELECT ag_md_notify(?, ?, ?, ?, ?::jsonb) AS r',
  fdSave: 'SELECT ag_md_fd_save(?, ?::uuid, ?::jsonb) AS r',
  fdDelete: 'SELECT ag_md_fd_delete(?, ?::uuid) AS r',
  expenseRename: 'SELECT ag_md_expense_rename(?, ?::uuid, ?) AS r',
  agentDelete: 'SELECT ag_md_agent_delete(?, ?::uuid) AS r',
  agentPassword: 'SELECT ag_md_agent_password(?, ?::uuid, ?) AS r',
};
const BATCH2_OPS = ['notify', 'fdSave', 'fdDelete', 'expenseRename', 'agentDelete', 'agentPassword'];
const ADMIN_ONLY = { agentDelete: 'حذف حساب مندوب', agentPassword: 'تغيير كلمة مرور مندوب' };
let b2Cached = null;
async function batch2Ready(db) {
  if (b2Cached) return true;
  const f = await db.prepare("SELECT to_regprocedure('ag_md_notify(integer,text,text,text,jsonb)') IS NOT NULL AS ok").get();
  b2Cached = !!(f && (f.ok === true || f.ok === 't'));
  return b2Cached;
}
async function live(db, op, params) {
  try {
    const row = await db.prepare(LIVE_SQL[op]).get(...params);
    const r = row ? row.r : null;
    return typeof r === 'string' ? JSON.parse(r) : r || { success: true };
  } catch (e) {
    if (e && e.code === 'P0001') throw new OpError(String(e.message));
    if (e && e.code === '42501') throw new OpError(String(e.message), 403);
    if (e && (e.code === '22P02' || e.code === '22007' || e.code === '22008')) throw new OpError('بيانات غير صالحة');
    if (e && e.code === '23505') throw new OpError('القيمة مستخدمة مسبقاً (رقم حساب أو اسم دخول مكرر)');
    throw e;
  }
}
const liveId = (v) => { if (v != null && !UUID_RE.test(String(v))) throw new OpError('معرّف غير صالح'); return v == null ? null : String(v); };

/** نقطة الدخول الوحيدة للكتابة. op: agentSave|bankSave|companySave|debtorSave|expenseCreate|remove|journal|close
    |notify|fdSave|fdDelete|expenseRename|agentDelete|agentPassword (الدفعة الثانية) */
async function run(db, adminId, op, args) {
  const m = await mode(db);
  if (m === 'off') throw new OpError('إدارة البيانات الأساسية غير مفعّلة بعد على قاعدة البيانات', 503);
  const operator = await OPS.operatorOf(db, adminId);
  if (!operator) throw new OpError('حسابك غير مربوط بحساب إدارة في نظام المناديب. اطلب من المالك ربطه من «مشغّلو العمليات».', 403);
  if (!operator.valid) throw new OpError('حساب الإدارة المربوط غير نشط أو ليس بصلاحية إدارة في نظام المناديب', 403);
  if (op === 'close') {
    if (operator.role !== 'admin') throw new OpError('الإقفال اليومي مسموح لحساب «مدير النظام» فقط', 403);
    if (!AG.isDate(args.date) || args.date > AG.today()) throw new OpError('لا يمكن إقفال يوم لم ينتهِ بعد');
  }
  if (ADMIN_ONLY[op] && operator.role !== 'admin') throw new OpError(`«${ADMIN_ONLY[op]}» مسموح لحساب «مدير النظام» فقط كما في التطبيق القديم`, 403);
  if (m === 'live' && BATCH2_OPS.includes(op) && !await batch2Ready(db)) throw new OpError('هذه الوظيفة غير مفعّلة بعد على قاعدة البيانات', 503);
  let result;
  if (m === 'live') {
    const id = liveId(args.id);
    const p = {
      agentSave: () => [adminId, id, JSON.stringify(args.data)],
      bankSave: () => { if (args.data.company_id) liveId(args.data.company_id); return [adminId, id, JSON.stringify(args.data)]; },
      companySave: () => [adminId, id, args.name],
      debtorSave: () => [adminId, id, JSON.stringify(args.data)],
      expenseCreate: () => [adminId, args.name],
      remove: () => [adminId, args.kind, id],
      journal: () => [adminId, JSON.stringify(args.data)],
      close: () => [adminId, args.date],
      notify: () => { if (args.data.target !== 'all') args.data.target.forEach(liveId); return [adminId, args.data.title, args.data.body, args.data.type, JSON.stringify(args.data.target)]; },
      fdSave: () => { liveId(args.data.agent_id); liveId(args.data.bank_account_id); return [adminId, id, JSON.stringify(args.data)]; },
      fdDelete: () => [adminId, id],
      expenseRename: () => [adminId, id, args.name],
      agentDelete: () => [adminId, id],
      agentPassword: () => [adminId, id, args.password],
    }[op]();
    if (op === 'agentSave') { [...args.data.allowed_companies, ...args.data.allowed_banks, ...args.data.allowed_users].forEach(liveId); }
    if (op === 'debtorSave') args.data.assigned_agents.forEach(liveId);
    result = await live(db, op, p);
  } else {
    const o = operator.ag_user_id;
    result = op === 'agentSave' ? await demo.agentSave(db, o, adminId, args.id, args.data)
      : op === 'bankSave' ? await demo.bankSave(db, o, args.id, args.data)
        : op === 'companySave' ? await demo.companySave(db, o, args.id, args.name)
          : op === 'debtorSave' ? await demo.debtorSave(db, o, args.id, args.data)
            : op === 'expenseCreate' ? await demo.expenseCreate(db, o, args.name)
              : op === 'remove' ? await demo.remove(db, o, args.kind, args.id)
                : op === 'journal' ? await demo.journal(db, o, args.data)
                  : op === 'notify' ? await demo.notify(db, o, args.data)
                    : op === 'fdSave' ? await demo.fdSave(db, o, args.id, args.data)
                      : op === 'fdDelete' ? await demo.fdDelete(db, o, args.id)
                        : op === 'expenseRename' ? await demo.expenseRename(db, o, args.id, args.name)
                          : op === 'agentDelete' ? await demo.agentDelete(db, o, args.id)
                            : op === 'agentPassword' ? await demo.agentPassword(db, o, args.id)
                              : await demo.close(db, o, args.date);
  }
  return { mode: m, operator, result };
}

module.exports = { mode, resetMode, cleanNotify, cleanFd, cleanPassword, snapshot, chart, closings, journals, run, cleanAgent, cleanBank, cleanDebtor, cleanJournal, SYSTEM_ACCOUNTS, GROUP_LABEL };
