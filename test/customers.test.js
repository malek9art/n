'use strict';
/* نموذج فتح الحساب العام + أرشيف العملاء في لوحة التحكم. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, adminLogin } = require('./helpers');

// أصغر صور صالحة: توقيعات PNG و PDF حقيقية (يُتحقق من النوع بالبايتات لا بالامتداد)
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
// صورة الكاميرا تصل بصيغة JPEG (يُفحص التوقيع FF D8 FF)
const JPG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]).toString('base64');
const EXE = 'data:image/png;base64,' + Buffer.from('MZ\x90\x00 this is not an image').toString('base64');

function isoYearsAgo(y) { const d = new Date(); d.setFullYear(d.getFullYear() - y); return d.toISOString().slice(0, 10); }

function validData(over = {}) {
  return {
    account_type: 'individual', currencies: ['YER', 'USD'], purposes: ['receive'], expected_volume: 'lt1k',
    full_name: 'خالد محمد علي اليمني', gender: 'male', birth_date: isoYearsAgo(30), nationality: 'YE',
    occupation: 'موظف', source_of_funds: 'salary', id_type: 'national_id', id_number: '01020304050',
    id_issue_date: isoYearsAgo(2), id_expiry_date: isoYearsAgo(-5), phone: '٧٧٧٤٤٤٥٥٥', whatsapp: '+966 50 123 4567', city: 'عدن',
    acts_for_self: 'yes', is_pep: 'no', consent: true, ...over,
  };
}

test('نموذج فتح الحساب وسجلات العملاء', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const pub = client(srv.base);
  const branches = (await pub.get('/api/accounts/form')).body.branches;
  const branch = branches.length ? branches[0].id : undefined;
  const submit = (data, documents = { doc_id_front: { name: 'id.png', data: PNG }, doc_id_back: { name: 'id-back.png', data: PNG }, doc_selfie: { name: 'selfie.jpg', data: JPG } }, extra = {}) =>
    pub.post('/api/accounts/submit', { data: { branch_id: branch, ...data }, documents, ...extra });

  const owner = await adminLogin(srv.base, 'owner');
  const manager = await adminLogin(srv.base, 'manager');
  const analyst = await adminLogin(srv.base, 'analyst');
  let firstId;

  await t.test('الصفحات: الجذر للوحة التحكم، ورابطان مستقلان للاستبيان والنموذج', async () => {
    const anon = client(srv.base);
    assert.match((await anon.get('/')).text, /admin\.js/);
    assert.match((await anon.get('/open-account')).text, /account\.js/);
    assert.match((await anon.get('/survey')).text, /survey\.js/);
    assert.equal((await anon.get('/admin')).status, 301);
    const form = await anon.get('/api/accounts/form');
    assert.equal(form.body.open, true);
    assert.ok(Array.isArray(form.body.branches));
  });

  await t.test('طلب صالح يُحفظ برقم مرجعي مع الوثيقة', async () => {
    const r = await submit(validData());
    assert.equal(r.status, 201, r.text);
    assert.match(r.body.reference, /^AC-\d{4}-00001$/);
    const row = (await srv.db.prepare('SELECT * FROM customer_applications WHERE reference = ?').get(r.body.reference));
    firstId = row.id;
    assert.equal(row.status, 'new');
    assert.equal(row.phone, '777444555', 'تحويل الأرقام العربية');
    assert.equal(row.source, 'online');
    assert.equal(row.whatsapp, '+966501234567');
    assert.ok(!('mother_name' in JSON.parse(row.data)), 'حقل اسم الأم أُزيل');
    const docs = (await srv.db.prepare('SELECT kind, mime FROM customer_documents WHERE application_id = ? ORDER BY id').all(row.id));
    assert.deepEqual(docs.map((d) => d.kind), ['doc_id_front', 'doc_id_back', 'doc_selfie']);
    assert.equal(docs[2].mime, 'image/jpeg');
  });

  await t.test('رفض البيانات غير الصالحة مع أخطاء لكل حقل', async () => {
    const r = await submit(validData({ birth_date: isoYearsAgo(15), id_expiry_date: isoYearsAgo(1), full_name: 'خالد', consent: false, whatsapp: '' }), {});
    assert.equal(r.status, 422);
    for (const k of ['birth_date', 'id_expiry_date', 'full_name', 'consent', 'doc_id_front', 'doc_id_back', 'doc_selfie', 'whatsapp']) assert.ok(r.body.fields[k], k);
    // البطاقة الشخصية بدون الوجه الخلفي تُرفض
    const noBack = await submit(validData(), { doc_id_front: { name: 'id.png', data: PNG }, doc_selfie: { name: 'selfie.jpg', data: JPG } });
    assert.equal(noBack.status, 422);
    assert.deepEqual(Object.keys(noBack.body.fields), ['doc_id_back']);
    const png = await submit(validData(), { doc_id_front: { name: 'id.png', data: PNG }, doc_id_back: { name: 'b.png', data: PNG }, doc_selfie: { name: 's.png', data: PNG } });
    assert.equal(png.status, 422, 'السيلفي يجب أن يكون صورة كاميرا JPEG');
    assert.ok(png.body.fields.doc_selfie);
    const bad = await submit(validData(), { doc_id_front: { name: 'x.png', data: EXE }, doc_id_back: { name: 'b.png', data: PNG }, doc_selfie: { name: 'selfie.jpg', data: JPG } });
    assert.equal(bad.status, 422);
    assert.ok(bad.body.fields.doc_id_front, 'نوع الملف يُفحص بالمحتوى');
    assert.equal((await srv.db.prepare('SELECT COUNT(*) c FROM customer_applications').get()).c, 1);
  });

  await t.test('حقل المصيدة: يبدو ناجحاً ولا يُحفظ', async () => {
    const r = await submit(validData(), undefined, { website: 'spam.example' });
    assert.equal(r.status, 201);
    assert.equal((await srv.db.prepare('SELECT COUNT(*) c FROM customer_applications').get()).c, 1);
  });

  await t.test('طلب تجاري بملف PDF وشخص معرّض سياسياً', async () => {
    const r = await submit(validData({ account_type: 'business', business_name: 'مؤسسة النور للتجارة', commercial_reg: 'CR-5521', business_activity: 'تجارة مواد غذائية', is_pep: 'yes', phone: '733111222', id_number: 'P99887766', id_type: 'passport' }),
      { doc_id_front: { name: 'pass.pdf', data: PDF }, doc_commercial_reg: { name: 'cr.png', data: PNG }, doc_selfie: { name: 'selfie.jpg', data: JPG } });
    assert.equal(r.status, 201, r.text);
    const kinds = (await srv.db.prepare('SELECT kind FROM customer_documents WHERE application_id = (SELECT id FROM customer_applications WHERE reference = ?) ORDER BY id').all(r.body.reference)).map((d) => d.kind);
    assert.ok(!kinds.includes('doc_id_back'), 'الجواز: الوجه الأمامي فقط');
  });

  await t.test('الإقامة: الوجه الأمامي يكفي، والوجه الخلفي لا يُطلب', async () => {
    const r = await submit(validData({ id_type: 'residence', id_number: 'R5566778', phone: '735000111' }),
      { doc_id_front: { name: 'res.png', data: PNG }, doc_id_back: { name: 'ignored.png', data: PNG }, doc_selfie: { name: 'selfie.jpg', data: JPG } });
    assert.equal(r.status, 201, r.text);
    const kinds = (await srv.db.prepare('SELECT kind FROM customer_documents WHERE application_id = (SELECT id FROM customer_applications WHERE reference = ?) ORDER BY id').all(r.body.reference)).map((d) => d.kind);
    assert.deepEqual(kinds, ['doc_id_front', 'doc_selfie'], 'الوجه الخلفي المخفي لا يُحفظ');
  });

  await t.test('الصلاحيات: المحلل لا يرى العملاء، والموظف المجهول كذلك', async () => {
    assert.equal((await analyst.get('/api/admin/customers')).status, 403);
    assert.equal((await analyst.get('/api/admin/customers/' + firstId)).status, 403);
    assert.equal((await client(srv.base).get('/api/admin/customers')).status, 401);
    assert.equal((await client(srv.base).get(`/api/admin/customers/${firstId}/documents/1`)).status, 401);
  });

  await t.test('القائمة والبحث والإحصاءات', async () => {
    const l = (await manager.get('/api/admin/customers?status=')).body;
    assert.equal(l.total, 3);
    assert.equal(l.stats.total, 3);
    assert.equal(l.stats.by_status.new, 3);
    assert.equal((await manager.get('/api/admin/customers?status=&q=777444')).body.total, 1);
    assert.equal((await manager.get('/api/admin/customers?status=&q=P99887766')).body.total, 1);
    assert.equal((await manager.get('/api/admin/customers?status=&account_type=business')).body.total, 1);
    assert.equal((await manager.get('/api/admin/customers?status=&q=' + encodeURIComponent('%'))).body.total, 0, 'الرموز الخاصة لا تطابق الكل');
  });

  await t.test('عرض السجل والمستند يُسجَّلان في سجل العمليات', async () => {
    const d = (await manager.get('/api/admin/customers/' + firstId)).body;
    assert.equal(d.can_manage, true);
    assert.equal(d.can_delete, false);
    assert.ok(d.sections.length >= 4);
    assert.equal(d.documents.length, 3);
    assert.equal(d.wa_number, '966501234567');
    const res = await manager.get(`/api/admin/customers/${firstId}/documents/${d.documents[0].id}`, { raw: true });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    const acts = (await srv.db.prepare("SELECT action FROM admin_activity_logs WHERE action LIKE 'customer_%'").all()).map((r) => r.action);
    assert.ok(acts.includes('customer_viewed'));
    assert.ok(acts.includes('customer_document_viewed'));
  });

  await t.test('المراجعة: القبول يتطلب رقم حساب فريداً، والرفض يتطلب سبباً', async () => {
    const base = '/api/admin/customers/' + firstId;
    assert.equal((await manager.patch(base, { status: 'approved' })).status, 400);
    assert.equal((await manager.patch(base, { status: 'rejected' })).status, 400);
    assert.equal((await manager.patch(base, { status: 'under_review', note: 'بانتظار أصل الهوية' })).status, 200);
    assert.equal((await manager.patch(base, { status: 'approved', account_number: 'ACC-1001' })).status, 200);
    const second = (await manager.get('/api/admin/customers?status=new')).body.items[0];
    assert.equal((await manager.patch('/api/admin/customers/' + second.id, { status: 'approved', account_number: 'ACC-1001' })).status, 409);
    const d = (await manager.get(base)).body;
    assert.equal(d.status, 'approved');
    assert.equal(d.account_number, 'ACC-1001');
    const changes = d.events.filter((e) => e.action === 'status_changed').map((e) => e.to_status);
    assert.deepEqual(changes.sort(), ['approved', 'under_review']);
    assert.equal((await manager.get('/api/admin/customers?status=approved&q=ACC-1001')).body.total, 1, 'البحث برقم الحساب');
    assert.equal((await manager.get('/api/admin/customers?status=&q=966501234567')).body.total >= 1, true, 'البحث برقم الواتساب');
  });

  await t.test('واتساب: تسجيل الإرسال في سجل العميل والعمليات', async () => {
    const r = await manager.post(`/api/admin/customers/${firstId}/whatsapp`, { status: 'approved' });
    assert.equal(r.status, 200, r.text);
    const d = (await manager.get('/api/admin/customers/' + firstId)).body;
    assert.ok(d.events.some((e) => e.action === 'whatsapp_sent'));
    assert.equal((await analyst.post(`/api/admin/customers/${firstId}/whatsapp`, {})).status, 403);
  });

  await t.test('تقرير PDF: الكل أو حسب الفلاتر، مختصر أو كامل', async () => {
    const all = await manager.get('/api/admin/customers/report?status=');
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.items.length, 3);
    assert.equal(all.body.full, false);
    const full = (await manager.get('/api/admin/customers/report?status=approved&full=1')).body;
    assert.equal(full.items.length, 1);
    assert.ok(full.items[0].sections.length >= 4 && full.items[0].documents.length === 3);
    assert.equal(full.filters.status_label, 'مقبول — تم فتح الحساب');
    assert.equal((await analyst.get('/api/admin/customers/report')).status, 403);
    assert.ok((await srv.db.prepare("SELECT COUNT(*) c FROM admin_activity_logs WHERE action = 'customers_pdf'").get()).c >= 2);
  });

  await t.test('إرفاق مستند لاحقاً والإدخال من الفرع', async () => {
    const up = await manager.post(`/api/admin/customers/${firstId}/documents`, { kind: 'other', label: 'عقد موقّع', document: { name: 'c.pdf', data: PDF } });
    assert.equal(up.status, 201, up.text);
    // الإدخال في الفرع (العميل حاضر) لا يُلزم بسيلفي الكاميرا
    const staff = await manager.post('/api/admin/customers', { data: { branch_id: branch, ...validData({ id_number: '7788990011', phone: '711000111' }) }, documents: { doc_id_front: { name: 'id.png', data: PNG }, doc_id_back: { name: 'b.png', data: PNG } } });
    assert.equal(staff.status, 201, staff.text);
    assert.equal((await srv.db.prepare('SELECT source FROM customer_applications WHERE reference = ?').get(staff.body.reference)).source, 'staff');
  });

  await t.test('تعديل بيانات السجل وتصحيحها مع حفظ ما تغيّر في السجل', async () => {
    assert.equal((await analyst.get(`/api/admin/customers/${firstId}/data`)).status, 403);
    const cur = await manager.get(`/api/admin/customers/${firstId}/data`);
    assert.equal(cur.status, 200, cur.text);
    assert.equal(cur.body.data.full_name, 'خالد محمد علي اليمني');
    const data = { ...cur.body.data, full_name: 'خالد محمد علي اليمنى', city: 'صنعاء', id_expiry_date: isoYearsAgo(1) };
    delete data.consent; // الإقرار لا يُعدَّل ويبقى كما وقّعه العميل
    assert.equal((await analyst.put(`/api/admin/customers/${firstId}/data`, { data })).status, 403);
    const bad = await manager.put(`/api/admin/customers/${firstId}/data`, { data: { ...data, phone: '12' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.fields.phone);
    const r = await manager.put(`/api/admin/customers/${firstId}/data`, { data });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.changed, 3, 'الاسم والمدينة وتاريخ الانتهاء (المنتهي مقبول عند تصحيح سجل قديم)');
    const row = await srv.db.prepare('SELECT full_name, data FROM customer_applications WHERE id = ?').get(firstId);
    assert.equal(row.full_name, 'خالد محمد علي اليمنى');
    assert.equal(JSON.parse(row.data).consent, true);
    assert.equal(JSON.parse(row.data).city, 'صنعاء');
    const ev = await srv.db.prepare("SELECT note FROM customer_events WHERE application_id = ? AND action = 'data_edited'").get(firstId);
    assert.match(ev.note, /عدن ← صنعاء/);
    assert.ok(await srv.db.prepare("SELECT 1 FROM admin_activity_logs WHERE action = 'customer_data_edited'").get());
    const same = await manager.put(`/api/admin/customers/${firstId}/data`, { data });
    assert.equal(same.body.changed, 0);
    assert.equal((await manager.put('/api/admin/customers/999999/data', { data })).status, 404);
  });

  await t.test('محرر الصور: النسخة المعدّلة تُحفظ مستنداً جديداً ويبقى الأصل', async () => {
    const docs = await srv.db.prepare('SELECT id, kind, mime FROM customer_documents WHERE application_id = ? ORDER BY id').all(firstId);
    const img = docs.find((d) => d.kind === 'doc_id_front');
    const pdf = docs.find((d) => d.mime === 'application/pdf');
    const url = `/api/admin/customers/${firstId}/documents/${img.id}/edited`;
    assert.equal((await analyst.post(url, { document: { name: 'e.jpg', data: JPG } })).status, 403);
    assert.equal((await manager.post(url, { document: { name: 'e.pdf', data: PDF } })).status, 400, 'الناتج يجب أن يكون صورة');
    assert.equal((await manager.post(`/api/admin/customers/${firstId}/documents/${pdf.id}/edited`, { document: { name: 'e.jpg', data: JPG } })).status, 400, 'ملفات PDF لا تُحرَّر');
    const r = await manager.post(url, { document: { name: 'e.jpg', data: JPG }, operations: ['تدوير 90°', 'قص'] });
    assert.equal(r.status, 201, r.text);
    const nd = await srv.db.prepare('SELECT kind, label, mime FROM customer_documents WHERE id = ?').get(r.body.id);
    assert.equal(nd.kind, 'doc_id_front');
    assert.equal(nd.mime, 'image/jpeg');
    assert.match(nd.label, /\(معدّلة\)$/);
    assert.ok(await srv.db.prepare('SELECT 1 FROM customer_documents WHERE id = ?').get(img.id), 'الأصل محفوظ');
    // تحرير النسخة المعدّلة مرة أخرى لا يكرر اللاحقة
    const r2 = await manager.post(`/api/admin/customers/${firstId}/documents/${r.body.id}/edited`, { document: { name: 'e.jpg', data: JPG } });
    assert.doesNotMatch((await srv.db.prepare('SELECT label FROM customer_documents WHERE id = ?').get(r2.body.id)).label, /معدّلة.*معدّلة/);
    const ev = await srv.db.prepare("SELECT note FROM customer_events WHERE application_id = ? AND action = 'document_edited'").get(firstId);
    assert.match(ev.note, /تدوير 90°، قص/);
  });

  await t.test('CSRF مطلوب لعمليات التعديل', async () => {
    const r = await manager.patch('/api/admin/customers/' + firstId, { status: 'archived' }, { headers: { 'x-csrf-token': 'forged' } });
    assert.equal(r.status, 403);
  });

  await t.test('التصدير و QR', async () => {
    const x = await owner.get('/api/admin/customers/export.xlsx?status=', { raw: true });
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    assert.ok((await x.arrayBuffer()).byteLength > 4000);
    const q = await owner.get('/api/admin/qr.svg?text=' + encodeURIComponent(srv.base + '/open-account'), { raw: true });
    assert.equal(q.status, 200);
    assert.match(await q.text(), /<svg/);
    assert.equal((await owner.get('/api/admin/qr.svg?text=javascript:alert(1)')).status, 400);
  });

  await t.test('الحذف للمالك فقط ويحذف المستندات', async () => {
    assert.equal((await manager.del('/api/admin/customers/' + firstId)).status, 403);
    assert.equal((await owner.del('/api/admin/customers/' + firstId)).status, 200);
    assert.equal((await srv.db.prepare('SELECT COUNT(*) c FROM customer_documents WHERE application_id = ?').get(firstId)).c, 0);
  });

  await t.test('إيقاف النموذج العام', async () => {
    assert.equal((await manager.post('/api/admin/customers/form-status', { open: false })).status, 200);
    assert.equal((await client(srv.base).get('/api/accounts/form')).body.open, false);
    assert.equal((await submit(validData())).status, 403);
    await manager.post('/api/admin/customers/form-status', { open: true });
  });
});
