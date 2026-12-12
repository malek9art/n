'use strict';
/* العهد والأصول الثابتة:
   - الإدارة: /api/admin/assets/... و /api/admin/custody/...  (الاطلاع view_assets، التعديل manage_assets)
   - البوابة: /api/portal/custody  (الموظف يرى عهدته ويُقرّ باستلامها) */
const ExcelJS = require('exceljs');
const { now, tx } = require('../db');
const { audit } = require('../lib/audit');
const AS = require('../lib/assets');
const C = require('../lib/contracts');
const { notifyEmployees } = require('../lib/notify');
const A = require('../lib/attendance');
const { loadSettings } = require('./hr-attendance');

async function todayOf(db) { const st = await loadSettings(db); return A.local(new Date(), st.tz).date; }

const ASSET_FIELDS = `a.*, d.name AS department_name,
  (SELECT c.id FROM asset_custody c WHERE c.asset_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS custody_id`;

function assetOut(a, today) {
  return {
    ...a, category_label: AS.CATEGORIES[a.category] || a.category, status_label: AS.STATUS_LABEL[a.status], condition_label: AS.CONDITION_LABEL[a.condition],
    currency_label: C.CURRENCIES[a.currency] || a.currency, depreciation: AS.depreciation(a, today),
    warranty_active: !!(a.warranty_until && a.warranty_until >= today),
  };
}
function custodyOut(c) {
  return {
    ...c, kind_label: AS.CUSTODY_KIND[c.kind], status_label: AS.CUSTODY_STATUS[c.status],
    condition_out_label: AS.CONDITION_LABEL[c.condition_out] || null, condition_in_label: AS.CONDITION_LABEL[c.condition_in] || null,
    currency_label: c.currency ? (C.CURRENCIES[c.currency] || c.currency) : null,
  };
}
const CUSTODY_SELECT = `SELECT c.*, e.full_name AS employee_name, e.employee_number, e.is_active AS employee_active, d.name AS department_name,
  a.code AS asset_code, a.name AS asset_name, a.serial_number AS asset_serial, a.category AS asset_category,
  ib.full_name AS issued_by_name, rb.full_name AS received_by_name
  FROM asset_custody c JOIN employees e ON e.id = c.employee_id LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN assets a ON a.id = c.asset_id LEFT JOIN admin_users ib ON ib.id = c.issued_by LEFT JOIN admin_users rb ON rb.id = c.received_by`;

function registerAdminAssetRoutes(router, { db, config, need, can, wrap, HttpError, bad, str, int, bool }) {
  const money = (v, name, { required = false } = {}) => {
    if (v == null || v === '') { if (required) throw bad(`${name} مطلوب`); return null; }
    const n = Number(String(v).replace(/[,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0 || n > 1e12) throw bad(`${name} غير صالح`);
    return AS.r2(n);
  };
  const date = (v, name, { required = false } = {}) => {
    if (v == null || v === '') { if (required) throw bad(`${name} مطلوب`); return null; }
    if (!AS.isDate(v)) throw bad(`${name} غير صحيح`);
    return String(v);
  };
  const oneOf = (v, obj, name, def) => {
    if (v == null || v === '') { if (def !== undefined) return def; throw bad(`${name} مطلوب`); }
    if (!Object.prototype.hasOwnProperty.call(obj, v)) throw bad(`${name} غير صالح`);
    return String(v);
  };
  async function event(t, assetId, kind, { employeeId = null, custodyId = null, note = null, adminId = null } = {}) {
    await t.prepare('INSERT INTO asset_events (asset_id, kind, employee_id, custody_id, note, admin_id) VALUES (?, ?, ?, ?, ?, ?)').run(assetId, kind, employeeId, custodyId, note, adminId);
  }
  async function getAsset(id) {
    const a = await db.prepare(`SELECT ${ASSET_FIELDS} FROM assets a LEFT JOIN departments d ON d.id = a.department_id WHERE a.id = ?`).get(int(id, { min: 1, required: true, name: 'الأصل' }));
    if (!a) throw new HttpError(404, 'الأصل غير موجود');
    return a;
  }
  async function getCustody(id) {
    const c = await db.prepare(CUSTODY_SELECT + ' WHERE c.id = ?').get(int(id, { min: 1, required: true, name: 'العهدة' }));
    if (!c) throw new HttpError(404, 'العهدة غير موجودة');
    return c;
  }
  async function readAsset(b, prev) {
    const has = (k) => !prev || k in b;
    const out = {};
    if (has('name')) out.name = str(b.name, { max: 150, required: true, name: 'اسم الأصل' });
    if (has('category')) out.category = oneOf(b.category, AS.CATEGORIES, 'التصنيف');
    for (const [k, n, max] of [['brand', 'الماركة', 80], ['model', 'الطراز', 80], ['serial_number', 'الرقم التسلسلي', 80], ['location_note', 'الموقع', 150],
      ['supplier', 'المورّد', 150], ['invoice_number', 'رقم الفاتورة', 60], ['notes', 'الملاحظات', 2000]]) if (has(k)) out[k] = str(b[k], { max, name: n });
    if (has('department_id')) {
      out.department_id = b.department_id ? int(b.department_id, { min: 1, name: 'الفرع/القسم' }) : null;
      if (out.department_id && !(await db.prepare('SELECT 1 FROM departments WHERE id = ?').get(out.department_id))) throw bad('الفرع/القسم غير موجود');
    }
    if (has('purchase_date')) out.purchase_date = date(b.purchase_date, 'تاريخ الشراء');
    if (has('warranty_until')) out.warranty_until = date(b.warranty_until, 'تاريخ انتهاء الضمان');
    if (has('purchase_cost')) out.purchase_cost = money(b.purchase_cost, 'تكلفة الشراء');
    if (has('salvage_value')) out.salvage_value = money(b.salvage_value, 'قيمة الخردة') || 0;
    if (has('currency')) out.currency = oneOf(b.currency, C.CURRENCIES, 'العملة', 'YER');
    if (has('useful_life_months')) out.useful_life_months = b.useful_life_months == null || b.useful_life_months === '' ? null : int(b.useful_life_months, { min: 1, max: 600, name: 'العمر الإنتاجي' });
    if (has('condition')) out.condition = oneOf(b.condition, AS.CONDITION_LABEL, 'الحالة الفنية', 'good');
    const cost = 'purchase_cost' in out ? out.purchase_cost : prev && prev.purchase_cost;
    const salvage = 'salvage_value' in out ? out.salvage_value : prev && prev.salvage_value;
    if (cost != null && salvage > cost) throw bad('قيمة الخردة أكبر من تكلفة الشراء');
    if (!prev && out.useful_life_months == null && out.purchase_cost != null) out.useful_life_months = AS.DEFAULT_LIFE[out.category] || 60;
    return out;
  }

  // ───────── البيانات المساعدة ─────────
  router.get('/assets/meta', need('view_assets'), wrap(async (req, res) => {
    const employees = await db.prepare(`SELECT e.id, e.employee_number, e.full_name, e.job_title, d.name AS department_name FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id WHERE e.is_active = 1 ORDER BY e.full_name`).all();
    const departments = await db.prepare('SELECT id, name, kind FROM departments WHERE is_active = 1 ORDER BY kind, name').all();
    res.json({
      categories: AS.CATEGORIES, default_life: AS.DEFAULT_LIFE, statuses: AS.STATUS_LABEL, conditions: AS.CONDITION_LABEL,
      custody_kinds: AS.CUSTODY_KIND, custody_statuses: AS.CUSTODY_STATUS, events: AS.EVENT_LABEL, currencies: C.CURRENCIES,
      employees, departments, can_manage: can(req.admin, 'manage_assets'), today: await todayOf(db),
    });
  }));

  // ───────── اللوحة والتنبيهات ─────────
  router.get('/assets/overview', need('view_assets'), wrap(async (req, res) => {
    const today = await todayOf(db);
    const soon = A.addDays(today, 30);
    const assets = await db.prepare(`SELECT ${ASSET_FIELDS} FROM assets a LEFT JOIN departments d ON d.id = a.department_id`).all();
    const custody = await db.prepare(CUSTODY_SELECT + " WHERE c.status = 'active'").all();
    const lastContract = {};
    for (const c of await db.prepare('SELECT employee_id, status, end_date FROM hr_contracts ORDER BY id').all()) lastContract[c.employee_id] = c;
    const byStatus = {}; const value = {}; const byCategory = {};
    for (const a of assets) {
      byStatus[a.status] = (byStatus[a.status] || 0) + 1;
      if (a.status === 'disposed') continue;
      byCategory[a.category] = (byCategory[a.category] || 0) + 1;
      if (a.purchase_cost == null) continue;
      const v = value[a.currency] ||= { currency: a.currency, currency_label: C.CURRENCIES[a.currency] || a.currency, cost: 0, book_value: 0 };
      v.cost = AS.r2(v.cost + Number(a.purchase_cost));
      v.book_value = AS.r2(v.book_value + AS.depreciation(a, today).book_value);
    }
    const cash = {};
    for (const c of custody) if (c.kind === 'cash') cash[c.currency] = AS.r2((cash[c.currency] || 0) + Number(c.amount || 0));
    const alerts = [];
    for (const c of custody) {
      const lc = lastContract[c.employee_id];
      const who = `${c.employee_name} (${c.employee_number})`;
      if (!c.employee_active) alerts.push({ type: 'inactive_holder', severity: 'danger', custody_id: c.id, text: `عهدة «${c.description}» لدى موظف موقوف: ${who}` });
      else if (lc && ['ended', 'terminated'].includes(lc.status)) alerts.push({ type: 'contract_ended', severity: 'danger', custody_id: c.id, text: `انتهى عقد ${who} ولديه عهدة «${c.description}»` });
      if (c.expected_return_date && c.expected_return_date < today) alerts.push({ type: 'overdue', severity: 'warning', custody_id: c.id, text: `تأخر إرجاع «${c.description}» من ${who} (موعده ${c.expected_return_date})` });
      if (!c.acknowledged_at && A.addDays(c.issued_date, 3) < today) alerts.push({ type: 'unacknowledged', severity: 'info', custody_id: c.id, text: `لم يُقرّ ${who} باستلام «${c.description}» في البوابة بعد` });
    }
    for (const a of assets) {
      if (a.status === 'disposed') continue;
      if (a.warranty_until && a.warranty_until >= today && a.warranty_until <= soon) alerts.push({ type: 'warranty', severity: 'warning', asset_id: a.id, text: `ينتهي ضمان ${a.name} (${a.code}) في ${a.warranty_until}` });
      if (a.status === 'maintenance') alerts.push({ type: 'maintenance', severity: 'info', asset_id: a.id, text: `${a.name} (${a.code}) في الصيانة` });
      if (a.status === 'lost') alerts.push({ type: 'lost', severity: 'danger', asset_id: a.id, text: `${a.name} (${a.code}) مسجّل كمفقود` });
    }
    const order = { danger: 0, warning: 1, info: 2 };
    alerts.sort((x, y) => order[x.severity] - order[y.severity]);
    res.json({
      total: assets.filter((a) => a.status !== 'disposed').length, by_status: byStatus, by_category: byCategory, value: Object.values(value),
      custody: { active: custody.length, employees: new Set(custody.map((c) => c.employee_id)).size, cash: Object.entries(cash).map(([k, v]) => ({ currency: k, currency_label: C.CURRENCIES[k] || k, amount: v })) },
      alerts, today,
    });
  }));

  // ───────── سجل الأصول ─────────
  router.get('/assets', need('view_assets'), wrap(async (req, res) => {
    const today = await todayOf(db);
    const rows = await db.prepare(`SELECT ${ASSET_FIELDS}, (SELECT e.full_name FROM asset_custody c JOIN employees e ON e.id = c.employee_id WHERE c.asset_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS holder_name
      FROM assets a LEFT JOIN departments d ON d.id = a.department_id ORDER BY a.code`).all();
    res.json({ items: rows.map((a) => assetOut(a, today)) });
  }));

  router.post('/assets', need('manage_assets'), wrap(async (req, res) => {
    const b = req.body || {};
    const f = await readAsset(b, null);
    let code = str(b.code, { max: 40, name: 'رقم الأصل' });
    if (code && (await db.prepare('SELECT 1 FROM assets WHERE code = ?').get(code))) throw bad('رقم الأصل مستخدم مسبقاً');
    const id = await tx(db, async (t) => {
      code = code || (await AS.nextAssetCode(t));
      const keys = Object.keys(f);
      const r = await t.prepare(`INSERT INTO assets (code, created_by${keys.map((k) => ', ' + k).join('')}) VALUES (?, ?${keys.map(() => ', ?').join('')})`)
        .run(code, req.admin.id, ...keys.map((k) => f[k]));
      const aid = Number(r.lastInsertRowid);
      await event(t, aid, 'created', { adminId: req.admin.id });
      return aid;
    });
    await audit(db, req, 'asset_created', { entityType: 'asset', entityId: id, details: { code } });
    res.status(201).json({ id, code });
  }));

  router.get('/assets/export.xlsx', need('view_assets'), wrap(async (req, res) => {
    const today = await todayOf(db);
    const rows = (await db.prepare(`SELECT ${ASSET_FIELDS}, (SELECT e.full_name FROM asset_custody c JOIN employees e ON e.id = c.employee_id WHERE c.asset_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS holder_name
      FROM assets a LEFT JOIN departments d ON d.id = a.department_id ORDER BY a.code`).all()).map((a) => assetOut(a, today));
    const wb = new ExcelJS.Workbook();
    wb.creator = 'أبو حذيفة للصرافة والتحويلات';
    const ws = wb.addWorksheet('سجل الأصول', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      ['code', 'رقم الأصل', 12], ['name', 'الأصل', 26], ['category_label', 'التصنيف', 20], ['brand', 'الماركة', 14], ['model', 'الطراز', 14], ['serial_number', 'الرقم التسلسلي', 18],
      ['department_name', 'الفرع/القسم', 18], ['status_label', 'الحالة', 14], ['holder_name', 'لدى الموظف', 20], ['condition_label', 'الحالة الفنية', 10],
      ['purchase_date', 'تاريخ الشراء', 12], ['purchase_cost', 'التكلفة', 14], ['currency', 'العملة', 8], ['useful_life_months', 'العمر (شهر)', 10],
      ['accumulated', 'مجمع الإهلاك', 14], ['book_value', 'القيمة الدفترية', 14], ['warranty_until', 'نهاية الضمان', 12], ['supplier', 'المورّد', 18], ['invoice_number', 'الفاتورة', 12],
    ].map(([key, header, width]) => ({ key, header, width }));
    for (const a of rows) ws.addRow({ ...a, accumulated: a.depreciation.accumulated, book_value: a.depreciation.book_value });
    for (const k of ['purchase_cost', 'accumulated', 'book_value']) ws.getColumn(k).numFmt = '#,##0.##';
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
    await audit(db, req, 'assets_exported', { entityType: 'asset', details: { count: rows.length } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="assets-${today}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));

  router.get('/assets/:id', need('view_assets'), wrap(async (req, res) => {
    const a = await getAsset(req.params.id);
    const today = await todayOf(db);
    const custody = (await db.prepare(CUSTODY_SELECT + ' WHERE c.asset_id = ? ORDER BY c.id DESC').all(a.id)).map(custodyOut);
    const events = await db.prepare(`SELECT ev.*, e.full_name AS employee_name, u.full_name AS admin_name FROM asset_events ev
      LEFT JOIN employees e ON e.id = ev.employee_id LEFT JOIN admin_users u ON u.id = ev.admin_id WHERE ev.asset_id = ? ORDER BY ev.id DESC`).all(a.id);
    res.json({ asset: assetOut(a, today), custody, events: events.map((e) => ({ ...e, kind_label: AS.EVENT_LABEL[e.kind] || e.kind })) });
  }));

  router.patch('/assets/:id', need('manage_assets'), wrap(async (req, res) => {
    const a = await getAsset(req.params.id);
    const b = req.body || {};
    const f = await readAsset(b, a);
    if ('code' in b) {
      const code = str(b.code, { max: 40, required: true, name: 'رقم الأصل' });
      if (code !== a.code && (await db.prepare('SELECT 1 FROM assets WHERE code = ? AND id != ?').get(code, a.id))) throw bad('رقم الأصل مستخدم مسبقاً');
      f.code = code;
    }
    const keys = Object.keys(f);
    if (!keys.length) return res.json({ ok: true });
    await tx(db, async (t) => {
      await t.prepare(`UPDATE assets SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => f[k]), now(), a.id);
      await event(t, a.id, 'updated', { adminId: req.admin.id });
    });
    await audit(db, req, 'asset_updated', { entityType: 'asset', entityId: a.id });
    res.json({ ok: true });
  }));

  /** تغيير حالة الأصل خارج العهدة: صيانة، عودة من الصيانة، فقد، استبعاد، إعادة للخدمة. */
  const TRANSITIONS = {
    maintenance: { from: ['available'], to: 'maintenance' },
    repaired: { from: ['maintenance'], to: 'available' },
    lost: { from: ['available', 'maintenance'], to: 'lost' },
    disposed: { from: ['available', 'maintenance', 'lost'], to: 'disposed' },
    restored: { from: ['lost', 'disposed'], to: 'available' },
  };
  router.post('/assets/:id/status', need('manage_assets'), wrap(async (req, res) => {
    const a = await getAsset(req.params.id);
    const b = req.body || {};
    const action = String(b.action || '');
    const tr = TRANSITIONS[action];
    if (!tr) throw bad('إجراء غير معروف');
    if (a.status === 'assigned') throw bad('الأصل مسلّم كعهدة. استرجعه من الموظف أولاً');
    if (!tr.from.includes(a.status)) throw bad(`لا يمكن «${AS.EVENT_LABEL[action]}» والأصل ${AS.STATUS_LABEL[a.status]}`);
    const note = str(b.note, { max: 500, required: ['lost', 'disposed', 'restored'].includes(action), name: 'السبب' });
    const cond = b.condition ? oneOf(b.condition, AS.CONDITION_LABEL, 'الحالة الفنية') : null;
    await tx(db, async (t) => {
      await t.prepare(`UPDATE assets SET status = ?, ${cond ? 'condition = ?, ' : ''}disposed_at = ?, disposal_reason = ?, updated_at = ? WHERE id = ?`)
        .run(tr.to, ...(cond ? [cond] : []), tr.to === 'disposed' ? now() : null, tr.to === 'disposed' ? note : null, now(), a.id);
      await event(t, a.id, action, { note, adminId: req.admin.id });
    });
    await audit(db, req, 'asset_' + action, { entityType: 'asset', entityId: a.id, details: { from: a.status, to: tr.to } });
    res.json({ ok: true, status: tr.to });
  }));

  router.delete('/assets/:id', need('manage_assets'), wrap(async (req, res) => {
    const a = await getAsset(req.params.id);
    const used = (await db.prepare('SELECT COUNT(*) c FROM asset_custody WHERE asset_id = ?').get(a.id)).c;
    if (Number(used)) throw bad('للأصل سجل عهد، لذلك لا يُحذف. استخدم «استبعاد» بدلاً من ذلك');
    await db.prepare('DELETE FROM assets WHERE id = ?').run(a.id);
    await audit(db, req, 'asset_deleted', { entityType: 'asset', entityId: a.id, details: { code: a.code, name: a.name } });
    res.json({ ok: true });
  }));

  // ───────── العهد ─────────
  router.get('/custody', need('view_assets'), wrap(async (req, res) => {
    const where = []; const args = [];
    const st = String(req.query.status || 'active');
    if (st !== 'all') { where.push('c.status = ?'); args.push(oneOf(st, AS.CUSTODY_STATUS, 'الحالة')); }
    if (req.query.employee) { where.push('c.employee_id = ?'); args.push(int(req.query.employee, { min: 1, name: 'الموظف' })); }
    if (req.query.kind) { where.push('c.kind = ?'); args.push(oneOf(req.query.kind, AS.CUSTODY_KIND, 'النوع')); }
    const rows = await db.prepare(CUSTODY_SELECT + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY c.issued_date DESC, c.id DESC LIMIT 2000').all(...args);
    res.json({ items: rows.map(custodyOut) });
  }));

  router.get('/custody/:id', need('view_assets'), wrap(async (req, res) => {
    const c = await getCustody(req.params.id);
    res.json({ custody: custodyOut(c), company: { name: 'أبو حذيفة للصرافة والتحويلات' } });
  }));

  router.post('/custody', need('manage_assets'), wrap(async (req, res) => {
    const b = req.body || {};
    const kind = oneOf(b.kind, AS.CUSTODY_KIND, 'نوع العهدة');
    const empId = int(b.employee_id, { min: 1, required: true, name: 'الموظف' });
    const emp = await db.prepare('SELECT id, full_name, is_active FROM employees WHERE id = ?').get(empId);
    if (!emp) throw bad('الموظف غير موجود');
    if (!emp.is_active) throw bad('الموظف موقوف؛ لا تُسلَّم له عهدة');
    const issued = date(b.issued_date, 'تاريخ التسليم') || (await todayOf(db));
    const expected = date(b.expected_return_date, 'موعد الإرجاع');
    if (expected && expected < issued) throw bad('موعد الإرجاع قبل تاريخ التسليم');
    const note = str(b.note, { max: 500, name: 'الملاحظات' });
    const condition = b.condition_out ? oneOf(b.condition_out, AS.CONDITION_LABEL, 'الحالة عند التسليم') : null;
    let asset = null; let description = str(b.description, { max: 200, name: 'الوصف' });
    let amount = null; let currency = null; let quantity = 1;
    if (kind === 'asset') {
      asset = await getAsset(b.asset_id);
      if (asset.status !== 'available') throw bad(`الأصل ${AS.STATUS_LABEL[asset.status]}، لا يمكن تسليمه`);
      description = description || `${asset.name} (${asset.code})`;
    } else if (kind === 'cash') {
      amount = money(b.amount, 'المبلغ', { required: true });
      if (!amount) throw bad('المبلغ مطلوب');
      currency = oneOf(b.currency, C.CURRENCIES, 'العملة', 'YER');
      description = description || 'عهدة نقدية';
    } else {
      if (!description) throw bad('اكتب وصف الغرض المسلَّم');
      quantity = b.quantity ? int(b.quantity, { min: 1, max: 10000, name: 'الكمية' }) : 1;
    }
    const id = await tx(db, async (t) => {
      const ref = await AS.nextCustodyRef(t);
      const r = await t.prepare(`INSERT INTO asset_custody (reference, employee_id, kind, asset_id, description, quantity, amount, currency, issued_date, expected_return_date, condition_out, issue_note, issued_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ref, empId, kind, asset ? asset.id : null, description, quantity, amount, currency, issued, expected, condition || (asset ? asset.condition : null), note, req.admin.id);
      const cid = Number(r.lastInsertRowid);
      if (asset) {
        await t.prepare("UPDATE assets SET status = 'assigned', updated_at = ? WHERE id = ?").run(now(), asset.id);
        await event(t, asset.id, 'assigned', { employeeId: empId, custodyId: cid, note, adminId: req.admin.id });
      }
      return cid;
    });
    let notified = 0;
    if (bool(b.notify == null ? true : b.notify)) {
      const n = await notifyEmployees(db, config, [empId], { kind: 'custody', title: 'عهدة جديدة باسمك', body: `سُلّمت لك عهدة: ${description}. راجعها في «عهدتي» وأقرّ باستلامها.`, link: '#/custody' }, { adminId: req.admin.id });
      notified = n.count;
    }
    await audit(db, req, 'custody_issued', { entityType: 'custody', entityId: id, details: { employee_id: empId, kind, asset_id: asset ? asset.id : null, amount } });
    res.status(201).json({ id, notified });
  }));

  router.post('/custody/:id/return', need('manage_assets'), wrap(async (req, res) => {
    const c = await getCustody(req.params.id);
    if (c.status !== 'active') throw bad('العهدة مغلقة');
    const b = req.body || {};
    const returned = date(b.returned_date, 'تاريخ الإرجاع') || (await todayOf(db));
    if (returned < c.issued_date) throw bad('تاريخ الإرجاع قبل تاريخ التسليم');
    const cond = b.condition_in ? oneOf(b.condition_in, AS.CONDITION_LABEL, 'الحالة عند الإرجاع') : null;
    const note = str(b.note, { max: 500, name: 'الملاحظات' });
    let returnedAmount = null;
    if (c.kind === 'cash') {
      returnedAmount = money(b.returned_amount, 'المبلغ المُعاد', { required: true });
      if (returnedAmount > Number(c.amount)) throw bad('المبلغ المُعاد أكبر من العهدة');
      if (returnedAmount < Number(c.amount) && !note) throw bad('اكتب ما صُرف من العهدة (الفواتير أو السبب)');
    }
    const toMaint = c.asset_id && (b.asset_status === 'maintenance' || cond === 'damaged');
    await tx(db, async (t) => {
      await t.prepare(`UPDATE asset_custody SET status = 'returned', returned_date = ?, condition_in = ?, returned_amount = ?, return_note = ?, received_by = ?, updated_at = ? WHERE id = ?`)
        .run(returned, cond, returnedAmount, note, req.admin.id, now(), c.id);
      if (c.asset_id) {
        await t.prepare(`UPDATE assets SET status = ?, ${cond ? 'condition = ?, ' : ''}updated_at = ? WHERE id = ?`).run(toMaint ? 'maintenance' : 'available', ...(cond ? [cond] : []), now(), c.asset_id);
        await event(t, c.asset_id, 'returned', { employeeId: c.employee_id, custodyId: c.id, note, adminId: req.admin.id });
        if (toMaint) await event(t, c.asset_id, 'maintenance', { note: 'أُرسل للصيانة بعد الاسترجاع', adminId: req.admin.id });
      }
    });
    await audit(db, req, 'custody_returned', { entityType: 'custody', entityId: c.id, details: { returned_amount: returnedAmount } });
    res.json({ ok: true });
  }));

  router.post('/custody/:id/lost', need('manage_assets'), wrap(async (req, res) => {
    const c = await getCustody(req.params.id);
    if (c.status !== 'active') throw bad('العهدة مغلقة');
    const note = str((req.body || {}).note, { max: 500, required: true, name: 'تفاصيل الفقد' });
    const today = await todayOf(db);
    await tx(db, async (t) => {
      await t.prepare("UPDATE asset_custody SET status = 'lost', return_note = ?, received_by = ?, returned_date = ?, updated_at = ? WHERE id = ?").run(note, req.admin.id, today, now(), c.id);
      if (c.asset_id) {
        await t.prepare("UPDATE assets SET status = 'lost', updated_at = ? WHERE id = ?").run(now(), c.asset_id);
        await event(t, c.asset_id, 'lost', { employeeId: c.employee_id, custodyId: c.id, note, adminId: req.admin.id });
      }
    });
    await audit(db, req, 'custody_lost', { entityType: 'custody', entityId: c.id });
    res.json({ ok: true });
  }));
}

// ═════════════ البوابة ═════════════
function registerPortalCustodyRoutes(router, { db, ready, wrap, fail }) {
  router.get('/custody', ready, wrap(async (req, res) => {
    const rows = await db.prepare(`SELECT c.id, c.reference, c.kind, c.description, c.quantity, c.amount, c.currency, c.issued_date, c.expected_return_date,
      c.condition_out, c.acknowledged_at, c.status, c.returned_date, c.returned_amount, a.code AS asset_code, a.serial_number AS asset_serial
      FROM asset_custody c LEFT JOIN assets a ON a.id = c.asset_id WHERE c.employee_id = ?
      ORDER BY CASE WHEN c.status = 'active' THEN 0 ELSE 1 END, c.issued_date DESC, c.id DESC LIMIT 100`).all(req.emp.id);
    res.json({ items: rows.map(custodyOut) });
  }));
  router.post('/custody/:id/acknowledge', ready, wrap(async (req, res) => {
    const c = await db.prepare('SELECT * FROM asset_custody WHERE id = ? AND employee_id = ?').get(Number(req.params.id) || 0, req.emp.id);
    if (!c) return fail(res, 404, 'العهدة غير موجودة.');
    if (c.status !== 'active') return fail(res, 400, 'العهدة مغلقة.');
    if (!c.acknowledged_at) {
      await tx(db, async (t) => {
        await t.prepare('UPDATE asset_custody SET acknowledged_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), c.id);
        if (c.asset_id) await t.prepare("INSERT INTO asset_events (asset_id, kind, employee_id, custody_id) VALUES (?, 'acknowledged', ?, ?)").run(c.asset_id, req.emp.id, c.id);
      });
    }
    res.json({ ok: true });
  }));
}

module.exports = { registerAdminAssetRoutes, registerPortalCustodyRoutes };
