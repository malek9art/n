'use strict';
/* نموذج فتح الحساب العام + أرشيف العملاء في لوحة التحكم. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client, adminLogin } = require('./helpers');

// أصغر صور صالحة: توقيعات PNG و PDF حقيقية (يُتحقق من النوع بالبايتات لا بالامتداد)
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
const EXE = 'data:image/png;base64,' + Buffer.from('MZ\x90\x00 this is not an image').toString('base64');

function isoYearsAgo(y) { const d = new Date(); d.setFullYear(d.getFullYear() - y); return d.toISOString().slice(0, 10); }

function validData(over = {}) {
  return {
    account_type: 'individual', currencies: ['YER', 'USD'], purposes: ['receive'], expected_volume: 'lt1k',
    full_name: 'خالد محمد علي اليمني', gender: 'male', birth_date: isoYearsAgo(30), nationality: 'YE',
    occupation: 'موظف', source_of_funds: 'salary', id_type: 'national_id', id_number: '01020304050',
    id_issue_date: isoYearsAgo(2), id_expiry_date: isoYearsAgo(-5), phone: '٧٧٧٤٤٤٥٥٥', city: 'عدن',
    acts_for_self: 'yes', is_pep: 'no', consent: true, ...over,
  };
}

test('نموذج فتح الحساب وسجلات العملاء', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const pub = client(srv.base);
  const branches = (await pub.get('/api/accounts/form')).body.branches;
  const branch = branches.length ? branches[0].id : undefined;
  const submit = (data, documents = { doc_id_front: { name: 'id.png', data: PNG } }, extra = {}) =>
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
    const doc = (await srv.db.prepare('SELECT mime, size FROM customer_documents WHERE application_id = ?').get(row.id));
    assert.equal(doc.mime, 'image/png');
  });

  await t.test('رفض البيانات غير الصالحة مع أخطاء لكل حقل', async () => {
    const r = await submit(validData({ birth_date: isoYearsAgo(15), id_expiry_date: isoYearsAgo(1), full_name: 'خالد', consent: false }), {});
    assert.equal(r.status, 422);
    for (const k of ['birth_date', 'id_expiry_date', 'full_name', 'consent', 'doc_id_front']) assert.ok(r.body.fields[k], k);
    const bad = await submit(validData(), { doc_id_front: { name: 'x.png', data: EXE } });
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
      { doc_id_front: { name: 'pass.pdf', data: PDF }, doc_commercial_reg: { name: 'cr.png', data: PNG } });
    assert.equal(r.status, 201, r.text);
  });

  await t.test('الصلاحيات: المحلل لا يرى العملاء، والموظف المجهول كذلك', async () => {
    assert.equal((await analyst.get('/api/admin/customers')).status, 403);
    assert.equal((await analyst.get('/api/admin/customers/' + firstId)).status, 403);
    assert.equal((await client(srv.base).get('/api/admin/customers')).status, 401);
    assert.equal((await client(srv.base).get(`/api/admin/customers/${firstId}/documents/1`)).status, 401);
  });

  await t.test('القائمة والبحث والإحصاءات', async () => {
    const l = (await manager.get('/api/admin/customers?status=')).body;
    assert.equal(l.total, 2);
    assert.equal(l.stats.total, 2);
    assert.equal(l.stats.by_status.new, 2);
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
    assert.equal(d.documents.length, 1);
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
  });

  await t.test('إرفاق مستند لاحقاً والإدخال من الفرع', async () => {
    const up = await manager.post(`/api/admin/customers/${firstId}/documents`, { kind: 'other', label: 'عقد موقّع', document: { name: 'c.pdf', data: PDF } });
    assert.equal(up.status, 201, up.text);
    const staff = await manager.post('/api/admin/customers', { data: { branch_id: branch, ...validData({ id_number: '7788990011', phone: '711000111' }) }, documents: { doc_id_front: { name: 'id.png', data: PNG } } });
    assert.equal(staff.status, 201, staff.text);
    assert.equal((await srv.db.prepare('SELECT source FROM customer_applications WHERE reference = ?').get(staff.body.reference)).source, 'staff');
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
