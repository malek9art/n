'use strict';
const express = require('express');
const crypto = require('node:crypto');
const {
  tx, now, getSettings, setSetting, loadStructure, hasResponses, cloneSurvey, createSurveyFromTemplate,
  insertSection, insertQuestion, insertOption,
} = require('../db');
const { SCALES } = require('../db/surveyTemplate');
const {
  hashPassword, verifyPassword, passwordProblems, generateAccessCode, hashAccessCode,
  randomToken, sha256, parseCookies, cookieString, createRateLimiter,
} = require('../lib/security');
const { audit } = require('../lib/audit');
const { computeAnalytics, listResponses, responseDetail, loadDataset } = require('../lib/analytics');
const { buildInsights } = require('../lib/insights');
const llm = require('../lib/llm');
const { buildWorkbook } = require('../lib/exportXlsx');
const { createBackup, listBackups, exportJson } = require('../lib/backup');
const { isMeaningful } = require('../lib/textThemes');
const customers = require('../lib/customers');
const { purgeEmployee } = require('../lib/employees');
const QRCode = require('qrcode');
const { registerHrRoutes } = require('./hr');
const { issuePortalPassword } = require('../lib/portal-accounts');
const { registerAdminRequestRoutes } = require('./hr-requests');
const { registerAdminAttendanceRoutes } = require('./hr-attendance');
const { registerAdminPayrollRoutes } = require('./hr-payroll');
const { registerAdminAssetRoutes } = require('./assets');
const { registerAdminFollowupRoutes } = require('./followups');
const { registerAdminAgentRoutes } = require('./agents');

const COOKIE = 'hs_admin';
const ROLE_LABEL = { owner: 'مالك النظام', manager: 'مدير', analyst: 'محلل' };
// الصلاحيات حسب الدور، ثم تُقيَّد بنطاق المستخدم: الاستبيانات و/أو سجلات العملاء.
const SCOPES = ['surveys', 'customers', 'hr', 'payroll', 'assets', 'agents', 'agent_journal'];
const SCOPE_LABEL = { surveys: 'الاستبيانات والتحليلات', customers: 'سجلات العملاء', hr: 'الموارد البشرية', payroll: 'الرواتب', assets: 'العهد والأصول', agents: 'إدارة المناديب', agent_journal: 'القيود اليدوية والإقفال (المناديب)' };
const SURVEY_PERMS = ['view_analytics', 'view_responses', 'view_identities', 'review_responses', 'export', 'manage_survey', 'insights', 'insights_external'];
// سجل الموظفين والأقسام ورموز الاستبيان: صفحة في مساحة الموارد البشرية، ومتاحة لنطاق الاستبيانات أو الموارد البشرية
const STAFF_PERMS = ['manage_employees'];
const CUSTOMER_PERMS = ['view_customers', 'manage_customers', 'export_customers', 'delete_customers'];
const HR_PERMS = ['view_hr', 'manage_hr', 'manage_portal'];
// الرواتب حساسة: نطاق مستقل يكشف الراتب في العقود ويسمح بتعديله (ويتطلب نطاق الموارد البشرية)
const PAYROLL_PERMS = ['view_salaries', 'manage_salaries'];
// العهد والأصول الثابتة: نطاق مستقل
const ASSET_PERMS = ['view_assets', 'manage_assets'];
// إدارة المناديب (قراءة من نظام المناديب + ربط المندوب بملفه الوظيفي): نطاق مستقل
const AGENT_PERMS = ['view_agents', 'manage_agents', 'export_agents', 'operate_agents'];
// القيود المحاسبية اليدوية والإقفال اليومي: نطاق مستقل يُمنح لكل مستخدم على حدة (ويتطلب نطاق المناديب)
const JOURNAL_PERMS = ['journal_agents'];
const ALL_PERMS = [...SURVEY_PERMS, ...STAFF_PERMS, ...CUSTOMER_PERMS, ...HR_PERMS, ...PAYROLL_PERMS, ...ASSET_PERMS, ...AGENT_PERMS, ...JOURNAL_PERMS, 'view_logs', 'manage_admins', 'manage_settings', 'backup'];
const PERMISSIONS = {
  owner: ['*'],
  manager: ['view_analytics', 'view_responses', 'view_identities', 'review_responses', 'export', 'manage_survey', 'manage_employees', 'insights', 'view_logs', 'view_customers', 'manage_customers', 'export_customers',
    'view_hr', 'manage_hr', 'manage_portal', 'view_salaries', 'manage_salaries', 'view_assets', 'manage_assets', 'view_agents', 'manage_agents', 'export_agents', 'operate_agents', 'journal_agents'],
  analyst: ['view_analytics', 'view_responses', 'insights', 'view_customers', 'view_hr', 'view_assets', 'view_agents'],
};
const DEFAULT_SCOPES = 'surveys,customers';
function parseScopes(v, role) {
  if (role === 'owner') return [...SCOPES];
  const list = String(v == null ? DEFAULT_SCOPES : v).split(',').map((x) => x.trim()).filter((x) => SCOPES.includes(x));
  return SCOPES.filter((x) => list.includes(x));
}
/** Effective permissions: role permissions filtered by the user's scopes (owner has everything). */
function permsOf(role, scopes) {
  if (!PERMISSIONS[role]) return [];
  if (PERMISSIONS[role].includes('*')) return [...ALL_PERMS];
  const sc = parseScopes(scopes, role);
  return PERMISSIONS[role].filter((p) => (STAFF_PERMS.includes(p) ? sc.includes('surveys') || sc.includes('hr')
    : SURVEY_PERMS.includes(p) ? sc.includes('surveys')
    : CUSTOMER_PERMS.includes(p) ? sc.includes('customers')
      : HR_PERMS.includes(p) ? sc.includes('hr')
        : PAYROLL_PERMS.includes(p) ? sc.includes('payroll') && sc.includes('hr')
          : ASSET_PERMS.includes(p) ? sc.includes('assets')
          : AGENT_PERMS.includes(p) ? sc.includes('agents')
          : JOURNAL_PERMS.includes(p) ? sc.includes('agents') && sc.includes('agent_journal')
          : sc.includes('surveys') && sc.includes('customers'))); // general permissions (logs) for users with surveys + customers
}
/** can({role, scopes}, perm) */
const can = (admin, perm) => !!admin && permsOf(admin.role, admin.scopes).includes(perm);
const userOut = (u) => {
  const scopes = parseScopes(u.scopes, u.role);
  return { id: u.id, username: u.username, full_name: u.full_name, role: u.role, role_label: ROLE_LABEL[u.role], scopes, scope_labels: scopes.map((x) => SCOPE_LABEL[x]), permissions: permsOf(u.role, u.scopes) };
};

// ───────────── input helpers ─────────────
class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const bad = (msg, extra) => new HttpError(400, msg, extra);

function str(v, { max = 500, required = false, name = 'الحقل' } = {}) {
  if (v == null || v === '') { if (required) throw bad(`${name} مطلوب`); return null; }
  if (typeof v !== 'string' && typeof v !== 'number') throw bad(`${name} غير صالح`);
  const s = String(v).trim();
  if (required && !s) throw bad(`${name} مطلوب`);
  if (s.length > max) throw bad(`${name} أطول من المسموح (${max})`);
  return s || null;
}
function int(v, { name = 'الرقم', min = -Infinity, max = Infinity, required = false } = {}) {
  if (v == null || v === '') { if (required) throw bad(`${name} مطلوب`); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} غير صالح`);
  return n;
}
function oneOf(v, list, name = 'القيمة') {
  if (!list.includes(v)) throw bad(`${name} غير صالحة`);
  return v;
}
function isoOrNull(v, name) {
  if (v == null || v === '') return null;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw bad(`${name} غير صالح`);
  return new Date(t).toISOString();
}
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

function createAdminRouter({ db, config }) {
  const router = express.Router();
  const loginLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 20 });
  const DUMMY_HASH = hashPassword(randomToken(16));

  // ───────────── auth ─────────────
  async function loadSession(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const s = (await db.prepare(`SELECT s.*, a.username, a.full_name, a.role, a.scopes, a.is_active FROM admin_sessions s
                          JOIN admin_users a ON a.id = s.admin_id WHERE s.id = ?`).get(sha256(token)));
    if (!s || !s.is_active || s.expires_at < now()) return null;
    return s;
  }

  async function requireAdmin(req, res, next) {
    const s = (await loadSession(req));
    if (!s) return res.status(401).json({ error: 'يرجى تسجيل الدخول.' });
    if (!['GET', 'HEAD'].includes(req.method)) {
      const a = Buffer.from(req.get('x-csrf-token') || '');
      const b = Buffer.from(s.csrf_token);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).json({ error: 'طلب غير صالح (CSRF).' });
    }
    req.admin = { id: s.admin_id, username: s.username, full_name: s.full_name, role: s.role, scopes: s.scopes, sessionId: s.id, csrf: s.csrf_token };
    next();
  }

  const need = (perm) => (req, res, next) => (can(req.admin, perm) ? next() : res.status(403).json({ error: 'ليست لديك صلاحية لهذا الإجراء.' }));
  const wrap = (fn) => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } };

  // فحص الجلسة عند فتح اللوحة: يرد 200 دائماً (authenticated=false بدل 401) حتى لا تظهر أخطاء شبكة في وحدة التحكم قبل تسجيل الدخول
  router.get('/session', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const s = (await loadSession(req));
    if (!s) return res.json({ authenticated: false, demo: config.demo });
    const admin = { id: s.admin_id, username: s.username, full_name: s.full_name, role: s.role, scopes: s.scopes };
    res.json({ authenticated: true, csrf: s.csrf_token, demo: config.demo, user: userOut(admin) });
  }));

  router.post('/login', wrap(async (req, res) => {
    const lim = loginLimiter(`login:${req.ip}`);
    if (!lim.allowed) return res.status(429).json({ error: 'محاولات كثيرة، حاول لاحقاً.' });
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const user = username ? (await db.prepare('SELECT * FROM admin_users WHERE lower(username) = lower(?)').get(username)) : null;
    if (user && user.locked_until && user.locked_until > now()) {
      verifyPassword(password, DUMMY_HASH);
      (await audit(db, req, 'login_locked', { entityType: 'admin', entityId: user.id, details: { username } }));
      return res.status(423).json({ error: 'الحساب مقفل مؤقتاً بسبب محاولات فاشلة متكررة. حاول بعد 15 دقيقة.' });
    }
    const ok = user ? verifyPassword(password, user.password_hash) : verifyPassword(password, DUMMY_HASH);
    if (!user || !ok || !user.is_active) {
      if (user) {
        const attempts = user.failed_attempts + 1;
        const locked = attempts >= 5 ? new Date(Date.now() + 15 * 60_000).toISOString() : null;
        (await db.prepare('UPDATE admin_users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(locked ? 0 : attempts, locked, user.id));
      }
      (await audit(db, req, 'login_failed', { entityType: 'admin', entityId: user?.id ?? null, details: { username: username.slice(0, 60) } }));
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
    }
    const token = randomToken(32);
    const csrf = randomToken(24);
    const expires = new Date(Date.now() + config.adminSessionHours * 3600_000).toISOString();
    (await db.prepare(`INSERT INTO admin_sessions (id, admin_id, csrf_token, ip, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(sha256(token), user.id, csrf, req.ip, String(req.get('user-agent') || '').slice(0, 200), now(), expires));
    (await db.prepare('UPDATE admin_users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(now(), user.id));
    (await db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(now()));
    req.admin = { id: user.id, username: user.username };
    (await audit(db, req, 'login', { entityType: 'admin', entityId: user.id }));
    res.setHeader('Set-Cookie', cookieString(COOKIE, token, { maxAge: config.adminSessionHours * 3600, secure: config.cookieSecure }));
    res.json({ csrf, user: userOut(user) });
  }));

  router.use(requireAdmin);

  router.post('/logout', wrap(async (req, res) => {
    (await db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(req.admin.sessionId));
    (await audit(db, req, 'logout', { entityType: 'admin', entityId: req.admin.id }));
    res.setHeader('Set-Cookie', cookieString(COOKIE, '', { maxAge: 0, secure: config.cookieSecure }));
    res.json({ ok: true });
  }));

  router.get('/me', (req, res) => {
    res.json({
      csrf: req.admin.csrf, demo: config.demo,
      user: userOut(req.admin),
    });
  });

  router.post('/me/password', wrap(async (req, res) => {
    const user = (await db.prepare('SELECT * FROM admin_users WHERE id = ?').get(req.admin.id));
    if (!verifyPassword(String(req.body?.current_password || ''), user.password_hash)) throw bad('كلمة المرور الحالية غير صحيحة');
    const problems = passwordProblems(req.body?.new_password);
    if (problems.length) throw bad(problems.join('، '));
    (await db.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.new_password), req.admin.id));
    (await db.prepare('DELETE FROM admin_sessions WHERE admin_id = ? AND id != ?').run(req.admin.id, req.admin.sessionId));
    (await audit(db, req, 'password_changed', { entityType: 'admin', entityId: req.admin.id }));
    res.json({ ok: true });
  }));

  // ───────────── surveys ─────────────
  async function getSurvey(id) {
    const s = (await db.prepare('SELECT * FROM surveys WHERE id = ?').get(Number(id)));
    if (!s) throw new HttpError(404, 'الاستبيان غير موجود');
    return s;
  }

  async function surveySummary(s) {
    const responses = (await db.prepare('SELECT COUNT(*) c FROM survey_responses WHERE survey_id = ?').get(s.id)).c;
    const participants = (await db.prepare('SELECT COUNT(*) c FROM survey_participations WHERE survey_id = ?').get(s.id)).c;
    return { ...s, responses, participants, settings: (await getSettings(db, s.id)) };
  }

  router.get('/surveys', need('view_analytics'), async (req, res) => {
    const rows = (await db.prepare('SELECT * FROM surveys ORDER BY id DESC').all());
    res.json({ items: await Promise.all(rows.map(surveySummary)), employees: (await db.prepare('SELECT COUNT(*) c FROM employees WHERE is_active = 1').get()).c });
  });

  router.post('/surveys', need('manage_survey'), wrap(async (req, res) => {
    const from = int(req.body?.clone_from, { name: 'الاستبيان المصدر', min: 1 });
    const title = str(req.body?.title, { max: 200, name: 'العنوان' });
    const id = from ? (await cloneSurvey(db, from, { createdBy: req.admin.id, title })) : (await createSurveyFromTemplate(db, { title, createdBy: req.admin.id }));
    (await audit(db, req, from ? 'survey_cloned' : 'survey_created', { entityType: 'survey', entityId: id, details: { from } }));
    res.status(201).json((await surveySummary((await getSurvey(id)))));
  }));

  router.get('/surveys/:id', need('view_analytics'), wrap(async (req, res) => {
    res.json((await surveySummary((await getSurvey(req.params.id)))));
  }));

  router.patch('/surveys/:id', need('manage_survey'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const b = req.body || {};
    const changes = {};
    if ('title' in b) changes.title = str(b.title, { max: 200, required: true, name: 'العنوان' });
    if ('description' in b) changes.description = str(b.description, { max: 2000, name: 'الوصف' });
    if ('starts_at' in b) changes.starts_at = isoOrNull(b.starts_at, 'تاريخ البداية');
    if ('ends_at' in b) changes.ends_at = isoOrNull(b.ends_at, 'تاريخ النهاية');
    const startsAt = 'starts_at' in changes ? changes.starts_at : s.starts_at;
    const endsAt = 'ends_at' in changes ? changes.ends_at : s.ends_at;
    if (startsAt && endsAt && startsAt >= endsAt) throw bad('يجب أن يكون تاريخ النهاية بعد تاريخ البداية');
    if ('identity_mode' in b) {
      oneOf(b.identity_mode, ['confidential', 'anonymous'], 'نوع الهوية');
      if (b.identity_mode !== s.identity_mode && (await hasResponses(db, s.id))) throw bad('لا يمكن تغيير سياسة الهوية بعد استلام إجابات. أنشئ نسخة جديدة من الاستبيان.');
      changes.identity_mode = b.identity_mode;
    }
    if ('status' in b) changes.status = oneOf(b.status, ['draft', 'open', 'closed', 'archived'], 'الحالة');

    (await tx(db, async (db) => {
      if (changes.status === 'open') {
        // استبيان واحد مفتوح في كل وقت لتوضيح ما يراه الموظفون
        const others = (await db.prepare("SELECT id FROM surveys WHERE status = 'open' AND id != ?").all(s.id));
        for (const o of others) {
          (await db.prepare("UPDATE surveys SET status = 'closed', updated_at = ? WHERE id = ?").run(now(), o.id));
          (await audit(db, req, 'survey_auto_closed', { entityType: 'survey', entityId: o.id }));
        }
      }
      const keys = Object.keys(changes);
      if (keys.length) {
        (await db.prepare(`UPDATE surveys SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
          .run(...keys.map((k) => changes[k]), now(), s.id));
      }
      if (b.settings && typeof b.settings === 'object') {
        const st = b.settings;
        if ('verification_mode' in st) (await setSetting(db, s.id, 'verification_mode', oneOf(st.verification_mode, ['code', 'number'], 'طريقة التحقق')));
        if ('estimated_minutes' in st) (await setSetting(db, s.id, 'estimated_minutes', int(st.estimated_minutes, { min: 1, max: 120, name: 'المدة' })));
        if ('min_group_size' in st) (await setSetting(db, s.id, 'min_group_size', int(st.min_group_size, { min: 1, max: 20, name: 'الحد الأدنى للمجموعة' })));
        if ('welcome_text' in st) (await setSetting(db, s.id, 'welcome_text', str(st.welcome_text, { max: 600, name: 'نص الترحيب' }) || ''));
      }
    }));
    const action = changes.status ? `survey_${changes.status}` : 'survey_updated';
    (await audit(db, req, action, { entityType: 'survey', entityId: s.id, details: { fields: [...Object.keys(changes), ...(b.settings ? Object.keys(b.settings).map((k) => `settings.${k}`) : [])] } }));
    res.json((await surveySummary((await getSurvey(s.id)))));
  }));

  router.delete('/surveys/:id', need('manage_survey'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    if ((await hasResponses(db, s.id))) throw bad('لا يمكن حذف استبيان يحتوي على إجابات. يمكنك أرشفته بدلاً من ذلك.');
    (await db.prepare('DELETE FROM surveys WHERE id = ?').run(s.id));
    (await audit(db, req, 'survey_deleted', { entityType: 'survey', entityId: s.id, details: { title: s.title } }));
    res.json({ ok: true });
  }));

  router.get('/surveys/:id/live', need('view_analytics'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const participants = (await db.prepare('SELECT COUNT(*) c FROM survey_participations WHERE survey_id = ?').get(s.id)).c;
    const employees = (await db.prepare('SELECT COUNT(*) c FROM employees WHERE is_active = 1').get()).c;
    const last = (await db.prepare('SELECT MAX(submitted_at) t FROM survey_responses WHERE survey_id = ?').get(s.id)).t;
    res.json({ participants, employees, rate: employees ? Math.round((participants / employees) * 1000) / 10 : 0, last_submission: last, status: s.status });
  }));

  // ───────────── structure management ─────────────
  router.get('/surveys/:id/structure', need('view_analytics'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    res.json({ survey_id: s.id, has_responses: (await hasResponses(db, s.id)), scales: SCALES, sections: (await loadStructure(db, s.id, { includeInactive: true })) });
  }));

  const QUESTION_TYPES = ['rating', 'single', 'multi', 'text', 'textarea', 'employee'];

  function parseOptions(list) {
    if (!Array.isArray(list)) throw bad('الخيارات غير صالحة');
    if (list.length > 30) throw bad('عدد الخيارات كبير جداً');
    const seen = new Set();
    return list.map((o, i) => {
      const label = str(o?.label, { max: 200, required: true, name: `نص الخيار ${i + 1}` });
      let value = str(o?.value, { max: 60, name: 'قيمة الخيار' }) || `opt_${randomToken(4).toLowerCase()}`;
      value = value.replace(/[^\w-]/g, '_');
      if (seen.has(value)) throw bad('قيم الخيارات يجب أن تكون فريدة');
      seen.add(value);
      return { value, label, description: str(o?.description, { max: 200, name: 'وصف الخيار' }), exclusive: bool(o?.exclusive) };
    });
  }

  async function parseShowIf(v, surveyId) {
    if (v == null || v === '') return null;
    if (typeof v !== 'object') throw bad('شرط الظهور غير صالح');
    const q = (await db.prepare('SELECT key FROM survey_questions WHERE survey_id = ? AND key = ?').get(surveyId, String(v.question || '')));
    if (!q) throw bad('السؤال المرتبط بشرط الظهور غير موجود');
    const op = oneOf(v.op, ['answered', 'selected_employee', 'eq', 'neq', 'in', 'includes'], 'شرط الظهور');
    return { question: q.key, op, value: v.value ?? undefined };
  }

  router.post('/surveys/:id/sections', need('manage_survey'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const title = str(req.body?.title, { max: 200, required: true, name: 'عنوان المحور' });
    const max = (await db.prepare('SELECT COALESCE(MAX(sort_order), -1) m FROM survey_sections WHERE survey_id = ?').get(s.id)).m;
    const id = (await insertSection(db, s.id, { key: `sec_${randomToken(5).toLowerCase().replace(/[^a-z0-9]/g, '')}`, title, description: str(req.body?.description, { max: 1000, name: 'الوصف' }), icon: 'list' }, max + 1));
    (await audit(db, req, 'section_created', { entityType: 'section', entityId: id, details: { survey_id: s.id } }));
    res.status(201).json({ id });
  }));

  router.patch('/sections/:sid', need('manage_survey'), wrap(async (req, res) => {
    const sec = (await db.prepare('SELECT * FROM survey_sections WHERE id = ?').get(Number(req.params.sid)));
    if (!sec) throw new HttpError(404, 'المحور غير موجود');
    const b = req.body || {};
    const title = 'title' in b ? str(b.title, { max: 200, required: true, name: 'العنوان' }) : sec.title;
    const description = 'description' in b ? str(b.description, { max: 1000, name: 'الوصف' }) : sec.description;
    const isActive = 'is_active' in b ? (bool(b.is_active) ? 1 : 0) : sec.is_active;
    (await db.prepare('UPDATE survey_sections SET title = ?, description = ?, is_active = ? WHERE id = ?').run(title, description, isActive, sec.id));
    (await audit(db, req, 'section_updated', { entityType: 'section', entityId: sec.id }));
    res.json({ ok: true });
  }));

  router.delete('/sections/:sid', need('manage_survey'), wrap(async (req, res) => {
    const sec = (await db.prepare('SELECT * FROM survey_sections WHERE id = ?').get(Number(req.params.sid)));
    if (!sec) throw new HttpError(404, 'المحور غير موجود');
    if ((await hasResponses(db, sec.survey_id))) {
      (await db.prepare('UPDATE survey_sections SET is_active = 0 WHERE id = ?').run(sec.id));
      (await audit(db, req, 'section_deactivated', { entityType: 'section', entityId: sec.id }));
      return res.json({ ok: true, soft: true, message: 'تم إخفاء المحور مع الاحتفاظ بإجاباته السابقة.' });
    }
    (await db.prepare('DELETE FROM survey_sections WHERE id = ?').run(sec.id));
    (await audit(db, req, 'section_deleted', { entityType: 'section', entityId: sec.id, details: { title: sec.title } }));
    res.json({ ok: true });
  }));

  router.post('/surveys/:id/sections/reorder', need('manage_survey'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const ids = req.body?.ids;
    if (!Array.isArray(ids)) throw bad('ترتيب غير صالح');
    (await tx(db, async (db) => { for (const [i, id] of ids.entries()) await db.prepare('UPDATE survey_sections SET sort_order = ? WHERE id = ? AND survey_id = ?').run(i, Number(id), s.id); }));
    (await audit(db, req, 'sections_reordered', { entityType: 'survey', entityId: s.id }));
    res.json({ ok: true });
  }));

  router.post('/sections/:sid/questions', need('manage_survey'), wrap(async (req, res) => {
    const sec = (await db.prepare('SELECT * FROM survey_sections WHERE id = ?').get(Number(req.params.sid)));
    if (!sec) throw new HttpError(404, 'المحور غير موجود');
    const b = req.body || {};
    const type = oneOf(b.type, QUESTION_TYPES, 'نوع السؤال');
    const q = {
      key: `q_${randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      text: str(b.text, { max: 500, required: true, name: 'نص السؤال' }),
      help_text: str(b.help_text, { max: 500, name: 'النص المساعد' }),
      type,
      scale: type === 'rating' ? oneOf(b.scale || 'satisfaction', Object.keys(SCALES), 'المقياس') : null,
      is_required: bool(b.is_required),
      reverse_scored: type === 'rating' && bool(b.reverse_scored),
      show_if: (await parseShowIf(b.show_if, sec.survey_id)),
      settings: { category: b.category && ['suggestion', 'problem', 'comment', 'strength'].includes(b.category) ? b.category : undefined },
      options: ['single', 'multi'].includes(type) ? parseOptions(b.options || []) : [],
    };
    if (['single', 'multi'].includes(type) && q.options.length < 2) throw bad('أضف خيارين على الأقل');
    const max = (await db.prepare('SELECT COALESCE(MAX(sort_order), -1) m FROM survey_questions WHERE section_id = ?').get(sec.id)).m;
    const id = (await tx(db, async (db) => (await insertQuestion(db, sec.survey_id, sec.id, q, max + 1))));
    (await audit(db, req, 'question_created', { entityType: 'question', entityId: id, details: { survey_id: sec.survey_id } }));
    res.status(201).json({ id });
  }));

  router.patch('/questions/:qid', need('manage_survey'), wrap(async (req, res) => {
    const q = (await db.prepare('SELECT * FROM survey_questions WHERE id = ?').get(Number(req.params.qid)));
    if (!q) throw new HttpError(404, 'السؤال غير موجود');
    const locked = (await hasResponses(db, q.survey_id));
    const b = req.body || {};
    const upd = {};
    if ('text' in b) upd.text = str(b.text, { max: 500, required: true, name: 'نص السؤال' });
    if ('help_text' in b) upd.help_text = str(b.help_text, { max: 500, name: 'النص المساعد' });
    if ('is_required' in b) upd.is_required = bool(b.is_required) ? 1 : 0;
    if ('is_active' in b) upd.is_active = bool(b.is_active) ? 1 : 0;
    if ('show_if' in b) upd.show_if = b.show_if ? JSON.stringify((await parseShowIf(b.show_if, q.survey_id))) : null;
    if ('section_id' in b) {
      const target = (await db.prepare('SELECT id FROM survey_sections WHERE id = ? AND survey_id = ?').get(Number(b.section_id), q.survey_id));
      if (!target) throw bad('المحور غير صالح');
      upd.section_id = target.id;
    }
    if ('type' in b && b.type !== q.type) {
      if (locked) throw bad('لا يمكن تغيير نوع السؤال بعد استلام إجابات.');
      if (q.type === 'profile') throw bad('لا يمكن تغيير نوع أسئلة البيانات الوظيفية.');
      upd.type = oneOf(b.type, QUESTION_TYPES, 'نوع السؤال');
    }
    if ('scale' in b && b.scale !== q.scale) {
      if (locked) throw bad('لا يمكن تغيير المقياس بعد استلام إجابات.');
      upd.scale = oneOf(b.scale, Object.keys(SCALES), 'المقياس');
    }
    if ('reverse_scored' in b) {
      if (locked && (bool(b.reverse_scored) ? 1 : 0) !== q.reverse_scored) throw bad('لا يمكن تغيير اتجاه المقياس بعد استلام إجابات.');
      upd.reverse_scored = bool(b.reverse_scored) ? 1 : 0;
    }
    (await tx(db, async (db) => {
      const keys = Object.keys(upd);
      if (keys.length) (await db.prepare(`UPDATE survey_questions SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => upd[k]), q.id));
      if (Array.isArray(b.options)) {
        const opts = parseOptions(b.options);
        const existing = (await db.prepare('SELECT * FROM survey_options WHERE question_id = ?').all(q.id));
        const newValues = new Set(opts.map((o) => o.value));
        const removed = existing.filter((o) => !newValues.has(o.value));
        if (locked && removed.length) throw bad('لا يمكن حذف خيارات بعد استلام إجابات؛ يمكنك تعديل نصوصها أو إضافة خيارات جديدة.');
        for (const o of removed) (await db.prepare('DELETE FROM survey_options WHERE id = ?').run(o.id));
        for (const [i, o] of opts.entries()) {
          const ex = existing.find((e) => e.value === o.value);
          if (ex) (await db.prepare('UPDATE survey_options SET label = ?, description = ?, is_exclusive = ?, sort_order = ? WHERE id = ?').run(o.label, o.description, o.exclusive ? 1 : 0, i, ex.id));
          else (await insertOption(db, q.id, o, i));
        }
      }
    }));
    (await audit(db, req, 'question_updated', { entityType: 'question', entityId: q.id, details: { fields: Object.keys(upd).concat(Array.isArray(b.options) ? ['options'] : []) } }));
    res.json({ ok: true });
  }));

  router.delete('/questions/:qid', need('manage_survey'), wrap(async (req, res) => {
    const q = (await db.prepare('SELECT * FROM survey_questions WHERE id = ?').get(Number(req.params.qid)));
    if (!q) throw new HttpError(404, 'السؤال غير موجود');
    const dependents = (await db.prepare('SELECT key FROM survey_questions WHERE survey_id = ? AND show_if LIKE ?').all(q.survey_id, `%"question":"${q.key}"%`));
    if ((await hasResponses(db, q.survey_id))) {
      (await db.prepare('UPDATE survey_questions SET is_active = 0 WHERE id = ?').run(q.id));
      (await audit(db, req, 'question_deactivated', { entityType: 'question', entityId: q.id }));
      return res.json({ ok: true, soft: true, message: 'تم إخفاء السؤال مع الاحتفاظ بإجاباته السابقة.' });
    }
    if (dependents.length) throw bad('توجد أسئلة يعتمد ظهورها على هذا السؤال. عدّل شرط ظهورها أولاً.');
    (await db.prepare('DELETE FROM survey_questions WHERE id = ?').run(q.id));
    (await audit(db, req, 'question_deleted', { entityType: 'question', entityId: q.id, details: { text: q.text.slice(0, 120) } }));
    res.json({ ok: true });
  }));

  router.post('/sections/:sid/questions/reorder', need('manage_survey'), wrap(async (req, res) => {
    const sec = (await db.prepare('SELECT * FROM survey_sections WHERE id = ?').get(Number(req.params.sid)));
    if (!sec) throw new HttpError(404, 'المحور غير موجود');
    const ids = req.body?.ids;
    if (!Array.isArray(ids)) throw bad('ترتيب غير صالح');
    (await tx(db, async (db) => { for (const [i, id] of ids.entries()) await db.prepare('UPDATE survey_questions SET sort_order = ? WHERE id = ? AND section_id = ?').run(i, Number(id), sec.id); }));
    (await audit(db, req, 'questions_reordered', { entityType: 'section', entityId: sec.id }));
    res.json({ ok: true });
  }));

  // ───────────── analytics ─────────────
  router.get('/surveys/:id/analytics', need('view_analytics'), wrap(async (req, res) => {
    (await getSurvey(req.params.id));
    res.json((await computeAnalytics(db, Number(req.params.id))));
  }));

  router.get('/surveys/:id/responses', need('view_responses'), wrap(async (req, res) => {
    (await getSurvey(req.params.id));
    const f = req.query;
    const filters = {
      q: str(f.q, { max: 100 }), department: f.department ? int(f.department, { min: 1 }) : null,
      satisfaction: f.satisfaction ? oneOf(String(f.satisfaction), ['1', '2', '3', '4', '5', 'low', 'mid', 'high'], 'مستوى الرضا') : null,
      from: f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from) ? f.from : null,
      to: f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to) ? f.to : null,
      status: f.status ? oneOf(String(f.status), ['new', 'reviewed', 'follow_up'], 'الحالة') : null,
      qkey: str(f.qkey, { max: 60 }), qvalue: str(f.qvalue, { max: 60 }), theme: str(f.theme, { max: 40 }),
      page: f.page, page_size: f.page_size,
    };
    res.json((await listResponses(db, Number(req.params.id), filters, { canSeeIdentity: can(req.admin, 'view_identities') })));
  }));

  router.get('/responses/:rid', need('view_responses'), wrap(async (req, res) => {
    const d = (await responseDetail(db, Number(req.params.rid), { canSeeIdentity: can(req.admin, 'view_identities') }));
    if (!d) throw new HttpError(404, 'الإجابة غير موجودة');
    (await audit(db, req, 'response_viewed', { entityType: 'response', entityId: d.id, details: { identity_visible: d.identity_visible } }));
    res.json(d);
  }));

  router.patch('/responses/:rid', need('review_responses'), wrap(async (req, res) => {
    const r = (await db.prepare('SELECT id FROM survey_responses WHERE id = ?').get(Number(req.params.rid)));
    if (!r) throw new HttpError(404, 'الإجابة غير موجودة');
    const status = oneOf(req.body?.review_status, ['new', 'reviewed', 'follow_up'], 'حالة المراجعة');
    const note = str(req.body?.review_note, { max: 2000, name: 'الملاحظة' });
    (await db.prepare('UPDATE survey_responses SET review_status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?').run(status, note, req.admin.id, now(), r.id));
    (await audit(db, req, 'response_reviewed', { entityType: 'response', entityId: r.id, details: { status } }));
    res.json({ ok: true });
  }));

  // ───────────── insights ─────────────
  router.get('/surveys/:id/insights', need('view_analytics'), wrap(async (req, res) => {
    (await getSurvey(req.params.id));
    const rows = (await db.prepare(`SELECT i.*, a.full_name AS created_by_name FROM ai_insights i LEFT JOIN admin_users a ON a.id = i.created_by
                             WHERE i.survey_id = ? AND i.id IN (SELECT MAX(id) FROM ai_insights WHERE survey_id = ? GROUP BY source)`).all(Number(req.params.id), Number(req.params.id)));
    const global = (await getSettings(db, 0));
    const out = { external: { configured: llm.isConfigured(), enabled: global.ai_external_enabled === '1', model: llm.MODEL, allowed: can(req.admin, 'insights_external') || can(req.admin, 'manage_settings') } };
    for (const r of rows) out[r.source] = { ...JSON.parse(r.content), id: r.id, created_at: r.created_at, created_by_name: r.created_by_name };
    res.json(out);
  }));

  router.post('/surveys/:id/insights', need('insights'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const source = oneOf(req.body?.source || 'rules', ['rules', 'llm'], 'نوع التحليل');
    const analytics = (await computeAnalytics(db, s.id));
    const rules = buildInsights(analytics);
    let content = rules;
    if (source === 'llm') {
      const global = (await getSettings(db, 0));
      if (!can(req.admin, 'insights_external')) throw new HttpError(403, 'التحليل الخارجي متاح لمالك النظام فقط.');
      if (global.ai_external_enabled !== '1') throw new HttpError(403, 'التحليل عبر خدمة خارجية غير مفعّل. فعّله من الإعدادات بعد الموافقة الإدارية.');
      if (!llm.isConfigured()) throw new HttpError(400, 'لم يتم ضبط مفتاح ANTHROPIC_API_KEY على الخادم.');
      if (rules.data_sufficiency.level === 'insufficient') throw bad(rules.data_sufficiency.message);
      const ds = (await loadDataset(db, s.id));
      const textItems = [];
      for (const q of ds.questions.filter((x) => (x.type === 'text' || x.type === 'textarea') && x.settings.analytics !== 'nomination_reason')) {
        for (const r of ds.responses) {
          const t = r.answers[q.key];
          if (typeof t === 'string' && isMeaningful(t)) textItems.push({ text: t, questionText: q.text });
        }
      }
      const names = (await db.prepare('SELECT full_name FROM employees').all()).map((e) => e.full_name);
      try {
        content = await llm.generateLLMInsights({ analytics, ruleInsights: rules, textItems, employeeNames: names });
      } catch (err) {
        (await audit(db, req, 'insights_external_failed', { entityType: 'survey', entityId: s.id, details: { message: String(err.message).slice(0, 200) } }));
        throw new HttpError(err.status && err.status < 600 ? 502 : 502, `تعذّر التحليل عبر الخدمة الخارجية: ${err.message}`);
      }
    }
    const r = (await db.prepare('INSERT INTO ai_insights (survey_id, source, content, response_count, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(s.id, source, JSON.stringify(content), analytics.totals.responses, req.admin.id));
    (await audit(db, req, source === 'llm' ? 'insights_external_generated' : 'insights_generated', { entityType: 'survey', entityId: s.id, details: { responses: analytics.totals.responses } }));
    res.status(201).json({ ...content, id: Number(r.lastInsertRowid), created_at: now(), created_by_name: req.admin.full_name });
  }));

  // ───────────── export & report ─────────────
  router.get('/surveys/:id/export.xlsx', need('export'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const analytics = (await computeAnalytics(db, s.id));
    const latest = (await db.prepare("SELECT content FROM ai_insights WHERE survey_id = ? AND source = 'rules' ORDER BY id DESC LIMIT 1").get(s.id));
    const insights = latest ? JSON.parse(latest.content) : buildInsights(analytics);
    const buf = await buildWorkbook(db, s.id, analytics, insights, { canSeeIdentity: can(req.admin, 'view_identities') });
    (await audit(db, req, 'export_excel', { entityType: 'survey', entityId: s.id, details: { identities: can(req.admin, 'view_identities') && s.identity_mode === 'confidential' } }));
    const name = `survey-${s.id}-v${s.version}-${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(Buffer.from(buf));
  }));

  router.get('/surveys/:id/report', need('view_analytics'), wrap(async (req, res) => {
    const s = (await getSurvey(req.params.id));
    const analytics = (await computeAnalytics(db, s.id));
    const latest = (await db.prepare("SELECT content, created_at FROM ai_insights WHERE survey_id = ? AND source = 'rules' ORDER BY id DESC LIMIT 1").get(s.id));
    const insights = latest && JSON.parse(latest.content).response_count === analytics.totals.responses ? JSON.parse(latest.content) : buildInsights(analytics);
    (await audit(db, req, 'export_pdf_report', { entityType: 'survey', entityId: s.id }));
    res.json({ analytics, insights, generated_by: req.admin.full_name });
  }));

  // ───────────── departments ─────────────
  router.get('/departments', (req, res, next) => ((can(req.admin, 'view_analytics') || can(req.admin, 'manage_employees') || can(req.admin, 'view_hr')) ? next() : res.status(403).json({ error: 'ليست لديك صلاحية لهذا الإجراء.' })), async (req, res) => {
    res.json({ items: (await db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.is_active = 1) AS employees
                                  FROM departments d ORDER BY d.kind, d.name`).all()) });
  });
  router.post('/departments', need('manage_employees'), wrap(async (req, res) => {
    const name = str(req.body?.name, { max: 120, required: true, name: 'الاسم' });
    const kind = oneOf(req.body?.kind || 'department', ['department', 'branch'], 'النوع');
    if ((await db.prepare('SELECT 1 FROM departments WHERE name = ?').get(name))) throw bad('الاسم مستخدم مسبقاً');
    const r = (await db.prepare('INSERT INTO departments (name, kind) VALUES (?, ?)').run(name, kind));
    (await audit(db, req, 'department_created', { entityType: 'department', entityId: Number(r.lastInsertRowid), details: { name } }));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  }));
  router.patch('/departments/:did', need('manage_employees'), wrap(async (req, res) => {
    const d = (await db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(req.params.did)));
    if (!d) throw new HttpError(404, 'غير موجود');
    const name = 'name' in (req.body || {}) ? str(req.body.name, { max: 120, required: true, name: 'الاسم' }) : d.name;
    const kind = 'kind' in (req.body || {}) ? oneOf(req.body.kind, ['department', 'branch'], 'النوع') : d.kind;
    const active = 'is_active' in (req.body || {}) ? (bool(req.body.is_active) ? 1 : 0) : d.is_active;
    if (name !== d.name && (await db.prepare('SELECT 1 FROM departments WHERE name = ? AND id != ?').get(name, d.id))) throw bad('الاسم مستخدم مسبقاً');
    (await db.prepare('UPDATE departments SET name = ?, kind = ?, is_active = ? WHERE id = ?').run(name, kind, active, d.id));
    (await audit(db, req, 'department_updated', { entityType: 'department', entityId: d.id }));
    res.json({ ok: true });
  }));
  router.delete('/departments/:did', need('manage_employees'), wrap(async (req, res) => {
    const d = (await db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(req.params.did)));
    if (!d) throw new HttpError(404, 'غير موجود');
    const used = (await db.prepare('SELECT (SELECT COUNT(*) FROM employees WHERE department_id = ?) + (SELECT COUNT(*) FROM survey_responses WHERE department_id = ?) c').get(d.id, d.id)).c;
    if (used) {
      (await db.prepare('UPDATE departments SET is_active = 0 WHERE id = ?').run(d.id));
      (await audit(db, req, 'department_deactivated', { entityType: 'department', entityId: d.id }));
      return res.json({ ok: true, soft: true, message: 'القسم مرتبط بموظفين أو إجابات، لذلك تم إيقافه بدلاً من حذفه.' });
    }
    (await db.prepare('DELETE FROM departments WHERE id = ?').run(d.id));
    (await audit(db, req, 'department_deleted', { entityType: 'department', entityId: d.id, details: { name: d.name } }));
    res.json({ ok: true });
  }));

  // ───────────── employees ─────────────
  router.get('/employees', need('manage_employees'), wrap(async (req, res) => {
    const surveyId = req.query.survey ? int(req.query.survey, { min: 1 }) : null;
    const rows = (await db.prepare(`SELECT e.id, e.employee_number, e.full_name, e.job_title, e.department_id, e.is_active,
                               e.access_code_hash IS NOT NULL AS has_code, e.access_code_set_at, d.name AS department_name,
                               (SELECT 1 FROM employee_accounts a WHERE a.employee_id = e.id) AS has_account,
                               ${surveyId ? '(SELECT 1 FROM survey_participations p WHERE p.employee_id = e.id AND p.survey_id = ?)' : 'NULL'} AS participated
                             FROM employees e LEFT JOIN departments d ON d.id = e.department_id
                             ORDER BY e.is_active DESC, d.name, e.full_name`).all(...(surveyId ? [surveyId] : [])));
    res.json({ items: rows.map((r) => ({ ...r, has_code: !!r.has_code, has_account: !!r.has_account, is_active: !!r.is_active, participated: !!r.participated })) });
  }));

  async function upsertDepartmentByName(name) {
    if (!name) return null;
    const d = (await db.prepare('SELECT id FROM departments WHERE name = ?').get(name));
    if (d) return d.id;
    return Number((await db.prepare('INSERT INTO departments (name, kind) VALUES (?, ?)').run(name, /فرع/.test(name) ? 'branch' : 'department')).lastInsertRowid);
  }

  router.post('/employees', need('manage_employees'), wrap(async (req, res) => {
    const b = req.body || {};
    const number = str(b.employee_number, { max: 40, required: true, name: 'الرقم الوظيفي' });
    const name = str(b.full_name, { max: 120, required: true, name: 'الاسم' });
    if ((await db.prepare('SELECT 1 FROM employees WHERE employee_number = ? COLLATE NOCASE').get(number))) throw bad('الرقم الوظيفي مستخدم مسبقاً');
    const deptId = b.department_id ? int(b.department_id, { min: 1, name: 'القسم' }) : null;
    if (deptId && !(await db.prepare('SELECT 1 FROM departments WHERE id = ?').get(deptId))) throw bad('القسم غير موجود');
    const code = generateAccessCode();
    const r = (await db.prepare('INSERT INTO employees (employee_number, full_name, job_title, department_id, access_code_hash, access_code_set_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(number, name, str(b.job_title, { max: 120, name: 'المسمى' }), deptId, hashAccessCode(code, config.secret), now()));
    const id = Number(r.lastInsertRowid);
    (await audit(db, req, 'employee_created', { entityType: 'employee', entityId: id }));
    let portal = null;
    if (bool(b.create_portal) && can(req.admin, 'manage_portal')) {
      portal = { employee_number: number, full_name: name, temp_password: (await issuePortalPassword(db, id)).password };
      (await audit(db, req, 'portal_account_create', { entityType: 'employee', entityId: id }));
    }
    res.status(201).json({ id, access_code: code, portal });
  }));

  router.patch('/employees/:eid', need('manage_employees'), wrap(async (req, res) => {
    const e = (await db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(req.params.eid)));
    if (!e) throw new HttpError(404, 'الموظف غير موجود');
    const b = req.body || {};
    const number = 'employee_number' in b ? str(b.employee_number, { max: 40, required: true, name: 'الرقم الوظيفي' }) : e.employee_number;
    if (number !== e.employee_number && (await db.prepare('SELECT 1 FROM employees WHERE employee_number = ? COLLATE NOCASE AND id != ?').get(number, e.id))) throw bad('الرقم الوظيفي مستخدم مسبقاً');
    const deptId = 'department_id' in b ? (b.department_id ? int(b.department_id, { min: 1, name: 'القسم' }) : null) : e.department_id;
    (await db.prepare('UPDATE employees SET employee_number = ?, full_name = ?, job_title = ?, department_id = ?, is_active = ?, updated_at = ? WHERE id = ?')
      .run(number, 'full_name' in b ? str(b.full_name, { max: 120, required: true, name: 'الاسم' }) : e.full_name,
        'job_title' in b ? str(b.job_title, { max: 120, name: 'المسمى' }) : e.job_title, deptId,
        'is_active' in b ? (bool(b.is_active) ? 1 : 0) : e.is_active, now(), e.id));
    (await audit(db, req, 'employee_updated', { entityType: 'employee', entityId: e.id }));
    res.json({ ok: true });
  }));

  router.delete('/employees/:eid', need('manage_employees'), wrap(async (req, res) => {
    const e = (await db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(req.params.eid)));
    if (!e) throw new HttpError(404, 'الموظف غير موجود');
    const hrData = (await db.prepare('SELECT (SELECT COUNT(*) FROM hr_contracts WHERE employee_id = ?) + (SELECT COUNT(*) FROM hr_documents WHERE employee_id = ?) c').get(e.id, e.id)).c;
    if (Number(hrData)) throw bad('لهذا الموظف ملف في الموارد البشرية (عقود أو مستندات)، لذلك لا يمكن حذفه نهائياً. أوقفه من التعديل بدلاً من ذلك.');
    const custody = (await db.prepare('SELECT COUNT(*) c FROM asset_custody WHERE employee_id = ?').get(e.id)).c;
    if (Number(custody)) throw bad('لهذا الموظف سجل عهد، لذلك لا يمكن حذفه نهائياً. أوقفه من التعديل بدلاً من ذلك.');
    // حذف نهائي: لا يُعتمد أي تحليل لموظف محذوف (إجاباته المرتبطة به وترشيحاته تُحذف معه)
    const r = (await tx(db, async (db) => purgeEmployee(db, e.id)));
    (await audit(db, req, 'employee_deleted', { entityType: 'employee', entityId: e.id, details: { employee_number: e.employee_number, ...r } }));
    res.json({ ok: true, purged: r });
  }));

  /** Regenerates access codes. Codes are returned once (only hashes are stored). */
  router.post('/employees/access-codes', need('manage_employees'), wrap(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : null;
    const onlyMissing = bool(req.body?.only_missing);
    let rows = (await db.prepare(`SELECT e.id, e.employee_number, e.full_name, e.access_code_hash, d.name AS department FROM employees e
                           LEFT JOIN departments d ON d.id = e.department_id WHERE e.is_active = 1 ORDER BY d.name, e.full_name`).all());
    if (ids) rows = rows.filter((r) => ids.includes(r.id));
    if (onlyMissing) rows = rows.filter((r) => !r.access_code_hash);
    const out = (await tx(db, async (db) => {
      const list = [];
      for (const r of rows) {
        const code = generateAccessCode();
        (await db.prepare('UPDATE employees SET access_code_hash = ?, access_code_set_at = ? WHERE id = ?').run(hashAccessCode(code, config.secret), now(), r.id));
        list.push({ id: r.id, employee_number: r.employee_number, full_name: r.full_name, department: r.department, access_code: code });
      }
      return list;
    }));
    (await audit(db, req, 'access_codes_generated', { entityType: 'employee', details: { count: out.length, only_missing: onlyMissing } }));
    res.json({ items: out });
  }));

  /** CSV import: employee_number, full_name, job_title, department */
  router.post('/employees/import', need('manage_employees'), wrap(async (req, res) => {
    const csv = String(req.body?.csv || '');
    if (!csv.trim()) throw bad('الملف فارغ');
    if (csv.length > 2_000_000) throw bad('الملف كبير جداً');
    const lines = csv.replace(/^\ufeff/, '').split(/\r?\n/).filter((l) => l.trim());
    const parse = (line) => {
      const out = []; let cur = ''; let q = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
        else if (c === '"') q = true;
        else if (c === ',' || c === ';' || c === '\t') { out.push(cur.trim()); cur = ''; }
        else cur += c;
      }
      out.push(cur.trim());
      return out;
    };
    let start = 0;
    const header = parse(lines[0]).map((h) => h.toLowerCase());
    if (header.some((h) => /employee_number|الرقم|full_name|الاسم/.test(h))) start = 1;
    let created = 0; let updated = 0; const errors = []; const newCodes = [];
    (await tx(db, async (db) => {
      for (let i = start; i < lines.length; i++) {
        const [number, name, title, dept] = parse(lines[i]);
        if (!number || !name) { errors.push({ line: i + 1, error: 'الرقم الوظيفي والاسم مطلوبان' }); continue; }
        if (number.length > 40 || name.length > 120 || (title || '').length > 120 || (dept || '').length > 120) { errors.push({ line: i + 1, error: 'قيمة أطول من المسموح' }); continue; }
        const deptId = (await upsertDepartmentByName(dept || null));
        const ex = (await db.prepare('SELECT id FROM employees WHERE employee_number = ? COLLATE NOCASE').get(number));
        if (ex) {
          (await db.prepare('UPDATE employees SET full_name = ?, job_title = ?, department_id = COALESCE(?, department_id), is_active = 1, updated_at = ? WHERE id = ?').run(name, title || null, deptId, now(), ex.id));
          updated++;
        } else {
          const code = generateAccessCode();
          (await db.prepare('INSERT INTO employees (employee_number, full_name, job_title, department_id, access_code_hash, access_code_set_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(number, name, title || null, deptId, hashAccessCode(code, config.secret), now()));
          newCodes.push({ employee_number: number, full_name: name, department: dept || '', access_code: code });
          created++;
        }
      }
    }));
    (await audit(db, req, 'employees_imported', { entityType: 'employee', details: { created, updated, errors: errors.length } }));
    res.json({ created, updated, errors, new_codes: newCodes });
  }));

  // ───────────── admin users (owner) ─────────────
  /** يقبل مصفوفة أو نصاً مفصولاً بفواصل؛ المالك يملك كل النطاقات دائماً. */
  function scopesIn(v, role) {
    if (role === 'owner') return SCOPES.join(',');
    const raw = Array.isArray(v) ? v : String(v == null ? '' : v).split(',');
    const list = raw.map((x) => String(x).trim()).filter(Boolean);
    if (list.some((x) => !SCOPES.includes(x))) throw bad('نطاق الصلاحية غير صالح');
    const out = SCOPES.filter((x) => list.includes(x));
    if (!out.length) throw bad('اختر نطاق صلاحية واحداً على الأقل');
    if (out.includes('payroll') && !out.includes('hr')) throw bad('نطاق الرواتب يتطلب نطاق الموارد البشرية');
    if (out.includes('agent_journal') && !out.includes('agents')) throw bad('نطاق القيود اليدوية يتطلب نطاق إدارة المناديب');
    return out.join(',');
  }
  router.get('/admins', need('manage_admins'), async (req, res) => {
    res.json({ items: (await db.prepare('SELECT id, username, full_name, role, scopes, is_active, last_login_at, created_at FROM admin_users ORDER BY id').all())
      .map((u) => ({ ...u, is_active: !!u.is_active, role_label: ROLE_LABEL[u.role], scopes: parseScopes(u.scopes, u.role), scope_labels: parseScopes(u.scopes, u.role).map((x) => SCOPE_LABEL[x]) })) });
  });
  router.post('/admins', need('manage_admins'), wrap(async (req, res) => {
    const b = req.body || {};
    const username = str(b.username, { max: 60, required: true, name: 'اسم المستخدم' });
    if (!/^[A-Za-z0-9._-]{3,60}$/.test(username)) throw bad('اسم المستخدم: أحرف إنجليزية وأرقام فقط (3 أحرف على الأقل)');
    if ((await db.prepare('SELECT 1 FROM admin_users WHERE lower(username) = lower(?)').get(username))) throw bad('اسم المستخدم مستخدم مسبقاً');
    const problems = passwordProblems(b.password);
    if (problems.length) throw bad(problems.join('، '));
    const role = oneOf(b.role, ['owner', 'manager', 'analyst'], 'الدور');
    const scopes = scopesIn(b.scopes, role);
    const r = (await db.prepare('INSERT INTO admin_users (username, full_name, password_hash, role, scopes) VALUES (?, ?, ?, ?, ?)')
      .run(username, str(b.full_name, { max: 120, required: true, name: 'الاسم' }), hashPassword(b.password), role, scopes));
    (await audit(db, req, 'admin_created', { entityType: 'admin', entityId: Number(r.lastInsertRowid), details: { username, role, scopes } }));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  }));
  router.patch('/admins/:aid', need('manage_admins'), wrap(async (req, res) => {
    const u = (await db.prepare('SELECT * FROM admin_users WHERE id = ?').get(Number(req.params.aid)));
    if (!u) throw new HttpError(404, 'المستخدم غير موجود');
    const b = req.body || {};
    const role = 'role' in b ? oneOf(b.role, ['owner', 'manager', 'analyst'], 'الدور') : u.role;
    const active = 'is_active' in b ? (bool(b.is_active) ? 1 : 0) : u.is_active;
    const scopes = 'scopes' in b || role !== u.role ? scopesIn('scopes' in b ? b.scopes : u.scopes, role) : u.scopes;
    if (u.id === req.admin.id && (role !== u.role || !active || scopes !== parseScopes(u.scopes, u.role).join(','))) throw bad('لا يمكنك تغيير دورك أو نطاقك أو إيقاف حسابك بنفسك');
    if (u.role === 'owner' && (role !== 'owner' || !active)) {
      const owners = (await db.prepare("SELECT COUNT(*) c FROM admin_users WHERE role = 'owner' AND is_active = 1").get()).c;
      if (owners <= 1) throw bad('يجب أن يبقى مالك واحد نشط على الأقل');
    }
    let pass = u.password_hash;
    if (b.password) {
      const problems = passwordProblems(b.password);
      if (problems.length) throw bad(problems.join('، '));
      pass = hashPassword(b.password);
    }
    (await db.prepare('UPDATE admin_users SET full_name = ?, role = ?, scopes = ?, is_active = ?, password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?')
      .run('full_name' in b ? str(b.full_name, { max: 120, required: true, name: 'الاسم' }) : u.full_name, role, scopes, active, pass, u.id));
    if (!active || b.password || role !== u.role) (await db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(u.id));
    (await audit(db, req, 'admin_updated', { entityType: 'admin', entityId: u.id, details: { role, scopes, is_active: !!active, password_reset: !!b.password } }));
    res.json({ ok: true });
  }));

  // ───────────── logs, settings, backups ─────────────
  router.get('/logs', need('view_logs'), wrap(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const size = 50;
    const action = str(req.query.action, { max: 60 });
    const where = action ? 'WHERE action = ?' : '';
    const params = action ? [action] : [];
    const total = (await db.prepare(`SELECT COUNT(*) c FROM admin_activity_logs ${where}`).get(...params)).c;
    const items = (await db.prepare(`SELECT * FROM admin_activity_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, size, (page - 1) * size));
    const actions = (await db.prepare('SELECT DISTINCT action FROM admin_activity_logs ORDER BY action').all()).map((r) => r.action);
    res.json({ total, page, pages: Math.max(1, Math.ceil(total / size)), items, actions });
  }));

  router.get('/settings', need('manage_settings'), async (req, res) => {
    res.json({ settings: (await getSettings(db, 0)), llm: { configured: llm.isConfigured(), model: llm.MODEL }, backups: config.remoteDb ? [] : listBackups(config.backupDir).slice(0, 20), remote_db: !!config.remoteDb, demo: config.demo });
  });
  router.patch('/settings', need('manage_settings'), wrap(async (req, res) => {
    const b = req.body || {};
    if ('ai_external_enabled' in b) {
      const enable = bool(b.ai_external_enabled);
      if (enable && !bool(b.consent)) throw bad('يجب تأكيد الموافقة الإدارية على إرسال البيانات المجمّعة والمجهّلة إلى الخدمة الخارجية');
      (await setSetting(db, 0, 'ai_external_enabled', enable ? '1' : '0'));
      (await setSetting(db, 0, 'ai_external_consent_by', enable ? req.admin.full_name : ''));
      (await setSetting(db, 0, 'ai_external_consent_at', enable ? now() : ''));
      (await audit(db, req, enable ? 'ai_external_enabled' : 'ai_external_disabled', { entityType: 'settings' }));
    }
    res.json({ settings: (await getSettings(db, 0)) });
  }));
  router.get('/backups/export.json', need('backup'), wrap(async (req, res) => {
    const data = await exportJson(db);
    (await audit(db, req, 'backup_created', { entityType: 'backup', details: { file: 'export.json' } }));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hudhaifa-export-${new Date().toISOString().slice(0, 10)}.json"`);
    res.send(JSON.stringify(data));
  }));
  router.post('/backups', need('backup'), wrap(async (req, res) => {
    if (config.remoteDb) throw bad('قاعدة البيانات سحابية: استخدم «تصدير نسخة البيانات» لتنزيل نسخة.');
    const r = (await createBackup(db, config.backupDir, { label: 'manual' }));
    (await audit(db, req, 'backup_created', { entityType: 'backup', details: { file: require('node:path').basename(r.file), size: r.size } }));
    res.status(201).json({ name: require('node:path').basename(r.file), size: r.size });
  }));

  // ───────────── customers: account applications & archive ─────────────
  const cid = (v) => int(v, { name: 'رقم السجل', min: 1, required: true });
  const custErr = (fn) => wrap(async (req, res, next) => {
    try { return await fn(req, res, next); } catch (e) {
      if (e instanceof customers.CustomerError) throw new HttpError(e.status === 422 ? 400 : e.status, e.message, e.fields ? { fields: e.fields } : undefined);
      throw e;
    }
  });

  /** فلاتر سجلات العملاء من الرابط — دالة واحدة للقائمة وتصدير Excel وتقرير PDF حتى تتطابق النتائج دائماً. */
  function customerFilters(q) {
    const f = { q: q.q ? String(q.q) : '', status: q.status ? String(q.status) : '', account_type: q.account_type ? String(q.account_type) : '',
      branch: q.branch ? int(q.branch, { min: 1 }) : null, from: q.from ? isoOrNull(q.from, 'التاريخ') : null, to: q.to ? String(q.to).slice(0, 10) : null };
    if (f.status && f.status !== 'open') oneOf(f.status, Object.keys(customers.STATUS_LABEL), 'الحالة');
    if (f.account_type) oneOf(f.account_type, ['individual', 'business'], 'نوع الحساب');
    if (f.to && Number.isNaN(Date.parse(f.to))) throw bad('التاريخ غير صالح');
    return f;
  }

  router.get('/customers', need('view_customers'), wrap(async (req, res) => {
    const f = { ...customerFilters(req.query), page: req.query.page, page_size: req.query.page_size };
    res.json({ ...(await customers.listApplications(db, f)), stats: (await customers.stats(db)), form_open: (await getSettings(db, 0)).accounts_form_open === '1', branches: (await customers.listBranches(db)) });
  }));

  router.get('/customers/export.xlsx', need('export_customers'), wrap(async (req, res) => {
    const f = customerFilters(req.query); // كانت تتجاهل الفرع والتاريخ فيختلف الملف عن القائمة المعروضة
    const { buffer, count } = await customers.buildCustomersWorkbook(db, f);
    (await audit(db, req, 'customers_exported', { entityType: 'customer', details: { count, status: f.status || 'all' } }));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="customers-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.send(Buffer.from(buffer));
  }));

  /** بيانات تقرير PDF لعدة سجلات (حسب الفلاتر). full=1 يضيف الملف الكامل لكل عميل (حتى 150 سجلاً). */
  router.get('/customers/report', need('export_customers'), wrap(async (req, res) => {
    const q = req.query;
    const f = customerFilters(q);
    const full = bool(q.full);
    const limit = full ? 150 : 2000;
    const list = await customers.listApplications(db, { ...f, page: 1, page_size: 100000 });
    if (list.total > limit) throw bad(`عدد السجلات (${list.total}) أكبر من الحد المسموح للتقرير (${limit}). ضيّق الفلاتر${full ? ' أو اختر الجدول المختصر' : ''}.`);
    let items = list.items;
    if (full) {
      const out = [];
      for (const it of items) out.push(await customers.getApplication(db, it.id));
      items = out;
    }
    const branchName = f.branch ? ((await db.prepare('SELECT name FROM departments WHERE id = ?').get(f.branch)) || {}).name : null;
    (await audit(db, req, 'customers_pdf', { entityType: 'customer', details: { count: items.length, full, status: f.status || 'all' } }));
    res.json({ generated_at: now(), generated_by: req.admin.full_name, full, filters: { ...f, branch_name: branchName, status_label: f.status === 'open' ? 'بانتظار الإجراء' : (customers.STATUS_LABEL[f.status] || null) },
      stats: await customers.stats(db), total: list.total, items });
  }));

  router.post('/customers/form-status', need('manage_customers'), wrap(async (req, res) => {
    const open = bool(req.body?.open);
    (await setSetting(db, 0, 'accounts_form_open', open ? '1' : '0'));
    (await audit(db, req, open ? 'accounts_form_opened' : 'accounts_form_closed', { entityType: 'settings' }));
    res.json({ form_open: open });
  }));

  router.post('/customers', need('manage_customers'), custErr(async (req, res) => {
    const b = req.body || {};
    if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) throw bad('صيغة الطلب غير صحيحة');
    const r = (await customers.createApplication(db, { data: b.data, documents: b.documents, source: 'staff', ip: req.ip, adminId: req.admin.id }));
    (await audit(db, req, 'customer_created', { entityType: 'customer', entityId: r.id, details: { reference: r.reference } }));
    res.status(201).json(r);
  }));

  router.get('/customers/:cid', need('view_customers'), wrap(async (req, res) => {
    const d = (await customers.getApplication(db, cid(req.params.cid)));
    if (!d) throw new HttpError(404, 'السجل غير موجود');
    (await audit(db, req, 'customer_viewed', { entityType: 'customer', entityId: d.id, details: { reference: d.reference } }));
    res.json({ ...d, can_manage: can(req.admin, 'manage_customers'), can_delete: can(req.admin, 'delete_customers') });
  }));

  router.patch('/customers/:cid', need('manage_customers'), custErr(async (req, res) => {
    const b = req.body || {};
    const id = cid(req.params.cid);
    const r = (await customers.updateStatus(db, id, { status: String(b.status || ''), account_number: b.account_number, note: b.note }, req.admin.id));
    (await audit(db, req, 'customer_status_changed', { entityType: 'customer', entityId: id, details: r }));
    res.json({ ok: true, ...r });
  }));

  // تعديل بيانات السجل وتصحيحها
  router.get('/customers/:cid/data', need('manage_customers'), wrap(async (req, res) => {
    const d = await customers.getApplicationData(db, cid(req.params.cid));
    if (!d) throw new HttpError(404, 'السجل غير موجود');
    res.json({ ...d, branches: await customers.listBranches(db) });
  }));
  router.put('/customers/:cid/data', need('manage_customers'), custErr(async (req, res) => {
    const id = cid(req.params.cid);
    const r = await customers.updateData(db, id, req.body && req.body.data, req.admin.id);
    if (r.changed) await audit(db, req, 'customer_data_edited', { entityType: 'customer', entityId: id, details: { fields: r.fields } });
    res.json({ ok: true, ...r });
  }));

  // حفظ نسخة معدّلة من صورة مستند (من محرر الصور) — يبقى الأصل محفوظاً كما هو
  router.post('/customers/:cid/documents/:did/edited', need('manage_customers'), custErr(async (req, res) => {
    const id = cid(req.params.cid);
    const src = await db.prepare('SELECT id, kind, label, mime FROM customer_documents WHERE id = ? AND application_id = ?').get(int(req.params.did, { min: 1, required: true }), id);
    if (!src) throw new HttpError(404, 'المستند غير موجود');
    if (!/^image\//.test(src.mime)) throw bad('يمكن تعديل الصور فقط');
    const decoded = customers.decodeDocument(req.body?.document, 'document');
    if (!/^image\//.test(decoded.mime)) throw bad('الملف المعدّل يجب أن يكون صورة');
    const base = String(src.label || customers.FILE_LABEL[src.kind] || 'مستند').replace(/\s*\(معدّلة(?: \d+)?\)$/, '');
    const label = (base + ' (معدّلة)').slice(0, 120);
    const ops = Array.isArray(req.body?.operations) ? req.body.operations.filter((x) => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 40)) : [];
    const docId = await tx(db, async (db) => {
      const d = await customers.insertDocument(db, id, src.kind, label, decoded, req.admin.id);
      await customers.addEvent(db, id, 'document_edited', { adminId: req.admin.id, note: `${base}${ops.length ? ' — ' + ops.join('، ') : ''} (الأصل محفوظ)` });
      await db.prepare('UPDATE customer_applications SET updated_at = ? WHERE id = ?').run(now(), id);
      return d;
    });
    await audit(db, req, 'customer_document_edited', { entityType: 'customer', entityId: id, details: { source: src.id, document: docId } });
    res.status(201).json({ id: docId });
  }));

  /** يُسجّل فتح رسالة واتساب للعميل (الإرسال الفعلي يتم من تطبيق واتساب لدى الموظف). */
  router.post('/customers/:cid/whatsapp', need('manage_customers'), wrap(async (req, res) => {
    const id = cid(req.params.cid);
    const a = (await db.prepare('SELECT reference, status, whatsapp, phone FROM customer_applications WHERE id = ?').get(id));
    if (!a) throw new HttpError(404, 'السجل غير موجود');
    const status = str(req.body?.status, { max: 20 }) || a.status;
    (await customers.addEvent(db, id, 'whatsapp_sent', { adminId: req.admin.id, note: `رسالة واتساب بحالة الطلب: ${customers.STATUS_LABEL[status] || status}` }));
    (await audit(db, req, 'customer_whatsapp_sent', { entityType: 'customer', entityId: id, details: { reference: a.reference, status } }));
    res.json({ ok: true });
  }));

  router.delete('/customers/:cid', need('delete_customers'), wrap(async (req, res) => {
    const id = cid(req.params.cid);
    const a = (await db.prepare('SELECT reference, full_name FROM customer_applications WHERE id = ?').get(id));
    if (!a) throw new HttpError(404, 'السجل غير موجود');
    (await db.prepare('DELETE FROM customer_applications WHERE id = ?').run(id));
    (await audit(db, req, 'customer_deleted', { entityType: 'customer', entityId: id, details: { reference: a.reference } }));
    res.json({ ok: true });
  }));

  router.post('/customers/:cid/documents', need('manage_customers'), custErr(async (req, res) => {
    const id = cid(req.params.cid);
    if (!(await db.prepare('SELECT 1 FROM customer_applications WHERE id = ?').get(id))) throw new HttpError(404, 'السجل غير موجود');
    const kinds = Object.keys(customers.FILE_LABEL).concat('other');
    const kind = oneOf(String(req.body?.kind || 'other'), kinds, 'نوع المستند');
    const label = str(req.body?.label, { max: 120, name: 'وصف المستند' }) || customers.FILE_LABEL[kind] || 'مستند إضافي';
    const decoded = customers.decodeDocument(req.body?.document, 'document');
    const docId = (await tx(db, async (db) => {
      const d = (await customers.insertDocument(db, id, kind, label, decoded, req.admin.id));
      (await customers.addEvent(db, id, 'document_added', { adminId: req.admin.id, note: label }));
      (await db.prepare('UPDATE customer_applications SET updated_at = ? WHERE id = ?').run(now(), id));
      return d;
    }));
    (await audit(db, req, 'customer_document_added', { entityType: 'customer', entityId: id, details: { document: docId, label } }));
    res.status(201).json({ id: docId });
  }));

  router.get('/customers/:cid/documents/:did', need('view_customers'), wrap(async (req, res) => {
    const id = cid(req.params.cid);
    const d = (await db.prepare('SELECT * FROM customer_documents WHERE id = ? AND application_id = ?').get(int(req.params.did, { min: 1, required: true }), id));
    if (!d) throw new HttpError(404, 'المستند غير موجود');
    (await audit(db, req, 'customer_document_viewed', { entityType: 'customer', entityId: id, details: { document: d.id } }));
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[d.mime];
    res.setHeader('Content-Type', d.mime);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${d.kind}-${id}.${ext}"`);
    res.send(Buffer.from(d.content));
  }));

  // ───────────── الموارد البشرية ─────────────
  registerHrRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int, bool });
  registerAdminRequestRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int, bool });
  registerAdminAttendanceRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int });
  registerAdminPayrollRoutes(router, { db, need, wrap, HttpError, bad, str, int });
  registerAdminAssetRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int, bool });
  registerAdminFollowupRoutes(router, { db, config, can, wrap, HttpError, bad, str });
  registerAdminAgentRoutes(router, { db, need, wrap, HttpError, bad, int });

  // رمز QR لروابط المشاركة (يُولَّد على الخادم، بلا خدمات خارجية)
  router.get('/qr.svg', wrap(async (req, res) => {
    const text = str(req.query.text, { max: 500, required: true, name: 'النص' });
    if (!/^https?:\/\//.test(text)) throw bad('رابط غير صالح');
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, color: { dark: '#082D59', light: '#FFFFFF' }, errorCorrectionLevel: 'M' });
    res.type('image/svg+xml').send(svg);
  }));

  // errors
  router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    console.error('[admin] error:', err);
    res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم.' });
  });

  return router;
}

module.exports = { createAdminRouter, PERMISSIONS, can, permsOf, SCOPES };
