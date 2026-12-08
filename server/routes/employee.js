'use strict';
const express = require('express');
const crypto = require('node:crypto');
const SurveyLogic = require('../../public/assets/survey-logic');
const { saveSubmission, SubmissionError } = require('../lib/submission');
const { SCALES } = require('../db/surveyTemplate');
const { getSettings, loadStructure } = require('../db');
const {
  hashAccessCode, safeEqualHex, signToken, verifyToken, randomToken,
  parseCookies, cookieString, createRateLimiter,
} = require('../lib/security');

const COOKIE = 'hs_emp';

/** The survey employees currently see: the most recent survey whose status is "open". */
async function currentSurvey(db) {
  return (await db.prepare("SELECT * FROM surveys WHERE status = 'open' ORDER BY id DESC LIMIT 1").get()) || null;
}

function availability(survey) {
  if (!survey) return { state: 'none', message: 'لا يوجد استبيان متاح حالياً.' };
  const t = Date.now();
  if (survey.starts_at && Date.parse(survey.starts_at) > t) return { state: 'scheduled', message: 'سيُفتح الاستبيان قريباً.', starts_at: survey.starts_at };
  if (survey.ends_at && Date.parse(survey.ends_at) < t) return { state: 'ended', message: 'انتهت فترة الاستبيان. شكراً لاهتمامك.' };
  return { state: 'open' };
}

function privacyText(survey) {
  if (survey.identity_mode === 'anonymous') {
    return {
      mode: 'anonymous',
      title: 'استبيان مجهول الهوية',
      points: [
        'نستخدم رقمك الوظيفي فقط للتحقق من أنك موظف ولمنع تكرار المشاركة.',
        'لا تُحفظ إجاباتك مرتبطة باسمك أو رقمك الوظيفي، ويُسجَّل فقط أنك شاركت.',
        'تُحفظ بيانات القسم ومدة الخدمة مع الإجابات لأغراض التحليل المجمّع فقط، ولا تُعرض نتائج المجموعات الصغيرة.',
        'لا يطّلع أي موظف على إجابات غيره.',
      ],
    };
  }
  return {
    mode: 'confidential',
    title: 'استبيان سري (غير مجهول الهوية)',
    points: [
      'إجاباتك مرتبطة باسمك حتى تتمكن الإدارة من متابعة المشكلات الفردية ومعالجتها عند الحاجة.',
      'لا يطّلع على الإجابات الفردية إلا المخوّلون من الإدارة، وكل اطلاع يُسجَّل في سجل العمليات.',
      'تُعرض النتائج العامة بصورة مجمّعة، ولا يطّلع أي موظف على إجابات غيره.',
      'الهدف هو تحسين بيئة العمل، ولن تُستخدم الإجابات أو ترشيحات الزملاء أساساً لأي إجراء تأديبي.',
    ],
  };
}

function publicStructure(sections) {
  return sections.map((s) => ({
    key: s.key, title: s.title, description: s.description, icon: s.icon,
    questions: s.questions.map((q) => ({
      key: q.key, text: q.text, help_text: q.help_text, type: q.type, scale: q.scale,
      is_required: q.is_required, show_if: q.show_if,
      settings: { field: q.settings.field, layout: q.settings.layout, size: q.settings.size },
      options: q.options.map((o) => ({ value: o.value, label: o.label, description: o.description, icon: o.icon, exclusive: o.exclusive })),
    })),
  }));
}

function createEmployeeRouter({ db, config }) {
  const router = express.Router();
  const limitIp = createRateLimiter({ windowMs: 15 * 60_000, max: 20 });
  const limitNumber = createRateLimiter({ windowMs: 15 * 60_000, max: 6 });

  function session(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    return verifyToken(token, config.secret);
  }

  async function requireEmployee(req, res, next) {
    const s = session(req);
    if (!s) return res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً.' });
    if (req.method !== 'GET') {
      const header = req.get('x-csrf-token') || '';
      const a = Buffer.from(header); const b = Buffer.from(s.csrf);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).json({ error: 'طلب غير صالح (CSRF).' });
    }
    const employee = (await db.prepare(`SELECT e.*, d.name AS department_name FROM employees e
                                 LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ? AND e.is_active = 1`).get(s.eid));
    const survey = (await db.prepare('SELECT * FROM surveys WHERE id = ?').get(s.sid));
    if (!employee || !survey) return res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مجدداً.' });
    req.emp = { session: s, employee, survey };
    next();
  }

  router.get('/survey', async (req, res) => {
    const survey = (await currentSurvey(db));
    const avail = availability(survey);
    if (!survey) return res.json({ available: false, ...avail });
    const settings = (await getSettings(db, survey.id));
    const sections = (await loadStructure(db, survey.id));
    res.json({
      available: avail.state === 'open', ...avail,
      survey: {
        id: survey.id, title: survey.title, description: survey.description,
        ends_at: survey.ends_at, starts_at: survey.starts_at,
        estimated_minutes: Number(settings.estimated_minutes) || 12,
        welcome_text: settings.welcome_text,
        verification_mode: settings.verification_mode,
        sections: sections.map((s) => ({ title: s.title, icon: s.icon })),
        question_count: sections.reduce((n, s) => n + s.questions.length, 0),
      },
      privacy: privacyText(survey),
    });
  });

  router.post('/verify', async (req, res) => {
    const ipCheck = limitIp(`ip:${req.ip}`);
    if (!ipCheck.allowed) return res.status(429).json({ error: `محاولات كثيرة. حاول بعد ${Math.ceil(ipCheck.retryAfter / 60)} دقيقة.` });
    const survey = (await currentSurvey(db));
    const avail = availability(survey);
    if (avail.state !== 'open') return res.status(403).json({ error: avail.message });
    const number = String(req.body?.employee_number || '').trim();
    const code = String(req.body?.access_code || '');
    if (!number || number.length > 40) return res.status(400).json({ error: 'أدخل الرقم الوظيفي.' });
    const numCheck = limitNumber(`num:${number.toLowerCase()}`);
    if (!numCheck.allowed) return res.status(429).json({ error: `محاولات كثيرة لهذا الرقم. حاول بعد ${Math.ceil(numCheck.retryAfter / 60)} دقيقة.` });

    const settings = (await getSettings(db, survey.id));
    const employee = (await db.prepare(`SELECT e.*, d.name AS department_name FROM employees e
                                 LEFT JOIN departments d ON d.id = e.department_id
                                 WHERE e.employee_number = ? COLLATE NOCASE AND e.is_active = 1`).get(number));
    let ok = !!employee;
    if (settings.verification_mode !== 'number') {
      const given = hashAccessCode(code, config.secret);
      ok = ok && !!employee.access_code_hash && safeEqualHex(given, employee.access_code_hash);
    }
    if (!ok) return res.status(401).json({ error: 'بيانات الدخول غير صحيحة. تأكد من الرقم الوظيفي ورمز الدخول.' });

    const already = !!(await db.prepare('SELECT 1 FROM survey_participations WHERE survey_id = ? AND employee_id = ?').get(survey.id, employee.id));
    const csrf = randomToken(18);
    const maxAge = config.employeeSessionMinutes * 60;
    const token = signToken({ eid: employee.id, sid: survey.id, csrf, exp: Date.now() + maxAge * 1000 }, config.secret);
    res.setHeader('Set-Cookie', cookieString(COOKIE, token, { maxAge, secure: config.cookieSecure }));
    res.json({
      csrf,
      already_submitted: already,
      employee: {
        id: employee.id, full_name: employee.full_name, employee_number: employee.employee_number,
        job_title: employee.job_title, department_id: employee.department_id, department_name: employee.department_name,
      },
    });
  });

  router.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', cookieString(COOKIE, '', { maxAge: 0, secure: config.cookieSecure }));
    res.json({ ok: true });
  });

  router.get('/form', requireEmployee, async (req, res) => {
    const { employee, survey, session: s } = req.emp;
    const avail = availability(survey);
    if (survey.status !== 'open' || avail.state !== 'open') return res.status(403).json({ error: 'الاستبيان غير متاح حالياً.' });
    const already = !!(await db.prepare('SELECT 1 FROM survey_participations WHERE survey_id = ? AND employee_id = ?').get(survey.id, employee.id));
    const colleagues = (await db.prepare(`SELECT e.id, e.full_name, d.name AS department FROM employees e
                                   LEFT JOIN departments d ON d.id = e.department_id
                                   WHERE e.is_active = 1 AND e.id != ? ORDER BY d.name, e.full_name`).all(employee.id));
    const departments = (await db.prepare('SELECT id, name, kind FROM departments WHERE is_active = 1 ORDER BY kind, name').all());
    res.json({
      csrf: s.csrf,
      already_submitted: already,
      survey: { id: survey.id, title: survey.title, identity_mode: survey.identity_mode },
      employee: { full_name: employee.full_name, employee_number: employee.employee_number, job_title: employee.job_title, department_id: employee.department_id },
      sections: publicStructure((await loadStructure(db, survey.id))),
      scales: SCALES,
      colleagues,
      departments,
      limits: SurveyLogic.LIMITS,
    });
  });

  router.post('/submit', requireEmployee, async (req, res) => {
    const { employee, survey } = req.emp;
    if (survey.status !== 'open' || availability(survey).state !== 'open') return res.status(403).json({ error: 'الاستبيان مغلق، لا يمكن الإرسال.' });
    const raw = req.body?.answers;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return res.status(400).json({ error: 'صيغة الإجابات غير صحيحة.' });

    try {
      const { publicId } = (await saveSubmission(db, survey, employee, raw));
      res.setHeader('Set-Cookie', cookieString(COOKIE, '', { maxAge: 0, secure: config.cookieSecure }));
      res.status(201).json({ ok: true, reference: publicId.slice(0, 6).toUpperCase() });
    } catch (err) {
      if (err instanceof SubmissionError && err.code === 'DUP') return res.status(409).json({ error: err.message });
      if (err instanceof SubmissionError) return res.status(422).json({ error: err.message, fields: err.fields });
      throw err;
    }
  });

  return router;
}

module.exports = { createEmployeeRouter, currentSurvey, availability };
