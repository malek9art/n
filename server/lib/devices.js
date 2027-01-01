'use strict';
/* الأجهزة الموثوقة لبوابة الموظف: الدخول السريع بالرمز السري (PIN) أو ببصمة الجهاز (مفتاح مرور WebAuthn).
   • يُفعَّل الجهاز بعد الدخول بكلمة المرور وبعد تأكيدها مرة أخرى.
   • كوكي الجهاز (HttpOnly) = معرّف.رمز عشوائي؛ يُخزّن الرمز مُجزّأً فقط.
   • الجهاز مربوط بإصدار جلسة الحساب: تغيير/إعادة تعيين كلمة المرور أو إيقاف الحساب يُبطل كل الأجهزة.
   • 5 محاولات رمز خاطئة تُلغي الرمز على هذا الجهاز (يلزم الدخول بكلمة المرور).
   • الرمز السري والبصمة لا يغادران الجهاز بصيغة قابلة للاستخدام: الرمز مجزّأ بـ scrypt، والبصمة تبقى في الجهاز (مفتاح عام فقط). */
const crypto = require('node:crypto');
const WA = require('@simplewebauthn/server');
const { hashPassword, verifyPassword, randomToken, sha256, signToken, verifyToken, parseCookies, cookieString } = require('./security');
const { now } = require('../db');

const DEVICE_COOKIE = 'hs_dev';
const WA_COOKIE = 'hs_wa';
const DEVICE_DAYS = 180;
const MAX_PIN_FAILS = 5;
const MAX_DEVICES = 5;

function pinProblem(pin) {
  const p = String(pin || '');
  if (!/^\d{4,6}$/.test(p)) return 'الرمز السري يجب أن يكون من 4 إلى 6 أرقام';
  if (/^(\d)\1+$/.test(p)) return 'اختر رمزاً غير متكرر (مثل 1111)';
  const asc = '01234567890', desc = '09876543210';
  if (asc.includes(p) || desc.includes(p)) return 'اختر رمزاً غير متسلسل (مثل 1234)';
  return null;
}

function deviceName(ua) {
  ua = String(ua || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'جهاز';
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return (os + (br ? ' · ' + br : '')).slice(0, 60);
}

/** طرف الاعتماد (WebAuthn): من المتغيرات أو من عنوان الطلب */
function rpOf(req) {
  const host = String(process.env.WEBAUTHN_RP_ID || req.hostname || '').toLowerCase();
  const proto = req.secure || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
  const origin = process.env.WEBAUTHN_ORIGIN || `${proto}://${req.get('host')}`;
  return { rpID: host, origin, rpName: 'أبو حذيفة — بوابة الموظف' };
}

function createDevices({ db, config }) {
  const cookieOpts = (maxAge) => ({ maxAge, secure: config.cookieSecure, sameSite: 'Lax' });
  const setCookie = (res, v) => res.append('Set-Cookie', v);

  function setDeviceCookie(res, id, token) { setCookie(res, cookieString(DEVICE_COOKIE, `${id}.${token}`, cookieOpts(DEVICE_DAYS * 86400))); }
  function clearDeviceCookie(res) { setCookie(res, cookieString(DEVICE_COOKIE, '', cookieOpts(0))); }

  /** الجهاز الموثوق من الكوكي مع حالة الحساب؛ null إن لم يكن صالحاً */
  async function current(req, { ignoreVersion = false } = {}) {
    const raw = parseCookies(req.headers.cookie)[DEVICE_COOKIE];
    if (!raw || raw.length > 200) return null;
    const i = raw.indexOf('.');
    if (i < 1) return null;
    const id = raw.slice(0, i), token = raw.slice(i + 1);
    const d = await db.prepare(`SELECT d.*, a.session_version AS acc_sv, a.is_enabled, a.must_change, e.is_active, e.full_name
      FROM employee_devices d JOIN employee_accounts a ON a.employee_id = d.employee_id JOIN employees e ON e.id = d.employee_id
      WHERE d.id = ?`).get(id);
    if (!d || d.revoked_at) return null;
    const a = Buffer.from(sha256(token)), b = Buffer.from(d.token_hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    if (!d.is_active || !d.is_enabled || (!ignoreVersion && d.session_version !== d.acc_sv)) return null;
    const pk = await db.prepare('SELECT COUNT(*) AS n FROM employee_passkeys WHERE device_id = ?').get(id);
    return { ...d, passkeys: Number(pk.n) };
  }

  /** حالة الجهاز قبل الدخول (ما يعرضه شاشة الدخول) */
  async function status(req) {
    const d = await current(req);
    if (!d) return { trusted: false };
    return { trusted: true, first_name: String(d.full_name || '').split(/\s+/)[0] || '', has_pin: !!d.pin_hash, has_passkey: d.passkeys > 0 };
  }

  async function enroll(req, res, emp, { pin }) {
    const p = pinProblem(pin);
    if (p) return { error: p };
    const acc = await db.prepare('SELECT session_version FROM employee_accounts WHERE employee_id = ?').get(emp.id);
    const existing = await current(req);
    if (existing && existing.employee_id === emp.id) {
      await db.prepare('UPDATE employee_devices SET pin_hash = ?, pin_fails = 0, session_version = ? WHERE id = ?').run(hashPassword(String(pin)), acc.session_version, existing.id);
      return { id: existing.id, updated: true };
    }
    // حد أقصى للأجهزة: يُلغى الأقدم استخداماً
    const live = await db.prepare('SELECT id FROM employee_devices WHERE employee_id = ? AND revoked_at IS NULL ORDER BY COALESCE(last_used_at, created_at) ASC').all(emp.id);
    for (const x of live.slice(0, Math.max(0, live.length - (MAX_DEVICES - 1)))) await revoke(emp.id, x.id);
    const id = crypto.randomUUID(); const token = randomToken(32);
    await db.prepare('INSERT INTO employee_devices (id, employee_id, token_hash, name, session_version, pin_hash, pin_fails, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
      .run(id, emp.id, sha256(token), deviceName(req.get('user-agent')), acc.session_version, hashPassword(String(pin)), now(), now());
    setDeviceCookie(res, id, token);
    return { id, updated: false };
  }

  async function pinLogin(req, pin) {
    const d = await current(req);
    if (!d || !d.pin_hash) return { error: 'الدخول السريع غير مفعّل على هذا الجهاز. ادخل بكلمة المرور.', status: 401, reset: true };
    if (!verifyPassword(String(pin || ''), d.pin_hash)) {
      const n = d.pin_fails + 1;
      if (n >= MAX_PIN_FAILS) {
        await db.prepare('UPDATE employee_devices SET pin_hash = NULL, pin_fails = 0 WHERE id = ?').run(d.id);
        return { error: 'أُدخل الرمز خطأً 5 مرات، فأُلغي الرمز على هذا الجهاز. ادخل بكلمة المرور ثم فعّل الرمز من جديد.', status: 423, reset: true };
      }
      await db.prepare('UPDATE employee_devices SET pin_fails = ? WHERE id = ?').run(n, d.id);
      return { error: `الرمز غير صحيح. المتبقي ${MAX_PIN_FAILS - n} ${MAX_PIN_FAILS - n === 1 ? 'محاولة' : 'محاولات'}.`, status: 401 };
    }
    await db.prepare('UPDATE employee_devices SET pin_fails = 0, last_used_at = ? WHERE id = ?').run(now(), d.id);
    return { device: d };
  }

  // ───── البصمة (WebAuthn) ─────
  function setChallenge(res, kind, challenge, extra) {
    const tok = signToken({ k: kind, c: challenge, ...extra, exp: Date.now() + 5 * 60_000 }, config.secret);
    setCookie(res, cookieString(WA_COOKIE, tok, cookieOpts(300)));
  }
  function takeChallenge(req, res, kind) {
    const s = verifyToken(parseCookies(req.headers.cookie)[WA_COOKIE], config.secret);
    setCookie(res, cookieString(WA_COOKIE, '', cookieOpts(0)));
    return s && s.k === kind ? s : null;
  }

  async function passkeyRegisterOptions(req, res, emp) {
    const d = await current(req);
    if (!d || d.employee_id !== emp.id) return { error: 'فعّل الدخول السريع بالرمز السري على هذا الجهاز أولاً.' };
    const { rpID, rpName } = rpOf(req);
    const existing = await db.prepare('SELECT credential_id, transports FROM employee_passkeys WHERE employee_id = ?').all(emp.id);
    const opts = await WA.generateRegistrationOptions({
      rpName, rpID, userName: String(emp.employee_number), userDisplayName: emp.full_name || String(emp.employee_number),
      userID: new TextEncoder().encode('emp-' + emp.id), attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
    });
    setChallenge(res, 'reg', opts.challenge, { d: d.id, e: emp.id });
    return { options: opts };
  }

  async function passkeyRegister(req, res, emp, response) {
    const ch = takeChallenge(req, res, 'reg');
    if (!ch || ch.e !== emp.id) return { error: 'انتهت مهلة التسجيل، أعد المحاولة.' };
    const { rpID, origin } = rpOf(req);
    let v;
    try {
      v = await WA.verifyRegistrationResponse({ response, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    } catch { return { error: 'تعذّر التحقق من البصمة. أعد المحاولة.' }; }
    if (!v.verified || !v.registrationInfo) return { error: 'تعذّر التحقق من البصمة.' };
    const c = v.registrationInfo.credential;
    await db.prepare('DELETE FROM employee_passkeys WHERE device_id = ?').run(ch.d);
    await db.prepare('INSERT INTO employee_passkeys (credential_id, device_id, employee_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(c.id, ch.d, emp.id, Buffer.from(c.publicKey).toString('base64url'), c.counter || 0, JSON.stringify(c.transports || response.response?.transports || []), now());
    return { ok: true };
  }

  async function passkeyLoginOptions(req, res) {
    const d = await current(req);
    if (!d || !d.passkeys) return { error: 'البصمة غير مفعّلة على هذا الجهاز.' };
    const { rpID } = rpOf(req);
    const creds = await db.prepare('SELECT credential_id, transports FROM employee_passkeys WHERE device_id = ?').all(d.id);
    const opts = await WA.generateAuthenticationOptions({ rpID, userVerification: 'required',
      allowCredentials: creds.map((c) => ({ id: c.credential_id, transports: c.transports ? JSON.parse(c.transports) : undefined })) });
    setChallenge(res, 'auth', opts.challenge, { d: d.id });
    return { options: opts };
  }

  async function passkeyLogin(req, res, response) {
    const ch = takeChallenge(req, res, 'auth');
    const d = await current(req);
    if (!ch || !d || ch.d !== d.id) return { error: 'انتهت مهلة التحقق، أعد المحاولة.', status: 401 };
    const cred = await db.prepare('SELECT * FROM employee_passkeys WHERE credential_id = ? AND device_id = ?').get(String(response && response.id || ''), d.id);
    if (!cred) return { error: 'هذه البصمة غير مسجّلة لهذا الجهاز.', status: 401 };
    const { rpID, origin } = rpOf(req);
    let v;
    try {
      v = await WA.verifyAuthenticationResponse({ response, expectedChallenge: ch.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: cred.credential_id, publicKey: Buffer.from(cred.public_key, 'base64url'), counter: Number(cred.counter) || 0,
          transports: cred.transports ? JSON.parse(cred.transports) : undefined } });
    } catch { return { error: 'تعذّر التحقق من البصمة.', status: 401 }; }
    if (!v.verified) return { error: 'تعذّر التحقق من البصمة.', status: 401 };
    await db.prepare('UPDATE employee_passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?').run(v.authenticationInfo.newCounter || 0, now(), cred.credential_id);
    await db.prepare('UPDATE employee_devices SET last_used_at = ?, pin_fails = 0 WHERE id = ?').run(now(), d.id);
    return { device: d };
  }

  async function list(empId, currentId) {
    const rows = await db.prepare(`SELECT d.id, d.name, d.created_at, d.last_used_at, d.pin_hash IS NOT NULL AS has_pin,
        (SELECT COUNT(*) FROM employee_passkeys p WHERE p.device_id = d.id) AS passkeys, a.session_version AS acc_sv, d.session_version
      FROM employee_devices d JOIN employee_accounts a ON a.employee_id = d.employee_id
      WHERE d.employee_id = ? AND d.revoked_at IS NULL ORDER BY COALESCE(d.last_used_at, d.created_at) DESC`).all(empId);
    return rows.filter((r) => r.session_version === r.acc_sv).map((r) => ({ id: r.id, name: r.name, created_at: r.created_at, last_used_at: r.last_used_at,
      has_pin: !!Number(r.has_pin) || r.has_pin === true, has_passkey: Number(r.passkeys) > 0, current: r.id === currentId }));
  }

  async function revoke(empId, id) {
    await db.prepare('DELETE FROM employee_passkeys WHERE device_id = ? AND employee_id = ?').run(id, empId);
    const r = await db.prepare('UPDATE employee_devices SET revoked_at = ?, pin_hash = NULL WHERE id = ? AND employee_id = ? AND revoked_at IS NULL').run(now(), id, empId);
    return r.changes > 0;
  }
  async function revokeAll(empId) {
    await db.prepare('DELETE FROM employee_passkeys WHERE employee_id = ?').run(empId);
    const r = await db.prepare('UPDATE employee_devices SET revoked_at = ?, pin_hash = NULL WHERE employee_id = ? AND revoked_at IS NULL').run(now(), empId);
    return r.changes;
  }
  /** بعد تغيير كلمة المرور من الموظف نفسه: يبقى الجهاز الحالي فقط */
  async function keepOnly(req, empId, newSv) {
    const d = await current(req, { ignoreVersion: true }).catch(() => null);
    const rows = await db.prepare('SELECT id FROM employee_devices WHERE employee_id = ? AND revoked_at IS NULL').all(empId);
    for (const r of rows) if (!d || r.id !== d.id) await revoke(empId, r.id);
    if (d && d.employee_id === empId) await db.prepare('UPDATE employee_devices SET session_version = ? WHERE id = ?').run(newSv, d.id);
  }

  return { current, status, enroll, pinLogin, passkeyRegisterOptions, passkeyRegister, passkeyLoginOptions, passkeyLogin, list, revoke, revokeAll, keepOnly,
    clearDeviceCookie, pinProblem };
}

module.exports = { createDevices, pinProblem, deviceName, DEVICE_COOKIE };
