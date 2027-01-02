'use strict';
/* بوابة المندوب داخل بوابة الموظف: /api/portal/agent/...
   الموظف المربوط بحساب مندوب نشط في نظام المناديب يرى عهدته وكشفه ويسجّل عملياته بهويته في النظام القديم.
   لا يرى إلا بياناته؛ كل التحقق (الربط، النشاط، القيود) يتم في الخادم وفي دوال قاعدة البيانات معاً. */
const AP = require('../lib/agent-portal');
const { OpError } = require('../lib/agent-ops');
const CH = require('../lib/agent-changes');
const { createRateLimiter } = require('../lib/security');

/** تعارض مفتاح فريد: PostgreSQL 23505 أو SQLite UNIQUE/PRIMARY KEY */
function isUniqueViolation(e) {
  return !!e && (e.code === '23505' || /UNIQUE constraint failed|PRIMARY KEY constraint|duplicate key value/i.test(String(e.message || '')));
}

function registerPortalAgentRoutes(router, { db, ready, wrap, fail }) {
  const limitWrite = createRateLimiter({ windowMs: 60_000, max: 30 });
  const guard = (fn) => wrap(async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (e instanceof OpError) return fail(res, e.status, e.message);
      // نسختان متزامنتان من العملية نفسها (إعادة إرسال بعد انقطاع): الثانية تصطدم بمفتاح العملية → «مسجّلة مسبقاً»
      if (isUniqueViolation(e) && req.body && req.body.key) return res.status(req.method === 'POST' && /\/agent\/tx$/.test(req.path) ? 201 : 200).json({ ok: true, duplicate: true, result: { success: true, duplicate: true } });
      throw e;
    }
  });
  const limited = (req, res) => {
    const l = limitWrite('agent:' + req.emp.id);
    if (l.allowed) return false;
    res.setHeader('Retry-After', String(l.retryAfter)); fail(res, 429, 'محاولات كثيرة، انتظر قليلاً ثم أعد المحاولة.');
    return true;
  };
  const writeGuard = (fn) => guard(async (req, res) => {
    if (limited(req, res)) return;
    await fn(req, res);
  });
  // العمليات المالية لا تُقبل من مندوب مربوط قبل إقراره بالتنبيه الملزم (غير المربوط يُرفض في العملية نفسها)
  const opGuard = (fn) => guard(async (req, res) => {
    const link = await AP.linkOf(db, req.emp.id);
    if (link && link.active) await AP.requireNoticeAck(db, req.emp.id);
    if (limited(req, res)) return;
    await fn(req, res);
  });

  router.get('/agent', ready, guard(async (req, res) => {
    const link = await AP.linkOf(db, req.emp.id);
    if (!link) return res.json({ linked: false });
    if (!link.active) return res.json({ linked: true, active: false, agent: { name: link.name } });
    res.set('Cache-Control', 'no-store');
    const [mode, snap, cm, favorites, notice] = await Promise.all([AP.mode(db), AP.snapshot(db, link), CH.mode(db), AP.favorites(db, req.emp.id), AP.pendingNotice(db, req.emp.id)]);
    res.json({ linked: true, active: true, mode, changes: cm !== 'off', ...snap, favorites, notice });
  }));

  // إقرار المندوب بالتنبيه الملزم (مرة واحدة)
  router.post('/agent/notice/ack', ready, writeGuard(async (req, res) => {
    const link = await AP.linkOf(db, req.emp.id);
    if (!link || !link.active) return fail(res, 403, 'حسابك غير مربوط بحساب مندوب نشط.');
    await AP.ackNotice(db, req.emp.id, String((req.body && req.body.key) || ''));
    res.json({ ok: true });
  }));

  // المفضلة: { kind: company|debtor|bank, id, on }
  router.post('/agent/favorites', ready, writeGuard(async (req, res) => {
    const link = await AP.linkOf(db, req.emp.id);
    if (!link || !link.active) return fail(res, 403, 'حسابك غير مربوط بحساب مندوب نشط.');
    res.json({ ok: true, favorites: await AP.setFavorite(db, req.emp.id, link, req.body || {}) });
  }));

  router.post('/agent/tx', ready, opGuard(async (req, res) => {
    const r = await AP.record(db, req.emp.id, req.body || {});
    res.status(201).json({ ok: true, duplicate: !!(r.result && r.result.duplicate), result: r.result });
  }));

  // إلغاء/تعديل عملية سجّلها المندوب اليوم (قيد عكسي — لا حذف)
  router.post('/agent/tx/:id/cancel', ready, opGuard(async (req, res) => {
    if (!req.body || req.body.confirm !== true) return fail(res, 400, 'يلزم تأكيد الإلغاء');
    const r = await CH.agentCancel(db, req.emp.id, String(req.params.id));
    res.json({ ok: true, result: r.result });
  }));
  router.post('/agent/tx/:id/edit', ready, opGuard(async (req, res) => {
    const r = await CH.agentEdit(db, req.emp.id, String(req.params.id), req.body || {});
    res.json({ ok: true, duplicate: !!(r.result && r.result.duplicate), result: r.result });
  }));

  router.post('/agent/requests', ready, opGuard(async (req, res) => {
    const r = await AP.request(db, req.emp.id, req.body || {});
    res.status(201).json({ ok: true, result: r.result });
  }));

  router.post('/agent/requests/:id/respond', ready, opGuard(async (req, res) => {
    const r = await AP.respond(db, req.emp.id, String(req.params.id), req.body || {});
    res.json({ ok: true, result: r.result });
  }));

  router.post('/agent/failed', ready, opGuard(async (req, res) => {
    const r = await AP.failedDeposit(db, req.emp.id, req.body || {});
    res.status(201).json({ ok: true, result: r.result });
  }));

  router.get('/agent/notifications', ready, guard(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ items: await AP.notifications(db, req.emp.id) });
  }));

  router.post('/agent/notifications/read', ready, writeGuard(async (req, res) => {
    res.json({ ok: true, marked: await AP.readAll(db, req.emp.id) });
  }));
}

/** هل الموظف مندوب مربوط ونشط؟ (لإظهار تبويب المندوب) — لا يُفشل /me إن تعذّرت القراءة */
async function isAgent(db, empId) {
  try { const l = await AP.linkOf(db, empId); return !!(l && l.active); } catch { return false; }
}

module.exports = { isUniqueViolation, registerPortalAgentRoutes, isAgent };
