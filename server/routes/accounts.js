'use strict';
/* واجهة عامة لنموذج فتح الحساب (بدون تسجيل دخول): حماية بحد للمحاولات + حقل خفي ضد الإرسال الآلي. */
const express = require('express');
const { getSettings } = require('../db');
const { createRateLimiter } = require('../lib/security');
const { createApplication, listBranches, CustomerError } = require('../lib/customers');

function createAccountsRouter({ db }) {
  const router = express.Router();
  const limitIp = createRateLimiter({ windowMs: 60 * 60_000, max: 8 });

  router.get('/form', async (req, res) => {
    const g = (await getSettings(db, 0));
    res.json({ open: g.accounts_form_open === '1', company: g.company_name, branches: (await listBranches(db)) });
  });

  router.post('/submit', async (req, res) => {
    const g = (await getSettings(db, 0));
    if (g.accounts_form_open !== '1') return res.status(403).json({ error: 'استقبال طلبات فتح الحساب متوقف حالياً. يرجى زيارة أقرب فرع.' });
    const check = limitIp(`acct:${req.ip}`);
    if (!check.allowed) return res.status(429).json({ error: `عدد كبير من الطلبات من هذا الجهاز. حاول بعد ${Math.ceil(check.retryAfter / 60)} دقيقة.` });
    const body = req.body || {};
    // حقل مخفي لا يراه الإنسان؛ إن امتلأ فالمرسل برنامج آلي. نرد بنجاح شكلي دون حفظ.
    if (body.website) return res.status(201).json({ ok: true, reference: 'AC-' + new Date().getFullYear() + '-00000' });
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return res.status(400).json({ error: 'صيغة الطلب غير صحيحة.' });
    try {
      const r = (await createApplication(db, { data: body.data, documents: body.documents, source: 'online', ip: req.ip }));
      res.status(201).json({ ok: true, reference: r.reference });
    } catch (err) {
      if (err instanceof CustomerError) return res.status(err.status).json({ error: err.message, fields: err.fields });
      throw err;
    }
  });

  return router;
}

module.exports = { createAccountsRouter };
