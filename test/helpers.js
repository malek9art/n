'use strict';
/* أدوات الاختبار: قاعدة بيانات مؤقتة منفصلة + خادم HTTP حقيقي على منفذ عشوائي. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { loadConfig } = require('../server/config');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');
const SurveyLogic = require('../public/assets/survey-logic.js');

const ROOT = path.resolve(__dirname, '..');
const PASSWORD = 'Demo-Pass-2026';

async function pgAdmin(url, sql) {
  const { Client } = require('pg');
  const c = new Client({ connectionString: url });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

/** يبدأ خادماً على قاعدة بيانات مؤقتة؛ seed=true يملؤها ببيانات تجريبية (34 إجابة). */
async function startServer({ seed = true, customers = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-test-'));
  // TEST_PG_URL=postgres://… يشغّل نفس الاختبارات على PostgreSQL في مخطط مؤقت يُحذف بعد الانتهاء
  const pgUrl = process.env.TEST_PG_URL;
  const schema = pgUrl ? 'hs_t_' + Math.random().toString(36).slice(2, 10) : null;
  const dbFile = pgUrl || path.join(dir, 'test.db');
  const env = { ...process.env, ...(pgUrl ? { PG_SCHEMA: schema, PG_SET_SEARCH_PATH: '1' } : {}) };
  if (pgUrl) await pgAdmin(pgUrl, `CREATE SCHEMA ${schema}`);
  if (seed) {
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'scripts', 'seed-demo.js'), `--db=${dbFile}`, ...(customers ? ['--customers'] : [])], { stdio: 'pipe', env });
  }
  const config = loadConfig({ demo: true, dbFile, backupDir: path.join(dir, 'backups'), cookieSecure: false });
  const db = (await openDatabase(dbFile, pgUrl ? { schema, searchPathOption: true } : {}));
  const app = createApp(config, db);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, db, config, dir,
    async close() { await new Promise((r) => server.close(r)); await db.close(); if (pgUrl) await pgAdmin(pgUrl, `DROP SCHEMA ${schema} CASCADE`); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** عميل HTTP بسيط يحتفظ بالكوكيز ورمز CSRF. */
function client(base) {
  const jar = {};
  let csrf = null;
  async function request(method, p, body, { raw = false, headers = {} } = {}) {
    const h = { ...headers };
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) h.cookie = cookie;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (csrf && method !== 'GET' && !('x-csrf-token' in h)) h['x-csrf-token'] = csrf;
    const res = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i); const v = kv.slice(i + 1);
      if (v) jar[k] = v; else delete jar[k];
    }
    if (raw) return res;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text, headers: res.headers };
  }
  return {
    jar,
    setCsrf(t) { csrf = t; },
    get: (p, o) => request('GET', p, undefined, o),
    post: (p, b, o) => request('POST', p, b ?? {}, o),
    patch: (p, b, o) => request('PATCH', p, b ?? {}, o),
    put: (p, b, o) => request('PUT', p, b ?? {}, o),
    del: (p, o) => request('DELETE', p, undefined, o),
  };
}

async function adminLogin(base, username) {
  const c = client(base);
  const r = await c.post('/api/admin/login', { username, password: PASSWORD });
  if (r.status !== 200) throw new Error('login failed: ' + r.text);
  c.setCsrf(r.body.csrf);
  c.user = r.body.user;
  return c;
}

async function employeeLogin(base, number, code) {
  const c = client(base);
  const r = await c.post('/api/employee/verify', { employee_number: number, access_code: code });
  if (r.status === 200) c.setCsrf(r.body.csrf);
  c.verify = r;
  return c;
}

/** يبني إجابات صالحة لكل الأسئلة الظاهرة، مع إمكانية تحديد قيم بعينها. */
function buildAnswers(form, overrides = {}) {
  const answers = {};
  for (const s of form.sections) {
    for (const q of s.questions) {
      if (!SurveyLogic.isVisible(q, answers)) continue;
      if (q.key in overrides) { if (overrides[q.key] !== undefined) answers[q.key] = overrides[q.key]; continue; }
      switch (q.type) {
        case 'rating': answers[q.key] = 4; break;
        case 'single': answers[q.key] = q.options[0].value; break;
        case 'multi': answers[q.key] = [q.options.find((o) => !o.exclusive).value]; break;
        case 'text': case 'textarea': answers[q.key] = 'إجابة اختبار حول ضغط العمل'; break;
        case 'employee': answers[q.key] = form.colleagues[0].id; break;
        case 'profile': answers[q.key] = q.settings && q.settings.field === 'department' ? form.departments[0].id : (q.options && q.options.length ? q.options[0].value : 'موظف اختبار'); break;
        default: break;
      }
    }
  }
  return answers;
}

module.exports = { startServer, client, adminLogin, employeeLogin, buildAnswers, PASSWORD };
