'use strict';
/* الإقفال السنوي لنظام المناديب مع أرشيف محلي.
   1) معاينة: ما سيُؤرشف ويُحذف والأرصدة التي ستُصفَّر (أرقام مجمّعة).
   2) أرشيف: ملف JSON مضغوط (gzip) بكل بيانات السنة يُنزَّل لجهاز المدير فقط، ولا يُحفظ في الخادم؛
      تُسجَّل بصمته (SHA-256) وبصمة البيانات وقت التنزيل.
   3) إقفال: لا يُنفَّذ إلا بأرشيف مسجّل لم تتغير بعده البيانات، وبعد أن يثبت المدير أن الملف عنده (يطابق البصمة).
   الوضع الحي: دوال hudhaifa_hr.ag_yc_* (docs/migrations/2027-01-agents-favorites-yearclose.sql).
   الوضع التجريبي: نفس القواعد على جداول ag_* المحلية. */
const zlib = require('zlib');
const crypto = require('crypto');
const { tx } = require('../db');
const AG = require('./agents');
const OPS = require('./agent-ops');
const MD = require('./agent-master');

const { OpError } = OPS;
const FORMAT = 'hudhaifa-agents-archive';
const PAGE = 2000;
// أجزاء الأرشيف: بيانات السنة ثم لقطة البيانات الأساسية والأرصدة قبل الإقفال
const YEAR_PARTS = ['transactions', 'ledger', 'failed_deposits', 'transfer_requests', 'notifications', 'audit_logs', 'daily_closings'];
const SNAPSHOT_PARTS = ['balances', 'companies', 'bank_accounts', 'debtors', 'users', 'expense_accounts', 'accounts'];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function cleanYear(v) {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2020 || y > 2100) throw new OpError('السنة غير صالحة');
  if (`${y + 1}-01-01` > AG.today()) throw new OpError('لا يمكن إقفال سنة لم تنتهِ بعد');
  return y;
}

async function guard(db, adminId) {
  const m = await MD.mode(db);
  if (m === 'off') throw new OpError('الإقفال السنوي غير مفعّل بعد على قاعدة البيانات', 503);
  const operator = await OPS.operatorOf(db, adminId);
  if (!operator) throw new OpError('حسابك غير مربوط بحساب إدارة في نظام المناديب. فعّله من «إدارة المناديب» أولاً.', 403);
  if (!operator.valid || operator.role !== 'admin') throw new OpError('الإقفال السنوي مسموح لحساب «مدير النظام» فقط كما في التطبيق القديم', 403);
  if (m === 'live') {
    const f = await db.prepare("SELECT to_regprocedure('ag_yc_close(integer,integer,text,text,jsonb)') IS NOT NULL AS ok").get();
    if (!(f && (f.ok === true || f.ok === 't'))) throw new OpError('الإقفال السنوي غير مفعّل بعد على قاعدة البيانات', 503);
  }
  return { mode: m, operator };
}

async function live(db, sql, params) {
  try {
    const row = await db.prepare(sql).get(...params);
    const r = row ? row.r : null;
    return typeof r === 'string' ? JSON.parse(r) : r;
  } catch (e) {
    if (e && e.code === 'P0001') throw new OpError(String(e.message));
    if (e && e.code === '42501') throw new OpError(String(e.message), 403);
    throw e;
  }
}

// ───────── الوضع التجريبي ─────────
const demo = {
  end: (year) => `${year + 1}-01-01`,
  async fingerprint(db, end) {
    const q = (sql, ...p) => db.prepare(sql).get(...p);
    const parts = await Promise.all([
      q('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s FROM ag_transactions WHERE date < ?', end),
      q('SELECT COUNT(*) AS n, COALESCE(SUM(debit - credit), 0) AS s FROM ag_ledger WHERE date < ?', end),
      q('SELECT COUNT(*) AS n FROM ag_failed_deposits WHERE date < ?', end),
      q('SELECT COUNT(*) AS n FROM ag_transfer_requests WHERE created_at < ?', end),
      q('SELECT COUNT(*) AS n FROM ag_demo_notifications WHERE created_at < ?', end),
      q('SELECT COUNT(*) AS n FROM ag_daily_closings WHERE date < ?', end),
      q('SELECT COUNT(*) AS n, COALESCE(SUM(balance), 0) AS s FROM ag_balances'),
      q('SELECT COALESCE(SUM(debt_amount), 0) AS s FROM ag_debtors'),
    ]);
    return crypto.createHash('md5').update(JSON.stringify(parts.map((p) => [Number(p.n || 0), r2(p.s)]))).digest('hex');
  },
  async preview(db, year) {
    const end = demo.end(year);
    const q = (sql, ...p) => db.prepare(sql).get(...p);
    const [t, tk, fdc, fdo, l, tr, trp, nt, dc, pend, debts, bals, after, closedRow] = await Promise.all([
      q('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s, MIN(date) AS d FROM ag_transactions WHERE date < ?', end),
      q('SELECT COUNT(*) AS n FROM ag_transactions WHERE date >= ?', end),
      q("SELECT COUNT(*) AS n FROM ag_failed_deposits WHERE date < ? AND status IN ('refunded', 'rejected')", end),
      q("SELECT COUNT(*) AS n FROM ag_failed_deposits WHERE date < ? AND status NOT IN ('refunded', 'rejected')", end),
      q('SELECT COUNT(*) AS n FROM ag_ledger WHERE date < ?', end),
      q("SELECT COUNT(*) AS n FROM ag_transfer_requests WHERE created_at < ? AND status <> 'pending'", end),
      q("SELECT COUNT(*) AS n FROM ag_transfer_requests WHERE created_at < ? AND status = 'pending'", end),
      q('SELECT COUNT(*) AS n FROM ag_demo_notifications WHERE created_at < ?', end),
      q('SELECT COUNT(*) AS n FROM ag_daily_closings WHERE date < ?', end),
      q("SELECT COUNT(*) AS n FROM ag_transactions WHERE date < ? AND approval_status = 'pending'", end),
      q('SELECT COUNT(*) AS n, COALESCE(SUM(debt_amount), 0) AS s FROM ag_debtors WHERE debt_amount IS NOT NULL AND (debt_amount >= 0.01 OR debt_amount <= -0.01)'),
      db.prepare('SELECT account_id, balance FROM ag_balances').all(),
      db.prepare('SELECT account_id, SUM(debit - credit) AS net FROM ag_ledger WHERE date >= ? GROUP BY account_id').all(end),
      q('SELECT 1 AS x FROM ag_year_archives WHERE year = ? AND closed_at IS NOT NULL', year),
    ]);
    const net = Object.fromEntries(after.map((a) => [a.account_id, Number(a.net) || 0]));
    const byType = {}; let nonzero = 0; let changed = 0;
    for (const b of bals) {
      const v = Number(b.balance) || 0;
      if (Math.abs(v) >= 0.01) { nonzero++; const k = String(b.account_id).split('_')[0]; byType[k] = byType[k] || { n: 0, total: 0 }; byType[k].n++; byType[k].total = r2(byType[k].total + v); }
      if (Math.abs(v - (net[b.account_id] || 0)) >= 0.01) changed++;
    }
    return {
      year, period_end: `${year}-12-31`, transactions: Number(t.n), transactions_total: r2(t.s), transactions_kept: Number(tk.n), first_date: t.d || null,
      ledger: Number(l.n), failed_closed: Number(fdc.n), failed_open_kept: Number(fdo.n), transfers: Number(tr.n), transfers_pending_kept: Number(trp.n),
      pending_approvals: Number(pend.n), notifications: Number(nt.n), audit_logs: 0, daily_closings: Number(dc.n),
      balances_nonzero: nonzero, balances_changed: changed, balances_by_type: byType,
      debtors_nonzero: Number(debts.n), debts_total: r2(debts.s), banks_opening_nonzero: 0, banks_opening_total: 0,
      fingerprint: await demo.fingerprint(db, end), already_closed: !!closedRow,
    };
  },
  async part(db, year, part, offset, limit) {
    const end = demo.end(year);
    const sql = {
      transactions: 'SELECT * FROM ag_transactions WHERE date < ? ORDER BY date, created_at, id',
      ledger: 'SELECT * FROM ag_ledger WHERE date < ? ORDER BY date, created_at, id',
      failed_deposits: 'SELECT * FROM ag_failed_deposits WHERE date < ? ORDER BY date, id',
      transfer_requests: 'SELECT * FROM ag_transfer_requests WHERE created_at < ? ORDER BY created_at, id',
      notifications: 'SELECT id, title, body, type, target, created_at FROM ag_demo_notifications WHERE created_at < ? ORDER BY created_at, id',
      audit_logs: null,
      daily_closings: 'SELECT * FROM ag_daily_closings WHERE date < ? ORDER BY date, id',
      balances: 'SELECT account_id, balance, last_updated FROM ag_balances ORDER BY account_id',
      companies: 'SELECT id, name, account_number FROM ag_companies ORDER BY name',
      bank_accounts: 'SELECT id, name, account_number, internal_account_number, company_id, financial_ceiling FROM ag_bank_accounts ORDER BY name',
      debtors: 'SELECT id, name, debt_amount, region, assigned_agents FROM ag_debtors ORDER BY name',
      users: 'SELECT id, username, display_name, role, account_number FROM ag_users ORDER BY display_name',
      expense_accounts: 'SELECT id, name, code FROM ag_expense_accounts ORDER BY code',
      accounts: null,
    }[part];
    if (!sql) return [];
    const withYear = YEAR_PARTS.includes(part);
    return db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...(withYear ? [end] : []), limit, offset);
  },
  async close(db, year, a, options) {
    const end = demo.end(year);
    return tx(db, async (t) => {
      const q = (sql, ...p) => t.prepare(sql).get(...p);
      const n = async (sql, ...p) => Number((await q(sql, ...p)).n);
      if (await n("SELECT COUNT(*) AS n FROM ag_transactions WHERE date < ? AND approval_status = 'pending'", end)) throw new OpError('توجد عمليات بانتظار الموافقة في السنة — اعتمدها أو ارفضها أولاً');
      const r = { success: true, year,
        transactions: await n('SELECT COUNT(*) AS n FROM ag_transactions WHERE date < ?', end),
        ledger: await n('SELECT COUNT(*) AS n FROM ag_ledger WHERE date < ? OR reference_id IN (SELECT id FROM ag_transactions WHERE date < ?)', end, end),
        failed_deposits: await n("SELECT COUNT(*) AS n FROM ag_failed_deposits WHERE date < ? AND status IN ('refunded', 'rejected')", end),
        transfer_requests: await n("SELECT COUNT(*) AS n FROM ag_transfer_requests WHERE created_at < ? AND status <> 'pending'", end),
        notifications: await n('SELECT COUNT(*) AS n FROM ag_demo_notifications WHERE created_at < ?', end),
        audit_logs: 0,
        daily_closings: await n('SELECT COUNT(*) AS n FROM ag_daily_closings WHERE date < ?', end),
      };
      await t.prepare('DELETE FROM ag_ledger WHERE date < ? OR reference_id IN (SELECT id FROM ag_transactions WHERE date < ?)').run(end, end);
      await t.prepare('DELETE FROM ag_transactions WHERE date < ?').run(end);
      await t.prepare("DELETE FROM ag_failed_deposits WHERE date < ? AND status IN ('refunded', 'rejected')").run(end);
      await t.prepare("DELETE FROM ag_transfer_requests WHERE created_at < ? AND status <> 'pending'").run(end);
      await t.prepare('DELETE FROM ag_demo_notifications WHERE created_at < ?').run(end);
      await t.prepare('DELETE FROM ag_daily_closings WHERE date < ?').run(end);
      const after = await t.prepare('SELECT account_id, SUM(debit - credit) AS net FROM ag_ledger GROUP BY account_id').all();
      const net = Object.fromEntries(after.map((x) => [x.account_id, r2(x.net)]));
      const bals = await t.prepare('SELECT account_id, balance FROM ag_balances').all();
      let reset = 0; const now = new Date().toISOString();
      for (const b of bals) {
        const v = net[b.account_id] || 0;
        if (Math.abs((Number(b.balance) || 0) - v) >= 0.005) { await t.prepare('UPDATE ag_balances SET balance = ?, last_updated = ? WHERE account_id = ?').run(v, now, b.account_id); reset++; }
        delete net[b.account_id];
      }
      for (const [acc, v] of Object.entries(net)) await t.prepare('INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, ?, ?)').run(acc, v, now);
      r.balances_reset = reset;
      r.debtors_zeroed = 0; r.banks_opening_zeroed = 0;
      if (options.zero_debts) {
        r.debtors_zeroed = await n('SELECT COUNT(*) AS n FROM ag_debtors WHERE debt_amount >= 0.01 OR debt_amount <= -0.01');
        await t.prepare('UPDATE ag_debtors SET debt_amount = 0 WHERE debt_amount >= 0.01 OR debt_amount <= -0.01').run();
      }
      r.archive_sha256 = a.sha256;
      await t.prepare('UPDATE ag_year_archives SET closed_at = ?, close_result = ? WHERE id = ?').run(now, JSON.stringify(r), a.id);
      return r;
    });
  },
};

// ───────── الواجهة العامة ─────────
async function preview(db, adminId, yearIn) {
  const year = cleanYear(yearIn);
  const g = await guard(db, adminId);
  const p = g.mode === 'live' ? await live(db, 'SELECT ag_yc_preview(?, ?) AS r', [adminId, year]) : await demo.preview(db, year);
  const archives = await db.prepare('SELECT id, sha256, bytes, created_at, closed_at, close_result FROM ag_year_archives WHERE year = ? ORDER BY created_at DESC LIMIT 5').all(year);
  return { mode: g.mode, operator: g.operator.name, preview: p, archives: archives.map((x) => ({ ...x, close_result: x.close_result ? JSON.parse(x.close_result) : null })) };
}

/** يبني ملف الأرشيف (لا يُحفظ في الخادم) ويسجّل بصمته */
async function buildArchive(db, adminId, yearIn, by) {
  const year = cleanYear(yearIn);
  const g = await guard(db, adminId);
  const pv = g.mode === 'live' ? await live(db, 'SELECT ag_yc_preview(?, ?) AS r', [adminId, year]) : await demo.preview(db, year);
  if (pv.already_closed) throw new OpError(`سنة ${year} مُقفلة من قبل`);
  const tables = {}; const counts = {};
  for (const part of [...YEAR_PARTS, ...SNAPSHOT_PARTS]) {
    const rows = [];
    for (let off = 0; ; off += PAGE) {
      const page = g.mode === 'live' ? await live(db, 'SELECT ag_yc_export(?, ?, ?, ?, ?) AS r', [adminId, year, part, off, PAGE]) : await demo.part(db, year, part, off, PAGE);
      rows.push(...(page || []));
      if (!page || page.length < PAGE) break;
    }
    tables[part] = rows; counts[part] = rows.length;
  }
  const createdAt = new Date().toISOString();
  const doc = {
    format: FORMAT, version: 1, year, period: { from: `${year}-01-01`, to: `${year}-12-31` },
    created_at: createdAt, created_by: by || null, mode: g.mode, fingerprint: pv.fingerprint,
    summary: pv, counts, tables,
  };
  const buf = zlib.gzipSync(Buffer.from(JSON.stringify(doc), 'utf8'), { level: 9 });
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const id = crypto.randomUUID();
  if (g.mode === 'live') {
    await live(db, 'SELECT ag_yc_register(?, ?, ?, ?, ?, ?, ?::jsonb) AS r', [adminId, year, id, sha, buf.length, pv.fingerprint, JSON.stringify(counts)]);
  } else {
    if (pv.fingerprint !== await demo.fingerprint(db, demo.end(year))) throw new OpError('تغيّرت البيانات أثناء التنزيل — نزّل النسخة الاحتياطية مرة أخرى');
    await db.prepare('INSERT INTO ag_year_archives (id, year, sha256, bytes, fingerprint, counts, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, year, sha, buf.length, pv.fingerprint, JSON.stringify(counts), adminId, createdAt);
  }
  const stamp = createdAt.slice(0, 16).replace(/[-:T]/g, '');
  return { id, sha256: sha, bytes: buf.length, counts, buf, filename: `agents-archive-${year}-${stamp}.json.gz`, mode: g.mode };
}

async function close(db, adminId, yearIn, body) {
  const year = cleanYear(yearIn);
  const archiveId = String((body && body.archive_id) || '');
  const sha = String((body && body.sha256) || '').toLowerCase();
  if (!/^[A-Za-z0-9-]{1,64}$/.test(archiveId) || !/^[0-9a-f]{64}$/.test(sha)) throw new OpError('حدّد ملف النسخة الاحتياطية وتحقق منه أولاً');
  if (!body || String(body.confirm || '').trim() !== `إقفال ${year}`) throw new OpError(`اكتب «إقفال ${year}» للتأكيد`);
  const options = { zero_debts: !!(body.options && body.options.zero_debts), zero_bank_opening: !!(body.options && body.options.zero_bank_opening) };
  const g = await guard(db, adminId);
  let result;
  if (g.mode === 'live') {
    result = await live(db, 'SELECT ag_yc_close(?, ?, ?, ?, ?::jsonb) AS r', [adminId, year, archiveId, sha, JSON.stringify(options)]);
  } else {
    const a = await db.prepare('SELECT * FROM ag_year_archives WHERE id = ?').get(archiveId);
    if (!a || Number(a.year) !== year || a.sha256 !== sha) throw new OpError('النسخة الاحتياطية غير مطابقة — نزّلها وتحقق من الملف أولاً');
    if (a.closed_at) throw new OpError('نُفّذ هذا الإقفال من قبل');
    if (Date.parse(a.created_at) < Date.now() - 24 * 3600000) throw new OpError('النسخة الاحتياطية أقدم من 24 ساعة — نزّل نسخة جديدة');
    if (a.fingerprint !== await demo.fingerprint(db, demo.end(year))) throw new OpError('تغيّرت بيانات السنة بعد تنزيل النسخة الاحتياطية — نزّل نسخة جديدة ثم أعد المحاولة');
    result = await demo.close(db, year, a, options);
  }
  return { mode: g.mode, operator: g.operator.name, options, result };
}

module.exports = { preview, buildArchive, close, cleanYear, FORMAT, YEAR_PARTS, SNAPSHOT_PARTS };
