'use strict';
/* إدارة المناديب — كشوف الشركات والحسابات البنكية وتوزيع العهدة على الشركات (قراءة فقط).
   • كشف الشركة: قيود دفتر الأستاذ لحساب COMP_<id> برصيد افتتاحي قبل بداية الفترة (مثل كشف المندوب).
   • كشف الحساب البنكي: الإيداعات والسحوبات الفعّالة على الحساب (نفس منطق التطبيق القديم).
   • العهدة لكل شركة: لكل مندوب = تحصيلات الشركة + السحوبات من بنوكها − الإيداعات في بنوكها (نفس get_company_balances). */
const AG = require('./agents');

const { r2, truthy } = AG;
const LIVE = "(t.approval_status IS NULL OR t.approval_status = 'approved') AND (t.is_reversed IS NULL OR NOT t.is_reversed) AND t.reverses_id IS NULL";
const MAX = 5000;

async function company(db, id, from, to) {
  const c = await db.prepare('SELECT id, name, account_number FROM ag_companies WHERE id = ?').get(id);
  if (!c) return null;
  const acc = 'COMP_' + id;
  const [open, rows, names] = await Promise.all([
    db.prepare('SELECT COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0) AS b FROM ag_ledger WHERE account_id = ? AND date < ?').get(acc, from),
    db.prepare(`SELECT l.id, l.voucher_number, l.date, l.debit, l.credit, l.description, l.created_at,
        t.type, t.time, t.agent_id, t.customer_name, t.bank_account_id, t.is_reversed, t.reverses_id
      FROM ag_ledger l LEFT JOIN ag_transactions t ON t.id = l.reference_id
      WHERE l.account_id = ? AND l.date >= ? AND l.date <= ? ORDER BY l.date, l.created_at, l.id LIMIT ${MAX}`).all(acc, from, to),
    AG.nameMaps(db),
  ]);
  let bal = r2(open.b), debit = 0, credit = 0;
  const items = rows.map((r) => {
    debit += Number(r.debit) || 0; credit += Number(r.credit) || 0;
    bal = r2(bal + (Number(r.debit) || 0) - (Number(r.credit) || 0));
    return { id: r.id, voucher_number: r.voucher_number, date: r.date, time: r.time ? String(r.time).slice(0, 5) : '', description: r.description,
      debit: r2(r.debit), credit: r2(r.credit), balance: bal, type_label: AG.TYPE_LABEL[r.type] || r.type || 'قيد', is_reversed: truthy(r.is_reversed),
      agent_name: names.users[r.agent_id] || null, customer_name: r.customer_name || null, bank_name: names.banks[r.bank_account_id] || null };
  });
  return { kind: 'company', entity: { id: c.id, name: c.name, account_number: c.account_number || null }, from, to,
    opening: r2(open.b), debit: r2(debit), credit: r2(credit), closing: bal, items, truncated: rows.length >= MAX };
}

async function bank(db, id, from, to) {
  const b = await db.prepare('SELECT id, name, account_number, company_id FROM ag_bank_accounts WHERE id = ?').get(id);
  if (!b) return null;
  const cond = `t.bank_account_id = ? AND t.type IN ('deposit', 'bank_withdrawal') AND ${LIVE}`;
  const [open, rows, names] = await Promise.all([
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN t.type = 'deposit' THEN t.amount ELSE -t.amount END), 0) AS b FROM ag_transactions t WHERE ${cond} AND t.date < ?`).get(id, from),
    db.prepare(`SELECT t.id, t.date, t.time, t.type, t.amount, t.agent_id, t.details, t.created_at FROM ag_transactions t
      WHERE ${cond} AND t.date >= ? AND t.date <= ? ORDER BY t.date, t.time, t.created_at, t.id LIMIT ${MAX}`).all(id, from, to),
    AG.nameMaps(db),
  ]);
  let bal = r2(open.b), dep = 0, wd = 0;
  const items = rows.map((r) => {
    const a = r2(r.amount); const isDep = r.type === 'deposit';
    if (isDep) dep += a; else wd += a;
    bal = r2(bal + (isDep ? a : -a));
    return { id: r.id, date: r.date, time: r.time ? String(r.time).slice(0, 5) : '', type_label: AG.TYPE_LABEL[r.type] || r.type,
      deposit: isDep ? a : 0, withdrawal: isDep ? 0 : a, balance: bal, agent_name: names.users[r.agent_id] || null, details: r.details || null };
  });
  return { kind: 'bank', entity: { id: b.id, name: b.name, account_number: b.account_number || null, company_name: names.companies[b.company_id] || null },
    from, to, opening: r2(open.b), debit: r2(dep), credit: r2(wd), closing: bal, items, truncated: rows.length >= MAX };
}

/** توزيع عهدة المناديب على الشركات حتى تاريخ معيّن */
async function custody(db, upTo) {
  const [rows, comps, names] = await Promise.all([
    db.prepare(`SELECT COALESCE(t.company_id, b.company_id) AS company_id, t.agent_id,
        COALESCE(SUM(CASE WHEN t.type = 'collection' AND t.company_id IS NOT NULL THEN t.amount ELSE 0 END), 0) AS collections,
        COALESCE(SUM(CASE WHEN t.type = 'bank_withdrawal' THEN t.amount ELSE 0 END), 0) AS withdrawals,
        COALESCE(SUM(CASE WHEN t.type = 'deposit' THEN t.amount ELSE 0 END), 0) AS deposits
      FROM ag_transactions t LEFT JOIN ag_bank_accounts b ON b.id = t.bank_account_id
      WHERE ${LIVE} AND t.date <= ? AND ((t.type = 'collection' AND t.company_id IS NOT NULL) OR (t.type IN ('deposit', 'bank_withdrawal') AND b.company_id IS NOT NULL))
      GROUP BY COALESCE(t.company_id, b.company_id), t.agent_id`).all(upTo),
    db.prepare("SELECT c.id, c.name, bl.balance FROM ag_companies c LEFT JOIN ag_balances bl ON bl.account_id = 'COMP_' || c.id ORDER BY c.name").all(),
    AG.nameMaps(db),
  ]);
  const by = {};
  for (const r of rows) {
    const k = r.company_id;
    (by[k] = by[k] || []).push({ agent_id: r.agent_id, agent_name: names.users[r.agent_id] || 'غير معروف',
      collections: r2(r.collections), withdrawals: r2(r.withdrawals), deposits: r2(r.deposits), net: r2(Number(r.collections) + Number(r.withdrawals) - Number(r.deposits)) });
  }
  const companies = comps.map((c) => {
    const agents = (by[c.id] || []).filter((a) => a.collections || a.withdrawals || a.deposits).sort((a, b) => b.net - a.net);
    const sum = (f) => r2(agents.reduce((s, a) => s + a[f], 0));
    return { id: c.id, name: c.name, ledger_balance: r2(c.balance), collections: sum('collections'), withdrawals: sum('withdrawals'), deposits: sum('deposits'), net: sum('net'), agents };
  });
  return { date: upTo, companies, total: r2(companies.reduce((s, c) => s + c.net, 0)) };
}

module.exports = { company, bank, custody };
