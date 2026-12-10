'use strict';
/* واجهة الموارد البشرية في لوحة التحكم: /api/admin/hr/...
   تُسجَّل داخل موجّه الإدارة (بعد التحقق من الجلسة)، والصلاحيات تُفحص لكل مسار. */
const { tx, now, getSettings, setSetting } = require('../db');
const { issuePortalPassword } = require('../lib/portal-accounts');
const { audit } = require('../lib/audit');
const { decodeDocument, CustomerError } = require('../lib/customers');
const HR = require('../lib/hr');
const C = require('../lib/contracts');
const { notifyEmployees } = require('../lib/notify');
const { openRequestCounts } = require('./hr-requests');

const MAX_DOC_BYTES = 3 * 1024 * 1024; // حد Vercel لحجم الطلب 4.5 ميجابايت (base64 يزيد الحجم الثلث)
const HR_SETTINGS = ['hr_company_legal_name', 'hr_commercial_reg', 'hr_company_address', 'hr_signatory_name', 'hr_signatory_title', 'hr_work_location',
  'hr_currency', 'hr_weekly_hours', 'hr_annual_leave_days', 'hr_notice_days', 'hr_probation_months'];

function registerHrRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int, bool }) {
  // أخطاء الموارد البشرية → رسائل واضحة
  const h = (fn) => wrap(async (req, res, next) => {
    try { return await fn(req, res, next); } catch (e) {
      if (e instanceof HR.HrError) throw new HttpError(e.status, e.message);
      if (e instanceof CustomerError) throw new HttpError(400, e.fields ? Object.values(e.fields)[0] : e.message);
      throw e;
    }
  });
  const hideSalary = (req) => !can(req.admin, 'view_salaries');
  async function getEmployee(id) {
    const e = await db.prepare(`SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?`).get(int(id, { min: 1, required: true, name: 'الموظف' }));
    if (!e) throw new HttpError(404, 'الموظف غير موجود');
    return e;
  }
  async function getContract(id) {
    const c = await HR.contractWithNames(db, int(id, { min: 1, required: true, name: 'العقد' }));
    if (!c) throw new HttpError(404, 'العقد غير موجود');
    return c;
  }
  async function checkDepartment(id) {
    if (id && !(await db.prepare('SELECT 1 FROM departments WHERE id = ?').get(id))) throw bad('القسم/الفرع غير موجود');
  }

  // ───────────── overview & meta ─────────────
  router.get('/hr/overview', need('view_hr'), h(async (req, res) => {
    res.json({ ...(await HR.overview(db)), requests: await openRequestCounts(db, { includeConfidential: can(req.admin, 'manage_hr') }) });
  }));

  router.get('/hr/meta', need('view_hr'), h(async (req, res) => {
    const settings = await getSettings(db, 0);
    res.json({
      departments: await db.prepare('SELECT id, name, kind, is_active FROM departments ORDER BY kind, name').all(),
      employees: await db.prepare('SELECT id, full_name, employee_number, is_active FROM employees ORDER BY full_name').all(),
      kinds: C.KIND_LABEL, statuses: C.STATUS_LABEL, currencies: C.CURRENCIES, id_types: C.ID_TYPES, doc_kinds: HR.DOC_KINDS, fixed_kinds: C.FIXED_KINDS,
      defaults: { ...HR.contractDefaults(settings), probation_months: Number(settings.hr_probation_months) || 0 },
    });
  }));

  // ───────────── employees ─────────────
  router.get('/hr/employees', need('view_hr'), h(async (req, res) => {
    const rows = await db.prepare(`SELECT e.id, e.employee_number, e.full_name, e.job_title, e.department_id, e.is_active, d.name AS department_name,
        p.phone, p.hire_date, p.id_expiry, p.national_id,
        a.employee_id IS NOT NULL AS has_account, a.is_enabled AS account_enabled, a.must_change, a.last_login_at,
        (SELECT COUNT(*) FROM hr_documents x WHERE x.employee_id = e.id) AS documents,
        (SELECT COUNT(*) FROM push_subscriptions s WHERE s.employee_id = e.id) AS devices
      FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN hr_profiles p ON p.employee_id = e.id LEFT JOIN employee_accounts a ON a.employee_id = e.id
      ORDER BY e.is_active DESC, e.full_name`).all();
    const contracts = await db.prepare("SELECT * FROM hr_contracts WHERE status IN ('active','draft') ORDER BY id DESC").all();
    const byEmp = {};
    for (const c of contracts) {
      const slot = byEmp[c.employee_id] || (byEmp[c.employee_id] = {});
      if (c.status === 'active' && !slot.active) slot.active = HR.contractOut(c, { hideSalary: true });
      if (c.status === 'draft') slot.drafts = (slot.drafts || 0) + 1;
    }
    const al = await HR.alerts(db);
    const alertsBy = {};
    for (const a of al) if (a.type !== 'no_contract') alertsBy[a.employee_id] = (alertsBy[a.employee_id] || 0) + 1;
    res.json({ items: rows.map((r) => ({
      ...r, is_active: !!r.is_active, has_account: !!r.has_account, account_enabled: !!r.account_enabled, must_change: !!r.must_change,
      active_contract: (byEmp[r.id] || {}).active || null, draft_contracts: (byEmp[r.id] || {}).drafts || 0, alerts: alertsBy[r.id] || 0,
    })) });
  }));

  router.post('/hr/employees', need('manage_hr'), h(async (req, res) => {
    const b = req.body || {};
    const number = str(b.employee_number, { max: 40, required: true, name: 'الرقم الوظيفي' });
    const name = str(b.full_name, { max: 120, required: true, name: 'الاسم' });
    if (await db.prepare('SELECT 1 FROM employees WHERE employee_number = ? COLLATE NOCASE').get(number)) throw bad('الرقم الوظيفي مستخدم مسبقاً');
    const deptId = b.department_id ? int(b.department_id, { min: 1, name: 'القسم' }) : null;
    await checkDepartment(deptId);
    const profile = HR.cleanProfile(b.profile || {});
    const id = await tx(db, async (t) => {
      const r = await t.prepare('INSERT INTO employees (employee_number, full_name, job_title, department_id) VALUES (?, ?, ?, ?)')
        .run(number, name, str(b.job_title, { max: 120, name: 'المسمى' }), deptId);
      const eid = Number(r.lastInsertRowid);
      await HR.saveProfile(t, eid, profile);
      return eid;
    });
    await audit(db, req, 'hr_employee_created', { entityType: 'employee', entityId: id });
    // إنشاء حساب بوابة الموظف مباشرة (اختياري، لمن يملك صلاحية إدارة البوابة)
    let portal = null;
    if (bool(b.create_portal) && can(req.admin, 'manage_portal')) {
      const r = await issuePortalPassword(db, id);
      await audit(db, req, 'portal_account_create', { entityType: 'employee', entityId: id });
      portal = { employee_number: number, full_name: name, temp_password: r.password };
    }
    res.status(201).json({ id, portal });
  }));

  router.get('/hr/employees/:eid', need('view_hr'), h(async (req, res) => {
    const e = await getEmployee(req.params.eid);
    const profile = (await db.prepare('SELECT * FROM hr_profiles WHERE employee_id = ?').get(e.id)) || {};
    const contracts = (await db.prepare(`SELECT c.*, d.name AS department_name FROM hr_contracts c LEFT JOIN departments d ON d.id = c.department_id
                                          WHERE c.employee_id = ? ORDER BY c.id DESC`).all(e.id)).map((c) => HR.contractOut(c, { hideSalary: hideSalary(req) }));
    const documents = await db.prepare(`SELECT id, kind, label, expiry_date, filename, mime, size, visible_to_employee, created_at FROM hr_documents
                                         WHERE employee_id = ? ORDER BY id DESC`).all(e.id);
    const account = await db.prepare('SELECT is_enabled, must_change, last_login_at, created_at, locked_until FROM employee_accounts WHERE employee_id = ?').get(e.id);
    const devices = (await db.prepare('SELECT COUNT(*) c FROM push_subscriptions WHERE employee_id = ?').get(e.id)).c;
    const notifications = await db.prepare('SELECT id, kind, title, body, read_at, created_at FROM employee_notifications WHERE employee_id = ? ORDER BY id DESC LIMIT 20').all(e.id);
    const manager = profile.manager_id ? await db.prepare('SELECT id, full_name FROM employees WHERE id = ?').get(profile.manager_id) : null;
    await audit(db, req, 'hr_employee_viewed', { entityType: 'employee', entityId: e.id });
    res.json({
      employee: { id: e.id, employee_number: e.employee_number, full_name: e.full_name, job_title: e.job_title, department_id: e.department_id, department_name: e.department_name, is_active: !!e.is_active, created_at: e.created_at },
      profile, manager, contracts,
      documents: documents.map((d) => ({ ...d, visible_to_employee: !!d.visible_to_employee, kind_label: HR.DOC_KINDS[d.kind] || d.kind })),
      account: account ? { ...account, is_enabled: !!account.is_enabled, must_change: !!account.must_change, devices } : null,
      notifications,
      alerts: (await HR.alerts(db)).filter((a) => a.employee_id === e.id),
    });
  }));

  router.patch('/hr/employees/:eid', need('manage_hr'), h(async (req, res) => {
    const e = await getEmployee(req.params.eid);
    const b = req.body || {};
    const number = 'employee_number' in b ? str(b.employee_number, { max: 40, required: true, name: 'الرقم الوظيفي' }) : e.employee_number;
    if (number !== e.employee_number && (await db.prepare('SELECT 1 FROM employees WHERE employee_number = ? COLLATE NOCASE AND id != ?').get(number, e.id))) throw bad('الرقم الوظيفي مستخدم مسبقاً');
    const deptId = 'department_id' in b ? (b.department_id ? int(b.department_id, { min: 1, name: 'القسم' }) : null) : e.department_id;
    await checkDepartment(deptId);
    const profile = HR.cleanProfile(b.profile || {});
    if (profile.manager_id === e.id) throw bad('لا يمكن أن يكون الموظف مديراً لنفسه');
    const active = 'is_active' in b ? (bool(b.is_active) ? 1 : 0) : e.is_active;
    await tx(db, async (t) => {
      await t.prepare('UPDATE employees SET employee_number = ?, full_name = ?, job_title = ?, department_id = ?, is_active = ?, updated_at = ? WHERE id = ?')
        .run(number, 'full_name' in b ? str(b.full_name, { max: 120, required: true, name: 'الاسم' }) : e.full_name,
          'job_title' in b ? str(b.job_title, { max: 120, name: 'المسمى' }) : e.job_title, deptId, active, now(), e.id);
      await HR.saveProfile(t, e.id, profile);
      // إيقاف الموظف يوقف دخوله إلى البوابة فوراً
      if (!active) await t.prepare('UPDATE employee_accounts SET session_version = session_version + 1 WHERE employee_id = ?').run(e.id);
    });
    await audit(db, req, 'hr_employee_updated', { entityType: 'employee', entityId: e.id, details: { fields: Object.keys(profile), is_active: !!active } });
    res.json({ ok: true });
  }));

  // ───────────── documents ─────────────
  router.post('/hr/employees/:eid/documents', need('manage_hr'), h(async (req, res) => {
    const e = await getEmployee(req.params.eid);
    const b = req.body || {};
    const kind = Object.keys(HR.DOC_KINDS).includes(b.kind) ? b.kind : 'other';
    const decoded = decodeDocument(b.document, 'document', MAX_DOC_BYTES);
    const expiry = b.expiry_date ? String(b.expiry_date) : null;
    if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw bad('تاريخ الانتهاء غير صحيح');
    // العقد لا يُعرض في بوابة الموظف
    const visible = bool(b.visible_to_employee) && kind !== 'signed_contract' ? 1 : 0;
    const label = str(b.label, { max: 120, name: 'وصف المستند' }) || HR.DOC_KINDS[kind];
    const r = await db.prepare(`INSERT INTO hr_documents (employee_id, kind, label, expiry_date, filename, mime, size, sha256, content, visible_to_employee, uploaded_by)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(e.id, kind, label, expiry, decoded.filename, decoded.mime, decoded.size, decoded.sha256, decoded.content, visible, req.admin.id);
    const id = Number(r.lastInsertRowid);
    await audit(db, req, 'hr_document_added', { entityType: 'employee', entityId: e.id, details: { document: id, kind } });
    if (visible) await notifyEmployees(db, config, [e.id], { kind: 'document', title: 'مستند جديد في ملفك', body: `أُضيف «${label}» إلى مستنداتك.`, link: '#/documents' }, { adminId: req.admin.id });
    res.status(201).json({ id });
  }));

  async function getDocument(id) {
    const d = await db.prepare('SELECT * FROM hr_documents WHERE id = ?').get(int(id, { min: 1, required: true, name: 'المستند' }));
    if (!d) throw new HttpError(404, 'المستند غير موجود');
    return d;
  }
  router.patch('/hr/documents/:did', need('manage_hr'), h(async (req, res) => {
    const d = await getDocument(req.params.did);
    const b = req.body || {};
    const label = 'label' in b ? (str(b.label, { max: 120, name: 'وصف المستند' }) || HR.DOC_KINDS[d.kind]) : d.label;
    let expiry = d.expiry_date;
    if ('expiry_date' in b) { expiry = b.expiry_date ? String(b.expiry_date) : null; if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw bad('تاريخ الانتهاء غير صحيح'); }
    const visible = d.kind === 'signed_contract' ? 0 : 'visible_to_employee' in b ? (bool(b.visible_to_employee) ? 1 : 0) : d.visible_to_employee;
    await db.prepare('UPDATE hr_documents SET label = ?, expiry_date = ?, visible_to_employee = ? WHERE id = ?').run(label, expiry, visible, d.id);
    await audit(db, req, 'hr_document_updated', { entityType: 'employee', entityId: d.employee_id, details: { document: d.id } });
    if (visible && !d.visible_to_employee) await notifyEmployees(db, config, [d.employee_id], { kind: 'document', title: 'مستند جديد في ملفك', body: `أصبح «${label}» متاحاً في مستنداتك.`, link: '#/documents' }, { adminId: req.admin.id });
    res.json({ ok: true });
  }));
  router.delete('/hr/documents/:did', need('manage_hr'), h(async (req, res) => {
    const d = await getDocument(req.params.did);
    await db.prepare('DELETE FROM hr_documents WHERE id = ?').run(d.id);
    await audit(db, req, 'hr_document_deleted', { entityType: 'employee', entityId: d.employee_id, details: { document: d.id, kind: d.kind } });
    res.json({ ok: true });
  }));
  router.get('/hr/documents/:did', need('view_hr'), h(async (req, res) => {
    const d = await getDocument(req.params.did);
    // العقد الموقّع يحمل الراتب
    if (d.kind === 'signed_contract' && hideSalary(req)) throw new HttpError(403, 'العقد الموقّع يتضمن الراتب ويتطلب صلاحية الرواتب.');
    await audit(db, req, 'hr_document_viewed', { entityType: 'employee', entityId: d.employee_id, details: { document: d.id } });
    sendDocument(res, d, req.query.download);
  }));

  // ───────────── contracts ─────────────
  router.get('/hr/contracts', need('view_hr'), h(async (req, res) => {
    const where = []; const p = [];
    if (req.query.status) { where.push('c.status = ?'); p.push(String(req.query.status)); }
    if (req.query.employee) { where.push('c.employee_id = ?'); p.push(int(req.query.employee, { min: 1 })); }
    const rows = await db.prepare(`SELECT c.*, e.full_name AS employee_name, e.employee_number, d.name AS department_name FROM hr_contracts c
      JOIN employees e ON e.id = c.employee_id LEFT JOIN departments d ON d.id = c.department_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY CASE c.status WHEN 'draft' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, c.id DESC`).all(...p);
    res.json({ items: rows.map((c) => HR.contractOut(c, { hideSalary: hideSalary(req) })), salary_hidden: hideSalary(req) });
  }));

  router.post('/hr/contracts', need('manage_hr'), h(async (req, res) => {
    const b = req.body || {};
    const e = await getEmployee(b.employee_id);
    const settings = await getSettings(db, 0);
    const c = HR.cleanContract(b, { canSalary: can(req.admin, 'manage_salaries'), defaults: { ...HR.contractDefaults(settings), job_title: e.job_title, department_id: e.department_id } });
    HR.checkContractDates(c);
    await checkDepartment(c.department_id);
    const template = C.activeTemplate(settings);
    const id = await tx(db, async (t) => {
      const ref = await HR.nextContractReference(t);
      const cols = ['reference', 'employee_id', 'status', 'clauses', 'created_by', ...Object.keys(c)];
      const vals = [ref, e.id, 'draft', JSON.stringify(template), req.admin.id, ...Object.values(c)];
      const r = await t.prepare(`INSERT INTO hr_contracts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals);
      return Number(r.lastInsertRowid);
    });
    await audit(db, req, 'hr_contract_created', { entityType: 'contract', entityId: id, details: { employee: e.id, kind: c.kind } });
    res.status(201).json(HR.contractOut(await getContract(id), { hideSalary: hideSalary(req) }));
  }));

  router.get('/hr/contracts/:cid', need('view_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    const out = await HR.contractDocument(db, c.id, { hideSalary: hideSalary(req) });
    await audit(db, req, 'hr_contract_viewed', { entityType: 'contract', entityId: c.id });
    res.json({ ...out, generated_by: req.admin.full_name, can_print: !hideSalary(req) });
  }));

  router.patch('/hr/contracts/:cid', need('manage_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    if (c.status !== 'draft') throw bad('لا يمكن تعديل عقد ساري أو منتهٍ. أنشئ تجديداً أو ملحقاً بدلاً من ذلك.');
    const ch = HR.cleanContract(req.body || {}, { partial: true, canSalary: can(req.admin, 'manage_salaries') });
    HR.checkContractDates({ ...c, ...ch });
    if ('department_id' in ch) await checkDepartment(ch.department_id);
    if (req.body && req.body.refresh_template) ch.clauses = JSON.stringify(C.activeTemplate(await getSettings(db, 0)));
    const keys = Object.keys(ch);
    if (keys.length) await db.prepare(`UPDATE hr_contracts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => ch[k]), now(), c.id);
    await audit(db, req, 'hr_contract_updated', { entityType: 'contract', entityId: c.id, details: { fields: keys } });
    res.json(HR.contractOut(await getContract(c.id), { hideSalary: hideSalary(req) }));
  }));

  router.delete('/hr/contracts/:cid', need('manage_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    if (c.status !== 'draft') throw bad('يمكن حذف المسودات فقط. العقود السارية والمنتهية تبقى في السجل.');
    await db.prepare('DELETE FROM hr_contracts WHERE id = ?').run(c.id);
    await audit(db, req, 'hr_contract_deleted', { entityType: 'contract', entityId: c.id, details: { reference: c.reference } });
    res.json({ ok: true });
  }));

  /** اعتماد العقد: يصبح ساريًا، ويُنهى العقد السابق للموظف، وتُحدَّث بياناته الوظيفية، ويُشعَر الموظف. */
  router.post('/hr/contracts/:cid/activate', need('manage_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    if (c.status !== 'draft') throw bad('العقد ليس مسودة');
    if (c.basic_salary == null) throw bad('حدّد الراتب الأساسي قبل اعتماد العقد (يتطلب صلاحية الرواتب).');
    HR.checkContractDates(c);
    const ended = await tx(db, async (t) => {
      const prev = await t.prepare("SELECT id, reference FROM hr_contracts WHERE employee_id = ? AND status = 'active' AND id != ?").all(c.employee_id, c.id);
      for (const p of prev) {
        await t.prepare("UPDATE hr_contracts SET status = 'ended', ended_at = ?, end_reason = ?, updated_at = ? WHERE id = ?")
          .run(now(), `حلّ محله العقد ${c.reference}`, now(), p.id);
      }
      await t.prepare("UPDATE hr_contracts SET status = 'active', activated_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), c.id);
      await t.prepare('UPDATE employees SET job_title = COALESCE(?, job_title), department_id = COALESCE(?, department_id), updated_at = ? WHERE id = ?')
        .run(c.job_title, c.department_id, now(), c.employee_id);
      const prof = await t.prepare('SELECT hire_date FROM hr_profiles WHERE employee_id = ?').get(c.employee_id);
      if (!prof) await HR.saveProfile(t, c.employee_id, { hire_date: c.start_date });
      else if (!prof.hire_date) await HR.saveProfile(t, c.employee_id, { hire_date: c.start_date });
      return prev;
    });
    await audit(db, req, 'hr_contract_activated', { entityType: 'contract', entityId: c.id, details: { reference: c.reference, ended: ended.map((p) => p.reference) } });
    const n = await notifyEmployees(db, config, [c.employee_id], { kind: 'contract', title: 'عقد عمل جديد', body: `صدر عقد عملك رقم ${c.reference}. راجع الموارد البشرية لتوقيعه واستلام نسختك.` }, { adminId: req.admin.id });
    res.json({ ok: true, ended: ended.length, notified: n.count, pushed: n.pushed });
  }));

  router.post('/hr/contracts/:cid/end', need('manage_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    if (c.status !== 'active') throw bad('العقد ليس سارياً');
    const status = (req.body && req.body.status) === 'terminated' ? 'terminated' : 'ended';
    const reason = str(req.body && req.body.reason, { max: 500, required: true, name: 'سبب الإنهاء' });
    const date = req.body && req.body.date ? String(req.body.date) : HR.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('تاريخ الإنهاء غير صحيح');
    await db.prepare('UPDATE hr_contracts SET status = ?, ended_at = ?, end_reason = ?, updated_at = ? WHERE id = ?').run(status, date + 'T00:00:00.000Z', reason, now(), c.id);
    await audit(db, req, 'hr_contract_ended', { entityType: 'contract', entityId: c.id, details: { status } });
    res.json({ ok: true });
  }));

  /** تجديد: مسودة جديدة بنفس الشروط تبدأ بعد نهاية العقد الحالي. */
  router.post('/hr/contracts/:cid/renew', need('manage_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    if (c.status === 'draft') throw bad('العقد ما زال مسودة');
    const settings = await getSettings(db, 0);
    const start = c.end_date ? new Date(Date.parse(c.end_date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) : HR.today();
    let end = null;
    if (c.end_date) {
      const lenDays = Math.round((Date.parse(c.end_date) - Date.parse(c.start_date)) / 86400000);
      end = new Date(Date.parse(start + 'T00:00:00Z') + lenDays * 86400000).toISOString().slice(0, 10);
    }
    const id = await tx(db, async (t) => {
      const ref = await HR.nextContractReference(t);
      const r = await t.prepare(`INSERT INTO hr_contracts (reference, employee_id, kind, status, job_title, department_id, work_location, start_date, end_date, probation_months,
          basic_salary, allowances, currency, weekly_hours, annual_leave_days, notice_days, clauses, extra_terms, previous_id, created_by)
          VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(ref, c.employee_id, c.kind === 'probation' ? 'full_time' : c.kind, c.job_title, c.department_id, c.work_location, start, c.kind === 'probation' ? null : end,
          c.basic_salary, c.allowances, c.currency, c.weekly_hours, c.annual_leave_days, c.notice_days, JSON.stringify(C.activeTemplate(settings)), c.extra_terms, c.id, req.admin.id);
      return Number(r.lastInsertRowid);
    });
    await audit(db, req, 'hr_contract_renewed', { entityType: 'contract', entityId: id, details: { from: c.reference } });
    res.status(201).json(HR.contractOut(await getContract(id), { hideSalary: hideSalary(req) }));
  }));

  /** رفع النسخة الموقّعة من العقد (تُحفظ ضمن مستندات الموظف وتظهر له). */
  router.post('/hr/contracts/:cid/signed', need('manage_hr'), h(async (req, res) => {
    const c = await getContract(req.params.cid);
    if (c.status === 'draft') throw bad('اعتمد العقد أولاً ثم ارفع نسخته الموقّعة');
    const decoded = decodeDocument(req.body && req.body.document, 'document', MAX_DOC_BYTES);
    const docId = await tx(db, async (t) => {
      const r = await t.prepare(`INSERT INTO hr_documents (employee_id, kind, label, filename, mime, size, sha256, content, visible_to_employee, uploaded_by)
                                 VALUES (?, 'signed_contract', ?, ?, ?, ?, ?, ?, 0, ?)`)
        .run(c.employee_id, `العقد الموقّع ${c.reference}`, decoded.filename, decoded.mime, decoded.size, decoded.sha256, decoded.content, req.admin.id);
      const id = Number(r.lastInsertRowid);
      await t.prepare('UPDATE hr_contracts SET signed_document_id = ?, updated_at = ? WHERE id = ?').run(id, now(), c.id);
      return id;
    });
    await audit(db, req, 'hr_contract_signed_uploaded', { entityType: 'contract', entityId: c.id, details: { document: docId } });
    res.status(201).json({ id: docId });
  }));

  // ───────────── employee portal accounts ─────────────
  router.post('/hr/employees/:eid/portal', need('manage_portal'), h(async (req, res) => {
    const e = await getEmployee(req.params.eid);
    const action = String(req.body && req.body.action || '');
    const acc = await db.prepare('SELECT * FROM employee_accounts WHERE employee_id = ?').get(e.id);
    let password = null;
    if (action === 'create' || action === 'reset') {
      if (!e.is_active) throw bad('الموظف موقوف؛ فعّله أولاً');
      password = (await issuePortalPassword(db, e.id)).password;
    } else if (action === 'disable' || action === 'enable') {
      if (!acc) throw bad('لا يوجد حساب لهذا الموظف');
      await db.prepare('UPDATE employee_accounts SET is_enabled = ?, session_version = session_version + 1 WHERE employee_id = ?').run(action === 'enable' ? 1 : 0, e.id);
      if (action === 'disable') await db.prepare('DELETE FROM push_subscriptions WHERE employee_id = ?').run(e.id);
    } else throw bad('إجراء غير معروف');
    await audit(db, req, `portal_account_${action}`, { entityType: 'employee', entityId: e.id });
    res.json({ ok: true, employee_number: e.employee_number, full_name: e.full_name, temp_password: password });
  }));

  /** إنشاء حسابات البوابة دفعة واحدة: للموظفين النشطين بلا حساب (أو لقائمة محددة). كلمات المرور تُعرض مرة واحدة. */
  router.post('/hr/portal/accounts', need('manage_portal'), h(async (req, res) => {
    const b = req.body || {};
    const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Number.isInteger) : null;
    let rows = await db.prepare(`SELECT e.id, e.employee_number, e.full_name, d.name AS department, p.phone, p.whatsapp,
        (SELECT 1 FROM employee_accounts a WHERE a.employee_id = e.id) AS has_account
      FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN hr_profiles p ON p.employee_id = e.id
      WHERE e.is_active = 1 ORDER BY d.name, e.full_name`).all();
    if (ids) rows = rows.filter((r) => ids.includes(r.id));
    else rows = rows.filter((r) => !r.has_account); // بدون قائمة: لمن ليس لديهم حساب فقط (لا نعيد تعيين كلمات مرور قائمة)
    if (rows.length > 500) throw bad('عدد كبير جداً في دفعة واحدة');
    const items = await tx(db, async (t) => {
      const out = [];
      for (const r of rows) {
        const x = await issuePortalPassword(t, r.id);
        out.push({ id: r.id, employee_number: r.employee_number, full_name: r.full_name, department: r.department, phone: r.whatsapp || r.phone || null, temp_password: x.password, reset: !x.created });
      }
      return out;
    });
    await audit(db, req, 'portal_accounts_bulk', { entityType: 'employee', details: { count: items.length, ids: !!ids } });
    res.json({ items });
  }));

  // ───────────── notifications ─────────────
  router.post('/hr/notifications', need('manage_portal'), h(async (req, res) => {
    const b = req.body || {};
    const title = str(b.title, { max: 120, required: true, name: 'عنوان الإشعار' });
    const body = str(b.body, { max: 1000, name: 'نص الإشعار' });
    let ids;
    if (b.to === 'all') ids = (await db.prepare('SELECT employee_id AS id FROM employee_accounts a JOIN employees e ON e.id = a.employee_id WHERE e.is_active = 1 AND a.is_enabled = 1').all()).map((r) => r.id);
    else ids = (Array.isArray(b.employee_ids) ? b.employee_ids : []).map(Number).filter(Number.isInteger);
    if (!ids.length) throw bad(b.to === 'all' ? 'لا يوجد موظفون لديهم حسابات في البوابة بعد' : 'اختر موظفاً واحداً على الأقل');
    const valid = (await db.prepare('SELECT id FROM employees WHERE is_active = 1').all()).map((r) => r.id);
    ids = ids.filter((i) => valid.includes(i));
    const r = await notifyEmployees(db, config, ids, { kind: 'announcement', title, body }, { adminId: req.admin.id });
    await audit(db, req, 'hr_notification_sent', { entityType: 'notification', entityId: r.batch_id, details: { count: r.count, pushed: r.pushed } });
    res.status(201).json(r);
  }));

  router.get('/hr/notifications', need('view_hr'), h(async (req, res) => {
    const rows = await db.prepare(`SELECT n.batch_id, MIN(n.title) AS title, MIN(n.body) AS body, MIN(n.kind) AS kind, MIN(n.created_at) AS created_at,
        COUNT(*) AS recipients, SUM(CASE WHEN n.read_at IS NOT NULL THEN 1 ELSE 0 END) AS read_count, MIN(a.full_name) AS sent_by
      FROM employee_notifications n LEFT JOIN admin_users a ON a.id = n.created_by
      GROUP BY n.batch_id ORDER BY MIN(n.id) DESC LIMIT 100`).all();
    res.json({ items: rows });
  }));

  // ───────────── settings & template ─────────────
  router.get('/hr/settings', need('view_hr'), h(async (req, res) => {
    const s = await getSettings(db, 0);
    const out = {}; for (const k of HR_SETTINGS) out[k] = s[k];
    res.json({ settings: out, template: C.activeTemplate(s), default_template: C.DEFAULT_TEMPLATE, custom_template: !!s.hr_contract_template,
      variables: C.VARIABLES, conditions: C.CONDITIONS, currencies: C.CURRENCIES });
  }));
  router.patch('/hr/settings', need('manage_hr'), h(async (req, res) => {
    const b = req.body || {};
    const changed = [];
    for (const k of HR_SETTINGS) {
      if (!(k in (b.settings || {}))) continue;
      let v = b.settings[k] == null ? '' : String(b.settings[k]).trim();
      if (v.length > 300) throw bad('قيمة أطول من المسموح');
      if (k === 'hr_currency' && !Object.keys(C.CURRENCIES).includes(v)) throw bad('العملة غير صالحة');
      if (['hr_weekly_hours', 'hr_annual_leave_days', 'hr_notice_days', 'hr_probation_months'].includes(k) && v !== '' && !/^\d{1,3}$/.test(v)) throw bad('أدخل رقماً صحيحاً');
      await setSetting(db, 0, k, v); changed.push(k);
    }
    if ('template' in b) {
      if (b.template === null) await setSetting(db, 0, 'hr_contract_template', '');
      else {
        let t; try { t = C.cleanTemplate(b.template); } catch (e) { throw bad(e.message); }
        await setSetting(db, 0, 'hr_contract_template', JSON.stringify(t));
      }
      changed.push('template');
    }
    await audit(db, req, 'hr_settings_updated', { entityType: 'settings', details: { fields: changed } });
    res.json({ ok: true });
  }));
}

function sendDocument(res, d, download) {
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[d.mime] || 'bin';
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${d.kind}-${d.id}.${ext}"`);
  res.send(Buffer.from(d.content));
}

module.exports = { registerHrRoutes, sendDocument };
