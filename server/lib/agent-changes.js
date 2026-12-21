'use strict';
/* إدارة المناديب — المرحلة التكميلية: إلغاء العمليات وتعديلها، وتسجيل الإدارة عملية نيابة عن مندوب.
   • الإلغاء = قيد عكسي (لا حذف)، ويعود مبلغ تحصيل المدين إلى دينه، ويُشعَر مستلم التسليم.
   • التعديل = إلغاء العملية الأصلية + تسجيل عملية جديدة بنفس الأطراف والقيم الجديدة.
   • المندوب: عملياته التي سجّلها بنفسه في اليوم نفسه. الإدارة: أي عملية من الأنواع الستة في يوم غير مُقفل.
   • لا تعديل أو إلغاء في يوم مُقفل، ولا لتسليم ناتج عن قبول طلب عهدة.
   الوضع الحي: دوال hudhaifa_hr.ag_ag_cancel/ag_ag_edit/ag_op_tx/ag_op_edit. التجريبي: نفس القواعد على جداول ag_*. */
const crypto = require('crypto');
const { tx } = require('../db');
const AG = require('./agents');
const AP = require('./agent-portal');
const OPS = require('./agent-ops');

const { OpError } = OPS;
const CHANGEABLE = AP.TYPES;

let cached = null; let cachedAt = 0;
async function mode(db) {
  if (cached && (cached !== 'off' || Date.now() - cachedAt < 60000)) return cached;
  let m = 'demo';
  if (db.dialect === 'pg') {
    const f = await db.prepare("SELECT to_regprocedure('ag_op_edit(integer,uuid,numeric,date,text,uuid)') IS NOT NULL AS ok").get();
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
function writable(m) { if (m === 'off') throw new OpError('تعديل العمليات وإلغاؤها غير مفعّل بعد على قاعدة البيانات', 503); }

async function lastClosed(db) {
  const r = await db.prepare('SELECT MAX(date) AS d FROM ag_daily_closings').get();
  return r && r.d ? String(r.d).slice(0, 10) : null;
}

/** هل يمكن تغيير العملية؟ (للعرض فقط — القرار النهائي في قاعدة البيانات) */
function changeable(x, closed, fromRequest) {
  if (!x || AG.truthy(x.is_reversed)) return false;
  if (x.approval_status && x.approval_status !== 'approved') return false;
  if (!CHANGEABLE.includes(x.type)) return false;
  if (closed && (String(x.date) <= closed || AG.today() <= closed)) return false;
  if (x.type === 'delivery' && fromRequest) return false;
  return true;
}

// ───────── محرك الوضع التجريبي ─────────
async function undo(t, exec, txId, notifyReceiver) {
  const x = await t.prepare('SELECT * FROM ag_transactions WHERE id = ?').get(txId);
  if (!x) throw new OpError('العملية غير موجودة', 404);
  if (AG.truthy(x.is_reversed)) throw new OpError('هذه العملية ملغاة أو معكوسة مسبقاً');
  if (x.approval_status && x.approval_status !== 'approved') throw new OpError(`لا يمكن تعديل أو إلغاء عملية غير معتمدة (الحالة: ${x.approval_status})`);
  if (!CHANGEABLE.includes(x.type)) throw new OpError('هذا النوع من العمليات لا يُعدّل ولا يُلغى من هنا');
  const closed = await lastClosed(t);
  if (closed && (String(x.date) <= closed || AG.today() <= closed)) throw new OpError(`لا يمكن تعديل أو إلغاء عملية في يوم مُقفل (آخر إقفال: ${closed})`);
  if (x.type === 'delivery' && await t.prepare('SELECT id FROM ag_transfer_requests WHERE id = ?').get(x.id)) {
    throw new OpError('هذا التسليم ناتج عن قبول طلب عهدة ولا يُعدّل أو يُلغى من هنا');
  }
  if (x.type === 'collection' && !x.company_id && !x.customer_id) {
    const m = await t.prepare('SELECT id FROM ag_debtors WHERE name = ?').all(x.customer_name);
    if (m.length !== 1) throw new OpError('تعذّر تحديد العميل المدين لهذه العملية بدقة — اعكسها من سجل العمليات وعدّل دين العميل يدوياً');
    x.customer_id = m[0].id;
  }
  const rows = await t.prepare('SELECT * FROM ag_ledger WHERE reference_id = ? ORDER BY created_at').all(x.id);
  const d = AG.today();
  await AP.post(t, rows.map((e) => ({ voucher: 'REV_' + x.id, date: d, account: e.account_id, debit: e.credit, credit: e.debit, description: 'عكس: ' + (e.description || '') })), x.id);
  await t.prepare('UPDATE ag_transactions SET is_reversed = ? WHERE id = ?').run(true, x.id);
  if (x.type === 'collection' && x.customer_id) {
    const deb = await t.prepare('SELECT debt_amount FROM ag_debtors WHERE id = ?').get(x.customer_id);
    if (deb) await t.prepare('UPDATE ag_debtors SET debt_amount = ? WHERE id = ?').run(AG.r2((Number(deb.debt_amount) || 0) + Number(x.amount)), x.customer_id);
  }
  if (notifyReceiver && x.type === 'delivery' && x.to_agent_id) {
    const u = await t.prepare('SELECT display_name, username FROM ag_users WHERE id = ?').get(x.agent_id);
    await AP.notify(t, x.to_agent_id, '↩️ أُلغي تسليم عهدة', `أُلغي تسليم العهدة من ${(u && (u.display_name || u.username)) || 'المندوب'} بمبلغ ${AP.fmt(x.amount)} بتاريخ ${x.date}، وعاد المبلغ إلى عهدته.`,
      'warning', { transaction_id: x.id, type: 'transfer_cancelled', amount: Number(x.amount) });
  }
  return x;
}

/** بيانات إعادة بناء العملية بالقيم الجديدة (نفس ag_tx_redo_data) */
function redoData(x, details, key) {
  const d = { key };
  if (x.type === 'collection') {
    if (x.customer_id) d.debtor_id = x.customer_id; else { d.company_id = x.company_id; d.customer_name = x.customer_name || null; }
  }
  if (x.type === 'deposit' || x.type === 'bank_withdrawal') d.bank_account_id = x.bank_account_id;
  if (x.type === 'delivery') d.to_user_id = x.to_agent_id;
  if (x.type === 'expense') d.expense_type = x.expense_type;
  if (x.type === 'external_handover') { d.destination = x.expense_type; d.party = details || x.details; } else d.details = details || x.details || null;
  return d;
}
async function nameOf(t, id, def) { const u = await t.prepare('SELECT display_name, username FROM ag_users WHERE id = ?').get(id); return (u && (u.display_name || u.username)) || def; }

async function ownToday(t, me, txId) {
  const x = await t.prepare('SELECT agent_id, executed_by, date FROM ag_transactions WHERE id = ?').get(txId);
  if (!x) throw new OpError('العملية غير موجودة', 404);
  if (x.agent_id !== me || x.executed_by !== me) throw new OpError('يمكنك تعديل أو إلغاء العمليات التي سجّلتها أنت فقط', 403);
  if (String(x.date) !== AG.today()) throw new OpError('يمكنك تعديل أو إلغاء عمليات اليوم فقط — تواصل مع الإدارة لما قبل ذلك');
}
async function dateAllowed(t, date, verb) {
  if (date > AG.today()) throw new OpError(verb === 'move' ? 'لا يمكن نقل العملية إلى تاريخ مستقبلي' : 'لا يمكن تسجيل عملية بتاريخ مستقبلي');
  const closed = await lastClosed(t);
  if (closed && date <= closed) throw new OpError(verb === 'move' ? `لا يمكن نقل العملية إلى يوم مُقفل (آخر إقفال: ${closed})` : `لا يمكن تسجيل عملية بتاريخ يوم مُقفل (آخر إقفال: ${closed})`);
}

const demo = {
  async agentCancel(db, link, txId) {
    return tx(db, async (t) => {
      await ownToday(t, link.agent_id, txId);
      const x = await undo(t, link.agent_id, txId, true);
      return { success: true, transaction_id: x.id, type: x.type, amount: AG.r2(x.amount) };
    });
  },
  async agentEdit(db, link, txId, { amount, details, key }) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT id FROM ag_transactions WHERE id = ?').get(key)) return { success: true, duplicate: true };
      await ownToday(t, link.agent_id, txId);
      const x = await undo(t, link.agent_id, txId, false);
      const r = await AP.build(t, { exec: link.agent_id, me: link.agent_id, name: link.name, date: AG.today(), enforce: true }, { type: x.type, amount, data: redoData(x, details, key) });
      return { ...r, replaced: x.id, old_amount: AG.r2(x.amount) };
    });
  },
  async adminTx(db, actor, { agent_id, type, amount, data, date }) {
    return tx(db, async (t) => {
      const a = await t.prepare('SELECT id, display_name, username, role, is_active FROM ag_users WHERE id = ?').get(agent_id);
      if (!a || a.role !== 'agent' || !AG.truthy(a.is_active)) throw new OpError('المندوب غير موجود أو غير نشط');
      await dateAllowed(t, date, 'new');
      const r = await AP.build(t, { exec: actor, me: a.id, name: a.display_name || a.username, date, enforce: false }, { type, amount, data });
      if (!r.duplicate) {
        await AP.notify(t, a.id, '📝 عملية مسجّلة باسمك', `${await nameOf(t, actor, 'الإدارة')} سجّل عملية ${AP.TYPE_LABEL(type)} بمبلغ ${AP.fmt(amount)} باسمك بتاريخ ${date}.`,
          'info', { transaction_id: r.transaction_id, type: 'admin_entry', amount });
      }
      return r;
    });
  },
  async adminEdit(db, actor, txId, { amount, date, details, key }) {
    return tx(db, async (t) => {
      if (await t.prepare('SELECT id FROM ag_transactions WHERE id = ?').get(key)) return { success: true, duplicate: true };
      const x = await undo(t, actor, txId, false);
      const d = date || String(x.date);
      await dateAllowed(t, d, 'move');
      const a = await t.prepare('SELECT display_name, username FROM ag_users WHERE id = ?').get(x.agent_id);
      const r = await AP.build(t, { exec: actor, me: x.agent_id, name: (a && (a.display_name || a.username)) || 'المندوب', date: d, enforce: false },
        { type: x.type, amount, data: redoData(x, details, key) });
      await AP.notify(t, x.agent_id, '✏️ عُدّلت عملية باسمك',
        `${await nameOf(t, actor, 'الإدارة')} عدّل عملية ${AP.TYPE_LABEL(x.type)} بتاريخ ${x.date} من ${AP.fmt(x.amount)} إلى ${AP.fmt(amount)}.`,
        'info', { transaction_id: r.transaction_id, replaced: x.id, type: 'admin_edit' });
      return { ...r, replaced: x.id, old_amount: AG.r2(x.amount) };
    });
  },
};

// ───────── التحقق المشترك ─────────
function keyOf(v) {
  const k = String(v || '');
  if (!AP.UUID_RE.test(k)) throw new OpError('مفتاح العملية غير صالح');
  return k;
}
function txIdOf(m, v) {
  const id = String(v || '');
  if (!id || id.length > 64 || (m === 'live' && !AP.UUID_RE.test(id))) throw new OpError('معرّف غير صالح');
  return id;
}
function editBody(body) {
  return { amount: AP.amountOf(body.amount), details: AP.txt(body.details), key: keyOf(body.key) };
}

// ───────── المندوب (بوابة الموظف) ─────────
async function agentCtx(db, empId) {
  const m = await mode(db); writable(m);
  const link = await AP.linkOf(db, empId);
  if (!link) throw new OpError('حسابك غير مربوط بحساب مندوب', 403);
  if (!link.active) throw new OpError('حساب المندوب المربوط غير نشط', 403);
  return { m, link };
}
async function agentCancel(db, empId, txId) {
  const { m, link } = await agentCtx(db, empId); const id = txIdOf(m, txId);
  if (m === 'live') return { mode: m, link, result: await AP.live(db, 'SELECT ag_ag_cancel(?, ?::uuid) AS r', [empId, id]) };
  return { mode: m, link, result: await demo.agentCancel(db, link, id) };
}
async function agentEdit(db, empId, txId, body) {
  const { m, link } = await agentCtx(db, empId); const id = txIdOf(m, txId); const e = editBody(body || {});
  if (m === 'live') return { mode: m, link, result: await AP.live(db, 'SELECT ag_ag_edit(?, ?::uuid, ?, ?, ?::uuid) AS r', [empId, id, e.amount, e.details, e.key]) };
  return { mode: m, link, result: await demo.agentEdit(db, link, id, e) };
}

// ───────── الإدارة (لوحة التحكم) ─────────
async function adminCtx(db, adminId) {
  const m = await mode(db); writable(m);
  const operator = await OPS.operatorOf(db, adminId);
  if (!operator) throw new OpError('حسابك غير مربوط بحساب إدارة في نظام المناديب. اطلب من المالك ربطه من «مشغّلو العمليات».', 403);
  if (!operator.valid) throw new OpError('حساب الإدارة المربوط غير نشط أو ليس بصلاحية إدارة في نظام المناديب', 403);
  return { m, operator };
}
function dateOf(v, def) {
  if (v == null || v === '') return def;
  const d = String(v);
  if (!AG.isDate(d)) throw new OpError('التاريخ غير صالح');
  return d;
}
async function adminTx(db, adminId, body) {
  const { m, operator } = await adminCtx(db, adminId);
  const b = body || {};
  const c = AP.cleanTx(b);
  const agentId = AP.txt(b.agent_id, 64);
  if (!agentId) throw new OpError('اختر المندوب');
  const date = dateOf(b.date, AG.today());
  if (m === 'live') {
    for (const f of ['company_id', 'debtor_id', 'bank_account_id', 'to_user_id']) if (c.data[f] && !AP.UUID_RE.test(c.data[f])) throw new OpError('بيانات غير صالحة');
    if (!AP.UUID_RE.test(agentId)) throw new OpError('معرّف غير صالح');
    return { mode: m, operator, agent_id: agentId, ...c, date,
      result: await AP.live(db, 'SELECT ag_op_tx(?, ?::uuid, ?, ?, ?::jsonb, ?::date) AS r', [adminId, agentId, c.type, c.amount, JSON.stringify(c.data), date]) };
  }
  return { mode: m, operator, agent_id: agentId, ...c, date, result: await demo.adminTx(db, operator.ag_user_id, { agent_id: agentId, ...c, date }) };
}
async function adminEdit(db, adminId, txId, body) {
  const { m, operator } = await adminCtx(db, adminId); const id = txIdOf(m, txId);
  const e = editBody(body || {}); const date = dateOf((body || {}).date, null);
  if (m === 'live') {
    return { mode: m, operator, ...e, date,
      result: await AP.live(db, 'SELECT ag_op_edit(?, ?::uuid, ?, ?::date, ?, ?::uuid) AS r', [adminId, id, e.amount, date, e.details, e.key]) };
  }
  return { mode: m, operator, ...e, date, result: await demo.adminEdit(db, operator.ag_user_id, id, { ...e, date }) };
}

const newKey = () => crypto.randomUUID();

module.exports = { mode, resetMode, lastClosed, changeable, agentCancel, agentEdit, adminTx, adminEdit, newKey, CHANGEABLE };
