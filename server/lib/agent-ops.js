'use strict';
/* إدارة المناديب — المرحلة الثالثة: تنفيذ العمليات (اعتماد/رفض/عكس، طلبات العهدة، الإيداعات الفاشلة).
   ثلاثة أوضاع:
   • live  — الإنتاج: دوال hudhaifa_hr.ag_op_* (SECURITY DEFINER) تنفّذ بهوية حساب الإدارة المربوط في نظام
             المناديب، فتعمل دوال النظام القديم نفسها (القيود، الأرصدة، الإشعارات، سجل التدقيق).
   • demo  — محلياً وفي الاختبارات: نفس القواعد على الجداول التجريبية ag_* (بلا إشعارات).
   • off   — الإنتاج قبل تطبيق الترحيل: العمليات معطّلة والعرض يعمل. */
const crypto = require('crypto');
const { tx } = require('../db');
const AG = require('./agents');

const FD_NEXT = {
  pending: ['claimed'], claimed: ['bank_processing'], bank_processing: ['partial_refund', 'refunded', 'rejected'],
  partial_refund: ['claimed'], rejected: ['claimed'], refunded: [],
};
const FD_LABEL = { pending: 'معلّق', claimed: 'قيد المطالبة', bank_processing: 'إجراءات البنك', partial_refund: 'استرداد جزئي', refunded: 'مُستردّ', rejected: 'مرفوض' };

class OpError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

let cached = null; let cachedAt = 0;
async function mode(db) {
  if (cached && (cached !== 'off' || Date.now() - cachedAt < 60000)) return cached;
  let m = 'demo';
  if (db.dialect === 'pg') {
    const f = await db.prepare("SELECT to_regprocedure('ag_op_approve(integer,uuid)') IS NOT NULL AS ok").get();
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

/** الحساب المربوط بمستخدم لوحتنا (أو null) مع التحقق من أنه مدير نشط في نظام المناديب */
async function operatorOf(db, adminId) {
  const r = await db.prepare(`SELECT o.ag_user_id, u.display_name, u.username, u.role, u.is_active
    FROM agent_operators o LEFT JOIN ag_users u ON u.id = o.ag_user_id WHERE o.admin_id = ?`).get(adminId);
  if (!r) return null;
  const valid = !!r.role && AG.truthy(r.is_active) && ['admin', 'admin_assistant'].includes(r.role);
  return { ag_user_id: r.ag_user_id, name: r.display_name || r.username || null, role: r.role || null, valid };
}

// ───────── محرك الوضع التجريبي (نفس قواعد النظام القديم) ─────────
const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const timeNow = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(11, 19);
const fmt = (n) => { const v = Math.round(Number(n) || 0); return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US') + ' ر.س'; };
let vseq = 0;
const voucher = () => 'V' + AG.today().replace(/-/g, '') + String(90000 + (++vseq % 10000)).padStart(5, '0');

async function post(t, entries, refId) {
  for (const e of entries) {
    await t.prepare('INSERT INTO ag_ledger (id, voucher_number, date, account_id, debit, credit, description, reference_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uid(), e.voucher, e.date, e.account, e.debit || 0, e.credit || 0, e.description, refId, nowIso());
    await t.prepare(`INSERT INTO ag_balances (account_id, balance, last_updated) VALUES (?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET balance = ag_balances.balance + excluded.balance, last_updated = excluded.last_updated`)
      .run(e.account, (e.debit || 0) - (e.credit || 0), nowIso());
  }
}
async function newTx(t, row, entries) {
  const id = row.id || uid();
  await t.prepare(`INSERT INTO ag_transactions (id, type, amount, date, time, agent_id, bank_account_id, from_agent_id, to_agent_id, details, is_reversed, approval_status, executed_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`)
    .run(id, row.type, row.amount, row.date, timeNow(), row.agent_id || null, row.bank_account_id || null, row.from_agent_id || null, row.to_agent_id || null,
      row.details, false, row.executed_by, nowIso());
  await post(t, entries, id);
  return id;
}
async function uname(t, id, def) { const u = id ? await t.prepare('SELECT display_name, username FROM ag_users WHERE id = ?').get(id) : null; return (u && (u.display_name || u.username)) || def; }

const demo = {
  async approve(db, actor, txId) {
    return tx(db, async (t) => {
      const x = await t.prepare('SELECT * FROM ag_transactions WHERE id = ?').get(txId);
      if (!x) throw new OpError('المعاملة غير موجودة', 404);
      if (x.approval_status !== 'pending') throw new OpError(`المعاملة ليست في حالة انتظار (الحالة: ${x.approval_status})`);
      const v = voucher();
      await post(t, [
        { voucher: v, date: x.date, account: 'AGT_' + x.agent_id, debit: x.amount, description: 'موافقة على الاستلام — تحويل من المعلق' },
        { voucher: v, date: x.date, account: 'SUSP_' + x.id, credit: x.amount, description: 'إقفال حساب الاستلام المعلق' },
      ], x.id);
      await t.prepare("UPDATE ag_transactions SET approval_status = 'approved' WHERE id = ?").run(x.id);
      return { success: true };
    });
  },
  async reject(db, actor, txId, reason) {
    return tx(db, async (t) => {
      const x = await t.prepare('SELECT * FROM ag_transactions WHERE id = ?').get(txId);
      if (!x) throw new OpError('المعاملة غير موجودة', 404);
      if (x.approval_status !== 'pending') throw new OpError(`المعاملة ليست في حالة انتظار (الحالة: ${x.approval_status})`);
      const v = voucher();
      await post(t, [
        { voucher: v, date: x.date, account: 'SUSP_' + x.id, debit: x.amount, description: 'رفض الاستلام — عكس المعلق' },
        { voucher: v, date: x.date, account: 'GENERAL_FUND', credit: x.amount, description: 'رفض الاستلام — عكس المعلق' },
      ], x.id);
      await t.prepare("UPDATE ag_transactions SET approval_status = 'rejected', details = ? WHERE id = ?").run((x.details || '') + ' | سبب الرفض: ' + reason, x.id);
      return { success: true };
    });
  },
  async reverse(db, actor, txId) {
    return tx(db, async (t) => {
      const x = await t.prepare('SELECT * FROM ag_transactions WHERE id = ?').get(txId);
      if (!x) throw new OpError('المعاملة غير موجودة', 404);
      if (AG.truthy(x.is_reversed)) throw new OpError('هذه المعاملة معكوسة مسبقاً');
      if (x.approval_status && x.approval_status !== 'approved') throw new OpError(`لا يمكن عكس معاملة غير معتمدة (الحالة: ${x.approval_status})`);
      const rows = await t.prepare('SELECT * FROM ag_ledger WHERE reference_id = ?').all(x.id);
      const v = 'REV_' + x.id; const d = AG.today();
      await post(t, rows.map((e) => ({ voucher: v, date: d, account: e.account_id, debit: e.credit, credit: e.debit, description: 'عكس: ' + (e.description || '') })), x.id);
      await t.prepare('UPDATE ag_transactions SET is_reversed = ? WHERE id = ?').run(true, x.id);
      return { success: true, voucher_rev: v };
    });
  },
  async transferApprove(db, actor, reqId) {
    return tx(db, async (t) => {
      const q = await t.prepare('SELECT * FROM ag_transfer_requests WHERE id = ?').get(reqId);
      if (!q) throw new OpError('طلب العهدة غير موجود', 404);
      if (q.status !== 'pending') throw new OpError(`لا يمكن قبول طلب بحالة ${q.status}`);
      const payer = await uname(t, q.to_user_id, 'المدفوع'); const recv = await uname(t, q.from_user_id, 'الطالب');
      const details = q.reason || 'قبول طلب عهدة'; const notes = ` (${details})`; const v = voucher(); const d = AG.today();
      const id = await newTx(t, { id: q.id, type: 'delivery', amount: q.amount, date: d, agent_id: q.to_user_id, from_agent_id: q.to_user_id, to_agent_id: q.from_user_id, details, executed_by: actor }, [
        { voucher: v, date: d, account: 'AGT_' + q.from_user_id, debit: q.amount, description: `عليكم تسليم عهدة من حساب ${payer}${notes}` },
        { voucher: v, date: d, account: 'AGT_' + q.to_user_id, credit: q.amount, description: `لكم تسليم عهدة من حسابكم إلى حساب ${recv}${notes}` },
      ]);
      await t.prepare("UPDATE ag_transfer_requests SET status = 'approved' WHERE id = ?").run(q.id);
      return { success: true, transaction_id: id, voucher: v };
    });
  },
  async transferReject(db, actor, reqId, reason) {
    return tx(db, async (t) => {
      const q = await t.prepare('SELECT * FROM ag_transfer_requests WHERE id = ?').get(reqId);
      if (!q) throw new OpError('طلب العهدة غير موجود', 404);
      if (q.status !== 'pending') throw new OpError(`لا يمكن رفض طلب بحالة ${q.status}`);
      await t.prepare("UPDATE ag_transfer_requests SET status = 'rejected', rejection_reason = COALESCE(?, rejection_reason) WHERE id = ?").run(reason || null, q.id);
      return { success: true };
    });
  },
  async fdStatus(db, actor, fdId, o) {
    return tx(db, async (t) => {
      const f = await t.prepare('SELECT * FROM ag_failed_deposits WHERE id = ?').get(fdId);
      if (!f) throw new OpError('الإيداع الفاشل غير موجود', 404);
      if (!(FD_NEXT[f.status] || []).includes(o.status)) throw new OpError(`انتقال غير مسموح من ${f.status} إلى ${o.status}`);
      const refunded = Number(f.refund_amount) || 0; const remaining = (Number(f.amount) || 0) - refunded;
      const isRefund = o.status === 'partial_refund' || o.status === 'refunded';
      let result = { success: true, status: o.status };
      if (isRefund) {
        validateRefund(o.status, o.refund, remaining);
        const b = f.bank_account_id ? await t.prepare('SELECT company_id FROM ag_bank_accounts WHERE id = ?').get(f.bank_account_id) : null;
        if (!f.bank_account_id) throw new OpError('لا يمكن تنفيذ القيد: الإيداع الفاشل غير مرتبط بحساب بنكي');
        if (!b || !b.company_id) throw new OpError('الحساب البنكي غير مرتبط بشركة — لا يمكن ترحيل الاسترداد');
        if (!f.agent_id) throw new OpError('الإيداع الفاشل غير مرتبط بمندوب');
        const partial = o.status === 'partial_refund' ? 'جزئي' : 'كلي';
        const after = Math.max(0, remaining - o.refund);
        const ref = ` — مرجع: ${String(f.id).slice(0, 8)}`; const rem = after > 0 ? ` — المتبقي: ${after.toLocaleString('en-US')} ر.س` : '';
        const v = voucher(); const d = AG.today();
        const id = await newTx(t, { type: 'failed_deposit_refund', amount: o.refund, date: d, agent_id: f.agent_id, bank_account_id: f.bank_account_id,
          details: `استرداد إيداع فاشل ${partial} — ${String(f.id).slice(0, 8)}`, executed_by: actor }, [
          { voucher: v, date: d, account: 'COMP_' + b.company_id, debit: o.refund, description: `استرداد إيداع فاشل ${partial}${ref}${rem}` },
          { voucher: v, date: d, account: 'AGT_' + f.agent_id, credit: o.refund, description: `استرداد إيداع فاشل ${partial} — إخلاء عهدة المندوب${ref}${rem}` },
        ]);
        result = { ...result, transaction_id: id, voucher: v };
      }
      const clear = o.status === 'claimed' && f.status === 'rejected';
      await t.prepare('UPDATE ag_failed_deposits SET status = ?, rejection_reason = ?, refund_amount = ? WHERE id = ?')
        .run(o.status, clear ? null : (o.reject_reason || f.rejection_reason || null), isRefund ? refunded + o.refund : f.refund_amount, f.id);
      return result;
    });
  },
};

function validateRefund(status, refund, remaining) {
  if (!(refund > 0)) throw new OpError('يجب إدخال المبلغ المسترد');
  if (refund > remaining + 0.01) throw new OpError(`المبلغ المسترد (${fmt(refund)}) أكبر من المتبقي (${fmt(remaining)})`);
  if (status === 'partial_refund' && refund >= remaining - 0.01) throw new OpError('المبلغ يساوي المتبقي: استخدم حالة «مُستردّ» بدلاً من «استرداد جزئي»');
}

// ───────── الوضع الحي: دوال قاعدة البيانات ─────────
const LIVE_SQL = {
  approve: 'SELECT ag_op_approve(?, ?::uuid) AS r',
  reject: 'SELECT ag_op_reject(?, ?::uuid, ?) AS r',
  reverse: 'SELECT ag_op_reverse(?, ?::uuid) AS r',
  transferApprove: 'SELECT ag_op_transfer_approve(?, ?::uuid) AS r',
  transferReject: 'SELECT ag_op_transfer_reject(?, ?::uuid, ?) AS r',
  fdStatus: 'SELECT ag_op_fd_status(?, ?::uuid, ?, ?, ?, ?) AS r',
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function live(db, op, params) {
  if (!UUID_RE.test(String(params[1]))) throw new OpError('معرّف غير صالح');
  try {
    const row = await db.prepare(LIVE_SQL[op]).get(...params);
    const r = row ? row.r : null;
    return typeof r === 'string' ? JSON.parse(r) : r || { success: true };
  } catch (e) {
    // رسائل دوال النظام عربية وموجّهة للمستخدم (P0001 / 42501)؛ غيرها يُعاد كخطأ خادم
    if (e && (e.code === 'P0001' || e.code === '42501')) throw new OpError(String(e.message).replace(/^(فشل الموافقة|فشل الرفض|فشل عكس المعاملة):\s*/, ''), e.code === '42501' ? 403 : 400);
    throw e;
  }
}

/** ينفّذ عملية: op ∈ approve|reject|reverse|transferApprove|transferReject|fdStatus */
async function run(db, adminId, op, target, extra = {}) {
  const m = await mode(db);
  if (m === 'off') throw new OpError('تنفيذ العمليات غير مفعّل بعد على قاعدة البيانات', 503);
  const operator = await operatorOf(db, adminId);
  if (!operator) throw new OpError('حسابك غير مربوط بحساب إدارة في نظام المناديب. اطلب من المالك ربطه من «مشغّلو العمليات».', 403);
  if (!operator.valid) throw new OpError('حساب الإدارة المربوط غير نشط أو ليس بصلاحية إدارة في نظام المناديب', 403);
  if (op === 'fdStatus') {
    if (!FD_LABEL[extra.status]) throw new OpError('الحالة غير صالحة');
    if (extra.status === 'partial_refund' || extra.status === 'refunded') { if (!(extra.refund > 0)) throw new OpError('يجب إدخال المبلغ المسترد'); } else extra.refund = null;
    if (extra.status === 'rejected' && !extra.reject_reason) throw new OpError('سبب الرفض مطلوب');
  }
  if ((op === 'reject') && !extra.reason) throw new OpError('سبب الرفض مطلوب');
  if (m === 'live') {
    const p = op === 'reject' || op === 'transferReject' ? [adminId, target, extra.reason || null]
      : op === 'fdStatus' ? [adminId, target, extra.status, extra.refund, extra.bank_resp || null, extra.reject_reason || null]
        : [adminId, target];
    return { mode: m, operator, result: await live(db, op, p) };
  }
  const fn = demo[op];
  const result = op === 'fdStatus' ? await fn(db, operator.ag_user_id, target, extra) : await fn(db, operator.ag_user_id, target, extra.reason);
  return { mode: m, operator, result };
}

module.exports = { mode, resetMode, operatorOf, run, OpError, FD_NEXT, FD_LABEL };
