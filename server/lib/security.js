'use strict';
const crypto = require('node:crypto');

// ───────────── كلمات المرور (scrypt + salt، مقارنة زمنية ثابتة) ─────────────
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [algo, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length,
      { N: Number(N), r: Number(r), p: Number(p) });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function passwordProblems(password) {
  const p = String(password || '');
  const problems = [];
  if (p.length < 10) problems.push('يجب ألا تقل كلمة المرور عن 10 أحرف');
  if (!/[A-Za-z؀-ۿ]/.test(p) || !/\d/.test(p)) problems.push('يجب أن تحتوي على أحرف وأرقام');
  return problems;
}

// ───────────── رموز الدخول للموظفين ─────────────
// رمز عشوائي من 8 خانات (دون أحرف ملتبسة). يخزَّن كبصمة HMAC فقط.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateAccessCode(len = 8) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}
function normalizeAccessCode(code) {
  return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}
function hashAccessCode(code, secret) {
  return crypto.createHmac('sha256', secret).update(normalizeAccessCode(code)).digest('hex');
}
function safeEqualHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

// ───────────── رموز مُوقّعة (جلسات الموظفين) ─────────────
function b64url(buf) { return Buffer.from(buf).toString('base64url'); }
function signToken(payload, secret) {
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// ───────────── الكوكيز ─────────────
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

function cookieString(name, value, { maxAge, secure, path = '/', httpOnly = true, sameSite = 'Strict' } = {}) {
  let s = `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=${sameSite}`;
  if (httpOnly) s += '; HttpOnly';
  if (secure) s += '; Secure';
  if (maxAge != null) s += `; Max-Age=${Math.floor(maxAge)}`;
  return s;
}

// ───────────── تحديد معدل الطلبات (في الذاكرة) ─────────────
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of hits) if (v.reset < t) hits.delete(k);
  }, Math.max(windowMs, 60_000)).unref();
  return function limit(key) {
    const t = Date.now();
    let e = hits.get(key);
    if (!e || e.reset < t) { e = { count: 0, reset: t + windowMs }; hits.set(key, e); }
    e.count += 1;
    return { allowed: e.count <= max, retryAfter: Math.ceil((e.reset - t) / 1000) };
  };
}

module.exports = {
  hashPassword, verifyPassword, passwordProblems,
  generateAccessCode, normalizeAccessCode, hashAccessCode, safeEqualHex,
  signToken, verifyToken, randomToken, sha256,
  parseCookies, cookieString, createRateLimiter,
};
