'use strict';
/* بوابة الموظف: /api/portal/...
   الدخول بالرقم الوظيفي + كلمة مرور (scrypt). الجلسة رمز موقّع يحمل إصدار الجلسة، فتغيير كلمة المرور
   أو إيقاف الحساب يُبطل كل الجلسات فوراً. الموظف لا يرى إلا بياناته. */
const express = require('express');
const crypto = require('node:crypto');
const { now } = require('../db');
const {
  hashPassword, verifyPassword, randomToken, signToken, verifyToken, parseCookies, cookieString, createRateLimiter,
} = require('../lib/security');
const HR = require('../lib/hr');
const R = require('../lib/requests');
const { vapidKeys } = require('../lib/notify');
const { sendDocument } = require('./hr');
const { registerPortalRequestRoutes } = require('./hr-requests');
const { registerPortalAttendanceRoutes } = require('./hr-attendance');
const { registerPortalCustodyRoutes } = require('./assets');
const { registerPortalFollowupRoutes, openFollowups } = require('./followups');
const { registerPortalAgentRoutes, isAgent } = require('./agent-portal');
const { createDevices } = require('../lib/devices');

const COOKIE = 'hs_portal';
const SESSION_DAYS = 30;

function portalPasswordProblems(p) {
  p = String(p || '');
  const out = [];
  if (p.length < 8) out.push('يجب ألا تقل كلمة المرور عن 8 أحرف');
  if (p.length > 128) out.push('كلمة المرور طويلة جداً');
  if (!/[A-Za-z؀-ۿ]/.test(p) || !/\d/.test(p)) out.push('يجب أن تحتوي على أحرف وأرقام');
  return out;
}

function createPortalRouter({ db, config }) {
  const router = express.Router();
  const limitIp = createRateLimiter({ windowMs: 15 * 60_000, max: 60 }); // موظفو الفرع يشتركون غالباً في عنوان IP واحد
  const DUMMY = hashPassword(randomToken(12));
  const devices = createDevices({ db, config });

  const wrap = (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  const fail = (res, status, error) => res.status(status).json({ error });

  function issue(res, eid, sv) {
    const csrf = randomToken(18);
    const maxAge = SESSION_DAYS * 86400;
    const token = signToken({ eid, sv, csrf, exp: Date.now() + maxAge * 1000 }, config.secret);
    res.append('Set-Cookie', cookieString(COOKIE, token, { maxAge, secure: config.cookieSecure, sameSite: 'Lax' }));
    return csrf;
  }

  /** يقرأ جلسة الموظف من الكوكي؛ null = لا جلسة، false = جلسة منتهية/ملغاة (يُمسح الكوكي) */
  async function loadEmployee(req, res) {
    const s = verifyToken(parseCookies(req.headers.cookie)[COOKIE], config.secret);
    if (!s) return null;
    const row = await db.prepare(`SELECT e.id, e.employee_number, e.full_name, e.job_title, e.is_active, d.name AS department_name,
        a.session_version, a.is_enabled, a.must_change FROM employees e JOIN employee_accounts a ON a.employee_id = e.id
        LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?`).get(s.eid);
    if (!row || !row.is_active || !row.is_enabled || row.session_version !== s.sv) {
      res.append('Set-Cookie', cookieString(COOKIE, '', { maxAge: 0, secure: config.cookieSecure, sameSite: 'Lax' }));
      return false;
    }
    return { row, s };
  }
  const meOut = async (e, csrf) => ({
    csrf, must_change: !!e.must_change,
    employee: { id: e.id, employee_number: e.employee_number, full_name: e.full_name, job_title: e.job_title, department_name: e.department_name },
    unread: (await db.prepare('SELECT COUNT(*) c FROM employee_notifications WHERE employee_id = ? AND read_at IS NULL').get(e.id)).c,
    agent: await isAgent(db, e.id),
  });

  async function requireEmployee(req, res, next) {
    const got = await loadEmployee(req, res);
    if (got === null) return fail(res, 401, 'يرجى تسجيل الدخول.');
    if (got === false) return fail(res, 401, 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً.');
    const { row, s } = got;
    if (!['GET', 'HEAD'].includes(req.method)) {
      const a = Buffer.from(req.get('x-csrf-token') || ''); const b = Buffer.from(s.csrf);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return fail(res, 403, 'طلب غير صالح (CSRF).');
    }
    req.emp = { ...row, csrf: s.csrf };
    next();
  }
  // قبل تغيير كلمة المرور المؤقتة لا يُسمح إلا بتغييرها
  const ready = (req, res, next) => (req.emp.must_change ? fail(res, 403, 'غيّر كلمة المرور المؤقتة أولاً.') : next());

  router.post('/login', wrap(async (req, res) => {
    const lim = limitIp(`ip:${req.ip}`);
    if (!lim.allowed) return fail(res, 429, `محاولات كثيرة. حاول بعد ${Math.ceil(lim.retryAfter / 60)} دقيقة.`);
    const number = String(req.body?.employee_number || '').trim().slice(0, 40);
    const password = String(req.body?.password || '');
    if (!number || !password) return fail(res, 400, 'أدخل الرقم الوظيفي وكلمة المرور.');
    const acc = await db.prepare(`SELECT a.*, e.is_active FROM employee_accounts a JOIN employees e ON e.id = a.employee_id
                                  WHERE e.employee_number = ? COLLATE NOCASE`).get(number);
    if (acc && acc.locked_until && acc.locked_until > now()) { verifyPassword(password, DUMMY); return fail(res, 423, 'الحساب مقفل مؤقتاً بسبب محاولات فاشلة. حاول بعد 15 دقيقة.'); }
    const ok = acc ? verifyPassword(password, acc.password_hash) : verifyPassword(password, DUMMY);
    if (!acc || !ok || !acc.is_enabled || !acc.is_active) {
      if (acc && !ok) {
        const n = acc.failed_attempts + 1;
        const locked = n >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null;
        await db.prepare('UPDATE employee_accounts SET failed_attempts = ?, locked_until = ? WHERE employee_id = ?').run(locked ? 0 : n, locked, acc.employee_id);
      }
      return fail(res, 401, acc && ok ? 'حسابك في البوابة موقوف. تواصل مع الموارد البشرية.' : 'الرقم الوظيفي أو كلمة المرور غير صحيحة.');
    }
    await db.prepare('UPDATE employee_accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE employee_id = ?').run(now(), acc.employee_id);
    const csrf = issue(res, acc.employee_id, acc.session_version);
    res.json({ csrf, must_change: !!acc.must_change });
  }));

  router.post('/logout', wrap(async (req, res) => {
    res.append('Set-Cookie', cookieString(COOKIE, '', { maxAge: 0, secure: config.cookieSecure, sameSite: 'Lax' }));
    // «نسيان هذا الجهاز»: يلغي الدخول السريع عليه أيضاً
    if (req.body && req.body.forget) {
      const d = await devices.current(req);
      if (d) await devices.revoke(d.employee_id, d.id);
      devices.clearDeviceCookie(res);
    }
    res.json({ ok: true });
  }));

  // ───────────── الدخول السريع (جهاز موثوق: رمز سري أو بصمة) ─────────────
  router.get('/device', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await devices.status(req));
  }));
  const quickDone = async (res, d) => {
    await db.prepare('UPDATE employee_accounts SET last_login_at = ? WHERE employee_id = ?').run(now(), d.employee_id);
    const csrf = issue(res, d.employee_id, d.acc_sv);
    res.json({ csrf, must_change: !!d.must_change });
  };
  router.post('/quick-login', wrap(async (req, res) => {
    const lim = limitIp(`ip:${req.ip}`);
    if (!lim.allowed) return fail(res, 429, `محاولات كثيرة. حاول بعد ${Math.ceil(lim.retryAfter / 60)} دقيقة.`);
    const r = await devices.pinLogin(req, String(req.body?.pin || '').slice(0, 12));
    if (r.error) return res.status(r.status || 401).json({ error: r.error, reset: !!r.reset });
    await quickDone(res, r.device);
  }));
  router.post('/passkey/login-options', wrap(async (req, res) => {
    const r = await devices.passkeyLoginOptions(req, res);
    if (r.error) return fail(res, 400, r.error);
    res.json(r.options);
  }));
  router.post('/passkey/login', wrap(async (req, res) => {
    const lim = limitIp(`ip:${req.ip}`);
    if (!lim.allowed) return fail(res, 429, `محاولات كثيرة. حاول بعد ${Math.ceil(lim.retryAfter / 60)} دقيقة.`);
    const r = await devices.passkeyLogin(req, res, req.body?.response);
    if (r.error) return fail(res, r.status || 401, r.error);
    await quickDone(res, r.device);
  }));

  // فحص الجلسة عند فتح البوابة: 200 دائماً (authenticated=false بدل 401) لتفادي أخطاء الشبكة في وحدة التحكم
  router.get('/session', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const got = await loadEmployee(req, res);
    if (!got) return res.json({ authenticated: false });
    res.json({ authenticated: true, ...(await meOut(got.row, got.s.csrf)) });
  }));

  router.use(wrap(requireEmployee));

  router.get('/me', wrap(async (req, res) => { res.json(await meOut(req.emp, req.emp.csrf)); }));

  router.post('/password', wrap(async (req, res) => {
    const acc = await db.prepare('SELECT * FROM employee_accounts WHERE employee_id = ?').get(req.emp.id);
    if (!verifyPassword(String(req.body?.current_password || ''), acc.password_hash)) return fail(res, 400, 'كلمة المرور الحالية غير صحيحة.');
    const np = String(req.body?.new_password || '');
    const problems = portalPasswordProblems(np);
    if (problems.length) return fail(res, 400, problems.join('، '));
    if (verifyPassword(np, acc.password_hash)) return fail(res, 400, 'اختر كلمة مرور مختلفة عن الحالية.');
    await db.prepare('UPDATE employee_accounts SET password_hash = ?, must_change = 0, session_version = session_version + 1 WHERE employee_id = ?').run(hashPassword(np), req.emp.id);
    await devices.keepOnly(req, req.emp.id, acc.session_version + 1);
    const csrf = issue(res, req.emp.id, acc.session_version + 1);
    res.json({ ok: true, csrf });
  }));

  // ───────────── إدارة الأجهزة الموثوقة ─────────────
  router.get('/devices', ready, wrap(async (req, res) => {
    const d = await devices.current(req);
    res.json({ items: await devices.list(req.emp.id, d ? d.id : null), this_device: d && d.employee_id === req.emp.id ? { id: d.id, has_pin: !!d.pin_hash, has_passkey: d.passkeys > 0 } : null });
  }));
  router.post('/devices/enroll', ready, wrap(async (req, res) => {
    const acc = await db.prepare('SELECT password_hash FROM employee_accounts WHERE employee_id = ?').get(req.emp.id);
    if (!verifyPassword(String(req.body?.password || ''), acc.password_hash)) return fail(res, 400, 'كلمة المرور غير صحيحة.');
    const r = await devices.enroll(req, res, req.emp, { pin: String(req.body?.pin || '') });
    if (r.error) return fail(res, 400, r.error);
    res.status(r.updated ? 200 : 201).json({ ok: true, updated: r.updated });
  }));
  router.post('/devices/passkey-options', ready, wrap(async (req, res) => {
    const r = await devices.passkeyRegisterOptions(req, res, req.emp);
    if (r.error) return fail(res, 400, r.error);
    res.json(r.options);
  }));
  router.post('/devices/passkey', ready, wrap(async (req, res) => {
    const r = await devices.passkeyRegister(req, res, req.emp, req.body?.response);
    if (r.error) return fail(res, 400, r.error);
    res.json({ ok: true });
  }));
  router.delete('/devices/:id', ready, wrap(async (req, res) => {
    const ok = await devices.revoke(req.emp.id, String(req.params.id).slice(0, 64));
    if (!ok) return fail(res, 404, 'الجهاز غير موجود.');
    res.json({ ok: true });
  }));

  router.get('/home', ready, wrap(async (req, res) => {
    const id = req.emp.id;
    const profile = (await db.prepare('SELECT hire_date, id_expiry FROM hr_profiles WHERE employee_id = ?').get(id)) || {};
    const notifications = await db.prepare('SELECT id, kind, title, body, link, read_at, created_at FROM employee_notifications WHERE employee_id = ? ORDER BY id DESC LIMIT 5').all(id);
    const docs = (await db.prepare("SELECT COUNT(*) c FROM hr_documents WHERE employee_id = ? AND visible_to_employee = 1 AND kind != 'signed_contract'").get(id)).c;
    const requests = await db.prepare("SELECT id, reference, type, status, data, created_at, updated_at FROM hr_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 3").all(id);
    const open = (await db.prepare("SELECT COUNT(*) c FROM hr_requests WHERE employee_id = ? AND status IN ('pending','in_review')").get(id)).c;
    const reminders = [];
    const t = HR.today();
    const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    if (profile.id_expiry && profile.id_expiry <= soon) reminders.push(profile.id_expiry < t ? 'هويتك منتهية — سلّم نسخة محدّثة للموارد البشرية.' : 'تنتهي هويتك قريباً — جدّدها وسلّم نسخة للموارد البشرية.');
    res.json({
      hire_date: profile.hire_date || null,
      notifications, documents: docs, reminders,
      requests: requests.map(R.summaryOut), open_requests: open,
      followups: (await openFollowups(db, id)).map((f) => ({ ...f, questions: Number(f.questions) })),
    });
  }));

  // ───────────── notifications ─────────────
  router.get('/notifications', ready, wrap(async (req, res) => {
    const before = Number(req.query.before) || null;
    const rows = await db.prepare(`SELECT id, kind, title, body, link, read_at, created_at FROM employee_notifications WHERE employee_id = ?
      ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT 30`).all(...(before ? [req.emp.id, before] : [req.emp.id]));
    res.json({ items: rows, more: rows.length === 30 });
  }));
  router.post('/notifications/read', ready, wrap(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 200) : null;
    if (ids && ids.length) {
      for (const id of ids) await db.prepare('UPDATE employee_notifications SET read_at = ? WHERE id = ? AND employee_id = ? AND read_at IS NULL').run(now(), id, req.emp.id);
    } else await db.prepare('UPDATE employee_notifications SET read_at = ? WHERE employee_id = ? AND read_at IS NULL').run(now(), req.emp.id);
    res.json({ ok: true });
  }));

  // ───────────── profile & documents ─────────────
  router.get('/profile', ready, wrap(async (req, res) => {
    const p = (await db.prepare('SELECT * FROM hr_profiles WHERE employee_id = ?').get(req.emp.id)) || {};
    const manager = p.manager_id ? await db.prepare('SELECT full_name FROM employees WHERE id = ?').get(p.manager_id) : null;
    // لا تُعرض الملاحظات الداخلية للموظف
    const { notes, manager_id, updated_at, employee_id, ...shown } = p; // eslint-disable-line no-unused-vars
    res.json({ profile: shown, manager: manager ? manager.full_name : null, labels: HR.PROFILE_LABEL });
  }));
  router.get('/documents', ready, wrap(async (req, res) => {
    const rows = await db.prepare(`SELECT id, kind, label, expiry_date, mime, size, created_at FROM hr_documents
                                   WHERE employee_id = ? AND visible_to_employee = 1 AND kind != 'signed_contract' ORDER BY id DESC`).all(req.emp.id);
    res.json({ items: rows.map((d) => ({ ...d, kind_label: HR.DOC_KINDS[d.kind] || d.kind })) });
  }));
  router.get('/documents/:id', ready, wrap(async (req, res) => {
    const d = await db.prepare('SELECT * FROM hr_documents WHERE id = ? AND employee_id = ? AND visible_to_employee = 1 AND kind != \'signed_contract\'').get(Number(req.params.id) || 0, req.emp.id);
    if (!d) return fail(res, 404, 'المستند غير موجود.');
    sendDocument(res, d, req.query.download);
  }));

  registerPortalRequestRoutes(router, { db, config, ready, wrap, fail });
  registerPortalAttendanceRoutes(router, { db, config, ready, wrap, fail });
  registerPortalCustodyRoutes(router, { db, ready, wrap, fail });
  registerPortalFollowupRoutes(router, { db, ready, wrap, fail });
  registerPortalAgentRoutes(router, { db, ready, wrap, fail });

  // ───────────── push ─────────────
  router.get('/push/key', wrap(async (req, res) => {
    const k = await vapidKeys(db, config.secret);
    res.json({ key: k.publicKey });
  }));
  router.post('/push/subscribe', wrap(async (req, res) => {
    const s = req.body?.subscription;
    const endpoint = String(s?.endpoint || '');
    const p256dh = String(s?.keys?.p256dh || ''); const auth = String(s?.keys?.auth || '');
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || p256dh.length > 200 || !auth || auth.length > 100) return fail(res, 400, 'اشتراك غير صالح.');
    const ex = await db.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').get(endpoint);
    if (ex) await db.prepare('UPDATE push_subscriptions SET employee_id = ?, p256dh = ?, auth = ?, user_agent = ? WHERE id = ?').run(req.emp.id, p256dh, auth, String(req.get('user-agent') || '').slice(0, 200), ex.id);
    else await db.prepare('INSERT INTO push_subscriptions (employee_id, endpoint, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?)').run(req.emp.id, endpoint, p256dh, auth, String(req.get('user-agent') || '').slice(0, 200));
    res.json({ ok: true });
  }));
  router.post('/push/unsubscribe', wrap(async (req, res) => {
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND employee_id = ?').run(String(req.body?.endpoint || ''), req.emp.id);
    res.json({ ok: true });
  }));

  router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof HR.HrError) return fail(res, err.status, err.message);
    console.error('[portal] error:', err);
    fail(res, 500, 'حدث خطأ غير متوقع في الخادم.');
  });
  return router;
}

module.exports = { createPortalRouter, portalPasswordProblems };
