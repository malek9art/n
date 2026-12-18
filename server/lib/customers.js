'use strict';
/* منطق طلبات فتح الحساب وأرشيف العملاء. */
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const AccountDef = require('../../public/assets/account-def.js');
const { tx, now } = require('../db');

class CustomerError extends Error {
  constructor(message, fields, status = 422) { super(message); this.fields = fields; this.status = status; }
}

const STATUS_LABEL = Object.fromEntries(AccountDef.STATUSES.map((s) => [s.value, s.label]));
const FILE_FIELDS = AccountDef.FIELDS.filter((f) => AccountDef.isFileField(f));
// doc_photo: حقل قديم (صورة شخصية) يبقى معروفاً لعرض السجلات السابقة
const FILE_LABEL = { ...Object.fromEntries(FILE_FIELDS.map((f) => [f.key, f.label])), doc_photo: 'صورة شخصية' };

/** الفروع المتاحة في النموذج: الفروع النشطة، وإن لم توجد فكل الأقسام النشطة. */
async function listBranches(db) {
  let rows = (await db.prepare("SELECT id, name FROM departments WHERE is_active = 1 AND kind = 'branch' ORDER BY name").all());
  if (!rows.length) rows = (await db.prepare('SELECT id, name FROM departments WHERE is_active = 1 ORDER BY name').all());
  return rows;
}

/** يتعرف على نوع الملف من محتواه (لا يُوثق بالنوع الذي يرسله المتصفح). */
function sniffMime(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

/** يفك ترميز مستند base64 ويتحقق من نوعه وحجمه. */
function decodeDocument(doc, fieldName, maxBytes = AccountDef.MAX_FILE_BYTES) {
  if (!doc || typeof doc !== 'object' || typeof doc.data !== 'string') throw new CustomerError('مستند غير صالح', { [fieldName]: 'ملف غير صالح' });
  const b64 = doc.data.replace(/^data:[^;]+;base64,/, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new CustomerError('مستند غير صالح', { [fieldName]: 'ملف غير صالح' });
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new CustomerError('مستند فارغ', { [fieldName]: 'الملف فارغ' });
  if (buf.length > maxBytes) throw new CustomerError('حجم المستند كبير', { [fieldName]: `حجم الملف يتجاوز ${+(maxBytes / 1048576).toFixed(1)} ميجابايت` });
  const mime = sniffMime(buf);
  if (!mime) throw new CustomerError('نوع المستند غير مدعوم', { [fieldName]: 'الأنواع المسموحة: JPG أو PNG أو WEBP أو PDF' });
  const name = String(doc.name || '').replace(/[^\p{L}\p{N}._\- ]/gu, '').slice(0, 120) || 'document';
  return { content: buf, mime, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), filename: name };
}

async function insertDocument(db, applicationId, kind, label, decoded, adminId = null) {
  return Number((await db.prepare(`INSERT INTO customer_documents (application_id, kind, label, filename, mime, size, sha256, content, uploaded_by)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(applicationId, kind, label, decoded.filename, decoded.mime, decoded.size, decoded.sha256, decoded.content, adminId)).lastInsertRowid);
}

async function addEvent(db, applicationId, action, { adminId = null, from = null, to = null, note = null } = {}) {
  (await db.prepare('INSERT INTO customer_events (application_id, admin_id, action, from_status, to_status, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(applicationId, adminId, action, from, to, note));
}

/** يتحقق من الطلب ويحفظه مع مستنداته في معاملة واحدة. */
async function createApplication(db, { data, documents, source = 'online', ip = null, adminId = null }) {
  const branches = (await listBranches(db));
  const docsIn = documents && typeof documents === 'object' && !Array.isArray(documents) ? documents : {};
  const files = {};
  for (const f of FILE_FIELDS) if (docsIn[f.key]) files[f.key] = true;
  const result = AccountDef.validate(data, { branchIds: branches.length ? branches.map((b) => b.id) : null, files, staff: source === 'staff' });
  if (!branches.length) delete result.errors.branch_id;
  if (Object.keys(result.errors).length) throw new CustomerError('يرجى تصحيح الحقول المحددة.', result.errors);
  const clean = result.data;
  // فك المستندات الظاهرة فقط
  const decoded = [];
  for (const f of AccountDef.visibleFileFields(clean)) {
    if (!docsIn[f.key]) continue;
    const doc = decodeDocument(docsIn[f.key], f.key);
    if (f.type === 'camera' && doc.mime !== 'image/jpeg') throw new CustomerError('صورة السيلفي غير صالحة', { [f.key]: 'التقط الصورة من الكاميرا مباشرة' });
    decoded.push({ field: f, doc });
  }
  if (decoded.reduce((t, d) => t + d.doc.size, 0) > AccountDef.MAX_TOTAL_BYTES) {
    throw new CustomerError('إجمالي حجم المرفقات يتجاوز 3 ميجابايت', { [decoded[0].field.key]: 'إجمالي حجم المرفقات كبير؛ استبدل ملفات PDF بصور' });
  }
  return (await tx(db, async (db) => {
    const r = (await db.prepare(`INSERT INTO customer_applications (account_type, full_name, phone, whatsapp, id_type, id_number, branch_id, business_name, data, source, submitted_ip)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(clean.account_type, clean.full_name, clean.phone, clean.whatsapp || null, clean.id_type || null, clean.id_number || null, clean.branch_id || null,
        clean.business_name || null, JSON.stringify(clean), source, ip));
    const id = Number(r.lastInsertRowid);
    const reference = `AC-${new Date().getFullYear()}-${String(id).padStart(5, '0')}`;
    (await db.prepare('UPDATE customer_applications SET reference = ? WHERE id = ?').run(reference, id));
    for (const d of decoded) (await insertDocument(db, id, d.field.key, d.field.label, d.doc, adminId));
    (await addEvent(db, id, 'submitted', { adminId, to: 'new', note: source === 'staff' ? 'أُدخل بواسطة الموظف' : null }));
    return { id, reference };
  }));
}

const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => '\\' + c)}%`;

async function listApplications(db, f = {}) {
  const where = [];
  const params = [];
  if (f.status) {
    if (f.status === 'open') where.push("a.status IN ('new','under_review')");
    else { where.push('a.status = ?'); params.push(f.status); }
  }
  if (f.account_type) { where.push('a.account_type = ?'); params.push(f.account_type); }
  if (f.branch) { where.push('a.branch_id = ?'); params.push(Number(f.branch)); }
  if (f.from) { where.push('a.created_at >= ?'); params.push(f.from); }
  if (f.to) { where.push('a.created_at < ?'); params.push(new Date(Date.parse(f.to) + 86400000).toISOString()); }
  if (f.q) {
    const q = AccountDef.normalizeDigits(String(f.q)).trim().slice(0, 100);
    const qc = q.replace(/[\s\-()]/g, '');
    where.push(`(a.reference LIKE ? ESCAPE '\\' OR a.full_name LIKE ? ESCAPE '\\' OR a.business_name LIKE ? ESCAPE '\\'
                 OR a.phone LIKE ? ESCAPE '\\' OR a.whatsapp LIKE ? ESCAPE '\\' OR a.id_number LIKE ? ESCAPE '\\' OR a.account_number LIKE ? ESCAPE '\\')`);
    params.push(like(q), like(q), like(q), like(qc), like(qc), like(qc.toUpperCase()), like(q));
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = (await db.prepare(`SELECT COUNT(*) c FROM customer_applications a ${w}`).get(...params)).c;
  const pageSize = Math.min(100, Math.max(5, Number(f.page_size) || 20));
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.max(1, Number(f.page) || 1));
  const items = (await db.prepare(`SELECT a.id, a.reference, a.status, a.account_type, a.full_name, a.business_name, a.phone, a.whatsapp, a.id_type, a.id_number,
                                   a.account_number, a.source, a.created_at, a.updated_at, d.name AS branch,
                                   (SELECT COUNT(*) FROM customer_documents c WHERE c.application_id = a.id) AS documents
                            FROM customer_applications a LEFT JOIN departments d ON d.id = a.branch_id ${w}
                            ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...params, pageSize, (page - 1) * pageSize));
  return { total, page, pages, page_size: pageSize, items: items.map((i) => ({ ...i, status_label: STATUS_LABEL[i.status] })) };
}

/** فرق التوقيت (ملي ثانية) لمنطقة زمنية في لحظة معينة — بلا مكتبات خارجية. */
function tzOffsetMs(tz, date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * حدود «هذا الشهر» و«نفس الفترة من الشهر الماضي» بتوقيت الشركة (لا بتوقيت الخادم: Vercel يعمل بـ UTC،
 * فكان أول الشهر يُحسب قبل 3 ساعات من بدايته الفعلية في عدن).
 */
function monthWindows(tz = 'Asia/Aden', now = new Date()) {
  let off;
  try { off = tzOffsetMs(tz, now); } catch { off = 0; }
  const local = new Date(now.getTime() + off);
  const y = local.getUTCFullYear(), m = local.getUTCMonth();
  const thisStart = Date.UTC(y, m, 1) - off;
  const prevStart = Date.UTC(y, m - 1, 1) - off;
  const prevEnd = Math.min(thisStart, prevStart + (now.getTime() - thisStart)); // نفس عدد الأيام المنقضية
  const iso = (t) => new Date(t).toISOString();
  return { thisStart: iso(thisStart), prevStart: iso(prevStart), prevEnd: iso(prevEnd) };
}

async function stats(db, { tz = 'Asia/Aden', now = new Date() } = {}) {
  const rows = (await db.prepare('SELECT status, COUNT(*) c FROM customer_applications GROUP BY status').all());
  const by = Object.fromEntries(AccountDef.STATUSES.map((s) => [s.value, 0]));
  for (const r of rows) by[r.status] = r.c;
  const w = monthWindows(tz, now);
  const count = async (sql, ...args) => (await db.prepare(sql).get(...args)).c;
  const CREATED = 'SELECT COUNT(*) c FROM customer_applications WHERE created_at >= ? AND created_at < ?';
  const APPROVED = "SELECT COUNT(*) c FROM customer_applications WHERE status = 'approved' AND reviewed_at >= ? AND reviewed_at < ?";
  const end = new Date(now.getTime() + 1000).toISOString();
  return {
    total: rows.reduce((a, r) => a + r.c, 0),
    by_status: by,
    this_month: (await count(CREATED, w.thisStart, end)),
    approved_this_month: (await count(APPROVED, w.thisStart, end)),
    // للمقارنة العادلة: نفس عدد الأيام من الشهر الماضي (لا الشهر كاملاً)
    last_month_to_date: (await count(CREATED, w.prevStart, w.prevEnd)),
    approved_last_month_to_date: (await count(APPROVED, w.prevStart, w.prevEnd)),
    month_start: w.thisStart,
  };
}

async function getApplication(db, id) {
  const a = (await db.prepare(`SELECT a.*, d.name AS branch, u.full_name AS reviewed_by_name FROM customer_applications a
                        LEFT JOIN departments d ON d.id = a.branch_id LEFT JOIN admin_users u ON u.id = a.reviewed_by WHERE a.id = ?`).get(Number(id)));
  if (!a) return null;
  const data = JSON.parse(a.data);
  const branches = (await db.prepare('SELECT id, name FROM departments').all());
  const sections = AccountDef.SECTIONS.filter((s) => AccountDef.sectionVisible(s, data)).map((s) => ({
    key: s.key, title: s.title, icon: s.icon,
    fields: s.fields.filter((f) => !AccountDef.isFileField(f) && f.type !== 'consent' && AccountDef.fieldVisible(f, data))
      .map((f) => ({ key: f.key, label: f.label, value: AccountDef.displayValue(f, data[f.key], { branches }), long: f.type === 'textarea' })),
  }));
  const documents = (await db.prepare(`SELECT c.id, c.kind, c.label, c.filename, c.mime, c.size, c.created_at, u.full_name AS uploaded_by_name
                                FROM customer_documents c LEFT JOIN admin_users u ON u.id = c.uploaded_by WHERE c.application_id = ? ORDER BY c.id`).all(a.id));
  const events = (await db.prepare(`SELECT e.*, u.full_name AS admin_name FROM customer_events e LEFT JOIN admin_users u ON u.id = e.admin_id
                             WHERE e.application_id = ? ORDER BY e.id DESC`).all(a.id));
  const related = (await db.prepare(`SELECT id, reference, full_name, status, created_at FROM customer_applications
                              WHERE id != ? AND ((id_number IS NOT NULL AND id_number = ?) OR phone = ?) ORDER BY id DESC LIMIT 10`)
    .all(a.id, a.id_number, a.phone)).map((r) => ({ ...r, status_label: STATUS_LABEL[r.status] }));
  delete a.data;
  return {
    ...a, wa_number: AccountDef.waNumber(a.whatsapp || a.phone), status_label: STATUS_LABEL[a.status], consent: data.consent === true, is_pep: data.is_pep === 'yes', acts_for_self: data.acts_for_self !== 'no',
    sections, documents, events: events.map((e) => ({ ...e, from_label: STATUS_LABEL[e.from_status] || null, to_label: STATUS_LABEL[e.to_status] || null })), related,
  };
}

async function updateStatus(db, id, { status, account_number, note }, adminId) {
  const a = (await db.prepare('SELECT * FROM customer_applications WHERE id = ?').get(Number(id)));
  if (!a) throw new CustomerError('السجل غير موجود', null, 404);
  if (!STATUS_LABEL[status]) throw new CustomerError('حالة غير صالحة', { status: 'حالة غير صالحة' }, 400);
  let acct = account_number == null ? a.account_number : AccountDef.normalizeDigits(String(account_number)).trim().slice(0, 40) || null;
  if (status === 'approved' && !acct) throw new CustomerError('أدخل رقم الحساب عند قبول الطلب', { account_number: 'رقم الحساب مطلوب عند القبول' }, 400);
  if (status === 'rejected' && !(note && String(note).trim())) throw new CustomerError('اذكر سبب الرفض', { note: 'سبب الرفض مطلوب' }, 400);
  if (acct) {
    const dup = (await db.prepare('SELECT reference FROM customer_applications WHERE account_number = ? AND id != ?').get(acct, a.id));
    if (dup) throw new CustomerError(`رقم الحساب مستخدم في السجل ${dup.reference}`, { account_number: 'رقم مكرر' }, 409);
  }
  const cleanNote = note ? String(note).trim().slice(0, 2000) : null;
  return (await tx(db, async (db) => {
    (await db.prepare(`UPDATE customer_applications SET status = ?, account_number = ?, review_note = COALESCE(?, review_note), reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`)
      .run(status, acct, cleanNote, adminId, now(), now(), a.id));
    if (status !== a.status) (await addEvent(db, a.id, 'status_changed', { adminId, from: a.status, to: status, note: cleanNote }));
    else if (cleanNote) (await addEvent(db, a.id, 'note', { adminId, note: cleanNote }));
    if (acct && acct !== a.account_number) (await addEvent(db, a.id, 'account_number_set', { adminId, note: acct }));
    return { from: a.status, to: status };
  }));
}

/** بيانات النموذج الخام لسجل (لتعبئة نموذج التعديل). */
async function getApplicationData(db, id) {
  const a = await db.prepare('SELECT id, reference, full_name, status, data FROM customer_applications WHERE id = ?').get(Number(id));
  if (!a) return null;
  return { id: a.id, reference: a.reference, full_name: a.full_name, status: a.status, data: JSON.parse(a.data) };
}

/**
 * تعديل بيانات سجل عميل وتصحيحها (بواسطة موظف مخوّل).
 * يتحقق بنفس قواعد النموذج، ويحفظ في سجل الإجراءات ما تغيّر (القيمة السابقة ← الجديدة) للمراجعة.
 */
async function updateData(db, id, data, adminId) {
  const a = await db.prepare('SELECT * FROM customer_applications WHERE id = ?').get(Number(id));
  if (!a) throw new CustomerError('السجل غير موجود', null, 404);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new CustomerError('صيغة البيانات غير صحيحة', null, 400);
  const old = JSON.parse(a.data);
  const branches = await listBranches(db);
  const ids = branches.map((b) => b.id);
  if (old.branch_id && !ids.includes(Number(old.branch_id))) ids.push(Number(old.branch_id)); // فرع السجل الأصلي يبقى مقبولاً حتى لو أُوقف
  const input = { ...data, consent: old.consent === true };
  const result = AccountDef.validate(input, { branchIds: ids.length ? ids : null, staff: true, edit: true });
  if (!branches.length) delete result.errors.branch_id;
  if (Object.keys(result.errors).length) throw new CustomerError('يرجى تصحيح الحقول المحددة.', result.errors);
  const clean = result.data;
  if (old.consent === true) clean.consent = true;
  const allBranches = await db.prepare('SELECT id, name FROM departments').all();
  const changes = [];
  for (const f of AccountDef.FIELDS) {
    if (AccountDef.isFileField(f) || f.type === 'consent') continue;
    const before = JSON.stringify(old[f.key] ?? null), after = JSON.stringify(clean[f.key] ?? null);
    if (before === after) continue;
    const show = (v) => AccountDef.displayValue(f, v, { branches: allBranches });
    changes.push(`${f.label}: ${show(old[f.key])} ← ${show(clean[f.key])}`);
  }
  if (!changes.length) return { changed: 0 };
  await tx(db, async (db) => {
    await db.prepare(`UPDATE customer_applications SET account_type = ?, full_name = ?, phone = ?, whatsapp = ?, id_type = ?, id_number = ?, branch_id = ?,
                       business_name = ?, data = ?, updated_at = ? WHERE id = ?`)
      .run(clean.account_type, clean.full_name, clean.phone, clean.whatsapp || null, clean.id_type || null, clean.id_number || null, clean.branch_id || null,
        clean.business_name || null, JSON.stringify(clean), now(), a.id);
    let note = changes.join('\n');
    if (note.length > 2000) note = note.slice(0, 1990) + '…';
    await addEvent(db, a.id, 'data_edited', { adminId, note });
  });
  return { changed: changes.length, fields: changes.map((c) => c.split(':')[0]) };
}

async function buildCustomersWorkbook(db, filters) {
  const all = (await listApplications(db, { ...filters, page_size: 100000, page: 1 }));
  const ids = all.items.map((i) => i.id);
  const rows = ids.length ? (await db.prepare(`SELECT a.*, d.name AS branch FROM customer_applications a LEFT JOIN departments d ON d.id = a.branch_id
                                        WHERE a.id IN (${ids.map(() => '?').join(',')}) ORDER BY a.id`).all(...ids)) : [];
  const branches = (await db.prepare('SELECT id, name FROM departments').all());
  const fields = AccountDef.FIELDS.filter((f) => !AccountDef.isFileField(f));
  const wb = new ExcelJS.Workbook();
  wb.creator = 'أبو حذيفة للصرافة والتحويلات';
  const ws = wb.addWorksheet('سجلات العملاء', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'الرقم المرجعي', key: 'reference', width: 16 }, { header: 'الحالة', key: 'status', width: 20 },
    { header: 'رقم الحساب', key: 'account_number', width: 16 }, { header: 'تاريخ الطلب', key: 'created_at', width: 20 },
    { header: 'المصدر', key: 'source', width: 12 },
    ...fields.map((f) => ({ header: f.label.length > 40 ? f.label.slice(0, 38) + '…' : f.label, key: f.key, width: f.type === 'textarea' ? 40 : 22 })),
    { header: 'ملاحظة المراجعة', key: 'review_note', width: 40 },
  ];
  for (const r of rows) {
    const data = JSON.parse(r.data);
    const row = { reference: r.reference, status: STATUS_LABEL[r.status], account_number: r.account_number || '', created_at: r.created_at.replace('T', ' ').slice(0, 16), source: r.source === 'staff' ? 'موظف' : 'إلكتروني', review_note: r.review_note || '' };
    for (const f of fields) row[f.key] = AccountDef.fieldVisible(f, data) ? AccountDef.displayValue(f, data[f.key], { branches }).replace(/^—$/, '') : '';
    ws.addRow(row);
  }
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF082D59' } };
  ws.getRow(1).alignment = { vertical: 'middle', wrapText: true };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  return { buffer: await wb.xlsx.writeBuffer(), count: rows.length };
}

module.exports = {
  CustomerError, STATUS_LABEL, FILE_LABEL, listBranches, sniffMime, decodeDocument, insertDocument, addEvent,
  createApplication, listApplications, stats, monthWindows, getApplication, getApplicationData, updateData, updateStatus, buildCustomersWorkbook,
};
