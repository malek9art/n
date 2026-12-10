'use strict';
/* الموارد البشرية: النطاقات، الملف الوظيفي، العقود، بوابة الموظف والإشعارات. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, adminLogin, client, PASSWORD } = require('./helpers');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function portalLogin(base, number, password) {
  const c = client(base);
  const r = await c.post('/api/portal/login', { employee_number: number, password });
  if (r.status === 200) c.setCsrf(r.body.csrf);
  c.login = r;
  return c;
}

test('الموارد البشرية', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const owner = await adminLogin(srv.base, 'owner');
  const manager = await adminLogin(srv.base, 'manager');
  const hr = await adminLogin(srv.base, 'hrofficer');
  const clerk = await adminLogin(srv.base, 'clerk');
  const analyst = await adminLogin(srv.base, 'analyst');
  const emp = (await srv.db.prepare("SELECT id FROM employees WHERE employee_number = 'EMP1005'").get()).id;
  let draftId;

  await t.test('النطاقات: الموارد البشرية منفصلة، والرواتب نطاق مستقل', async () => {
    assert.deepEqual(hr.user.scopes, ['hr']);
    assert.ok(hr.user.permissions.includes('manage_hr') && !hr.user.permissions.includes('view_salaries'));
    assert.ok(manager.user.permissions.includes('manage_salaries'));
    assert.equal((await hr.get('/api/admin/hr/overview')).status, 200);
    for (const p of ['/api/admin/surveys', '/api/admin/customers', '/api/admin/logs']) assert.equal((await hr.get(p)).status, 403, p);
    // صفحة الأقسام ورموز الاستبيان انتقلت إلى مساحة الموارد البشرية
    assert.ok(hr.user.permissions.includes('manage_employees'));
    assert.equal((await hr.get('/api/admin/employees')).status, 200);
    assert.equal((await hr.get('/api/admin/departments')).status, 200);
    for (const p of ['/api/admin/hr/overview', '/api/admin/hr/employees', '/api/admin/hr/contracts']) {
      assert.equal((await clerk.get(p)).status, 403, p);
      assert.equal((await analyst.get(p)).status, 403, p);
    }
  });

  await t.test('لوحة الموارد البشرية تعرض التنبيهات', async () => {
    const o = (await manager.get('/api/admin/hr/overview')).body;
    assert.equal(o.active_contracts, 3);
    assert.equal(o.draft_contracts, 1);
    assert.ok(o.alerts.some((a) => a.type === 'contract_end' && a.days <= 20), 'عقد مؤقت ينتهي قريباً');
    assert.ok(o.alerts.some((a) => a.type === 'probation_end'), 'نهاية فترة تجربة');
    assert.ok(o.alerts.some((a) => a.type === 'id_expiry'), 'هوية تنتهي قريباً');
  });

  await t.test('الرواتب مخفية عن موظف الموارد البشرية دون نطاق الرواتب', async () => {
    const list = (await hr.get('/api/admin/hr/contracts')).body;
    assert.equal(list.salary_hidden, true);
    assert.ok(list.items.every((c) => !('basic_salary' in c) && !('total_salary' in c)));
    const active = list.items.find((c) => c.status === 'active');
    const doc = (await hr.get('/api/admin/hr/contracts/' + active.id)).body;
    assert.equal(doc.can_print, false);
    assert.ok(!JSON.stringify(doc.document).includes('180,000'));
    const m = (await manager.get('/api/admin/hr/contracts')).body;
    assert.ok(m.items.find((c) => c.reference.endsWith('0001')).total_salary === 200000);
  });

  await t.test('ملف موظف: إنشاء وتعديل الملف الوظيفي والتحقق من المدخلات', async () => {
    const r = await hr.post('/api/admin/hr/employees', { employee_number: 'HR-900', full_name: 'موظف جديد', job_title: 'صرّاف', profile: { phone: '777123456', national_id: '123', id_type: 'national_id', hire_date: '2026-01-01' } });
    assert.equal(r.status, 201, r.text);
    assert.equal((await hr.post('/api/admin/hr/employees', { employee_number: 'HR-900', full_name: 'مكرر' })).status, 400);
    assert.equal((await hr.patch('/api/admin/hr/employees/' + r.body.id, { profile: { birth_date: '2026-13-40' } })).status, 400);
    assert.equal((await hr.patch('/api/admin/hr/employees/' + r.body.id, { profile: { email: 'x' } })).status, 400);
    assert.equal((await hr.patch('/api/admin/hr/employees/' + r.body.id, { profile: { address: 'عدن', manager_id: emp } })).status, 200);
    const d = (await hr.get('/api/admin/hr/employees/' + r.body.id)).body;
    assert.equal(d.profile.address, 'عدن');
    assert.equal(d.profile.phone, '777123456');
    assert.equal(d.manager.id, emp);
  });

  await t.test('دورة العقد: مسودة ← راتب ← اعتماد ← تجديد ← إنهاء', async () => {
    // موظف الموارد البشرية ينشئ المسودة، ولا يستطيع تحديد الراتب
    let r = await hr.post('/api/admin/hr/contracts', { employee_id: emp, kind: 'temporary', start_date: '2026-01-01', basic_salary: 999 });
    assert.equal(r.status, 400, 'العقد المؤقت يحتاج تاريخ نهاية');
    r = await hr.post('/api/admin/hr/contracts', { employee_id: emp, kind: 'temporary', start_date: '2026-01-01', end_date: '2026-12-31', probation_months: 2, basic_salary: 999 });
    assert.equal(r.status, 201, r.text);
    draftId = r.body.id;
    assert.match(r.body.reference, /^CT-\d{4}-\d{4}$/);
    assert.equal(r.body.status, 'draft');
    assert.equal(r.body.weekly_hours, 48, 'القيم الافتراضية من الإعدادات');
    assert.equal((await manager.get('/api/admin/hr/contracts/' + draftId)).body.contract.basic_salary, null, 'تجاهل الراتب من دون صلاحية');
    assert.equal((await hr.post(`/api/admin/hr/contracts/${draftId}/activate`)).status, 400, 'لا اعتماد دون راتب');
    r = await manager.patch('/api/admin/hr/contracts/' + draftId, { basic_salary: 120000, allowances: [{ name: 'بدل سكن', amount: 30000 }] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.total_salary, 150000);
    assert.equal((await manager.patch('/api/admin/hr/contracts/' + draftId, { allowances: [{ name: '', amount: 5 }] })).status, 400);
    // نص العقد المعبّأ
    const doc = (await manager.get('/api/admin/hr/contracts/' + draftId)).body;
    const text = doc.document.clauses.map((c) => c.title + ' ' + c.body).join('\n');
    assert.match(text, /120,000 ريال يمني/);
    assert.match(text, /بدل سكن 30,000/);
    assert.match(text, /150,000/);
    assert.match(text, /فترة التجربة/);
    assert.match(text, /سنة واحدة/);
    assert.ok(!/\{\{/.test(text + doc.document.preamble), 'لا متغيرات غير معبّأة');
    assert.ok(doc.document.missing.includes('رقم السجل التجاري'), 'تنبيه بالبيانات الناقصة');
    // الاعتماد
    r = await hr.post(`/api/admin/hr/contracts/${draftId}/activate`);
    assert.equal(r.status, 200, r.text);
    assert.equal((await hr.patch('/api/admin/hr/contracts/' + draftId, { job_title: 'x' })).status, 400, 'العقد الساري لا يُعدَّل');
    assert.equal((await hr.del('/api/admin/hr/contracts/' + draftId)).status, 400);
    // التجديد ينشئ مسودة تبدأ بعد النهاية، واعتمادها يُنهي السابق
    r = await manager.post(`/api/admin/hr/contracts/${draftId}/renew`);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.start_date, '2027-01-01');
    assert.equal(r.body.end_date, '2027-12-31');
    assert.equal(r.body.basic_salary, 120000);
    assert.equal((await manager.post(`/api/admin/hr/contracts/${r.body.id}/activate`)).status, 200);
    const all = (await manager.get('/api/admin/hr/contracts?employee=' + emp)).body.items;
    assert.equal(all.find((c) => c.id === draftId).status, 'ended');
    assert.equal(all.filter((c) => c.status === 'active').length, 1);
    // إنهاء العقد يتطلب سبباً
    assert.equal((await manager.post(`/api/admin/hr/contracts/${r.body.id}/end`, {})).status, 400);
    assert.equal((await manager.post(`/api/admin/hr/contracts/${r.body.id}/end`, { status: 'terminated', reason: 'استقالة' })).status, 200);
  });

  await t.test('قالب العقد قابل للتعديل من الإعدادات ويُحفظ مع كل عقد جديد', async () => {
    const s = (await hr.get('/api/admin/hr/settings')).body;
    assert.ok(s.template.clauses.length >= 10);
    const tpl = { ...s.template, clauses: [...s.template.clauses, { title: 'بند الاختبار', body: 'مقر العمل: {{work_location}}', when: 'always' }] };
    assert.equal((await hr.patch('/api/admin/hr/settings', { settings: { hr_commercial_reg: '12345', hr_currency: 'XXX' } })).status, 400);
    assert.equal((await hr.patch('/api/admin/hr/settings', { settings: { hr_commercial_reg: '12345' }, template: tpl })).status, 200);
    assert.equal((await hr.patch('/api/admin/hr/settings', { template: { clauses: [] } })).status, 400);
    const r = await manager.post('/api/admin/hr/contracts', { employee_id: emp, kind: 'full_time', start_date: '2027-02-01', basic_salary: 1000 });
    const doc = (await manager.get('/api/admin/hr/contracts/' + r.body.id)).body.document;
    assert.ok(doc.clauses.some((c) => c.title === 'بند الاختبار' && /الفرع الرئيسي/.test(c.body)));
    assert.match(doc.preamble, /12345/);
    assert.ok(!doc.clauses.some((c) => c.title === 'فترة التجربة'), 'لا بند تجربة دون مدة تجربة');
    // استعادة القالب الافتراضي لا يغيّر العقود القائمة
    assert.equal((await hr.patch('/api/admin/hr/settings', { template: null })).status, 200);
    const again = (await manager.get('/api/admin/hr/contracts/' + r.body.id)).body.document;
    assert.ok(again.clauses.some((c) => c.title === 'بند الاختبار'));
    assert.equal((await manager.del('/api/admin/hr/contracts/' + r.body.id)).status, 200);
  });

  await t.test('مستندات الموظف: رفع، إظهار للموظف، وحذف', async () => {
    let r = await hr.post(`/api/admin/hr/employees/${emp}/documents`, { kind: 'certificate', expiry_date: '2030-01-01', visible_to_employee: true, document: { name: 'cert.png', data: PNG } });
    assert.equal(r.status, 201, r.text);
    assert.equal((await hr.post(`/api/admin/hr/employees/${emp}/documents`, { kind: 'cv', document: { name: 'x.txt', data: Buffer.from('hello').toString('base64') } })).status, 400, 'نوع غير مدعوم');
    const file = await hr.get('/api/admin/hr/documents/' + r.body.id, { raw: true });
    assert.equal(file.headers.get('content-type'), 'image/png');
    const hidden = await hr.post(`/api/admin/hr/employees/${emp}/documents`, { kind: 'other', label: 'ملاحظة داخلية', document: { name: 'n.png', data: PNG } });
    assert.equal(hidden.status, 201);
  });

  await t.test('حذف موظف له ملف موارد بشرية من مساحة الاستبيانات مرفوض', async () => {
    const r = await manager.del('/api/admin/employees/' + emp);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /الموارد البشرية/);
  });

  await t.test('بوابة الموظف: حساب بكلمة مرور مؤقتة ← تغيير إلزامي ← العقد والمستندات والإشعارات', async () => {
    assert.equal((await clerk.post(`/api/admin/hr/employees/${emp}/portal`, { action: 'create' })).status, 403);
    const acc = await hr.post(`/api/admin/hr/employees/${emp}/portal`, { action: 'create' });
    assert.equal(acc.status, 200, acc.text);
    assert.match(acc.body.temp_password, /^[A-Z]{4}\d{4}$/);
    const number = acc.body.employee_number;

    assert.equal((await portalLogin(srv.base, number, 'wrong-pass1')).login.status, 401);
    const p = await portalLogin(srv.base, number, acc.body.temp_password);
    assert.equal(p.login.status, 200, p.login.text);
    assert.equal(p.login.body.must_change, true);
    assert.equal((await p.get('/api/portal/home')).status, 403, 'يجب تغيير كلمة المرور أولاً');
    assert.equal((await p.post('/api/portal/password', { current_password: acc.body.temp_password, new_password: 'short1' })).status, 400);
    const ch = await p.post('/api/portal/password', { current_password: acc.body.temp_password, new_password: 'MyNewPass2026' });
    assert.equal(ch.status, 200, ch.text);
    p.setCsrf(ch.body.csrf);
    const me = (await p.get('/api/portal/me')).body;
    assert.equal(me.must_change, false);
    assert.ok(me.unread >= 2, 'إشعارات اعتماد العقد والمستند');

    const home = (await p.get('/api/portal/home')).body;
    assert.ok(!('contract' in home), 'العقد لا يظهر في البوابة');
    assert.equal((await p.get('/api/portal/contracts')).status, 404, 'لا مسار للعقود في البوابة');
    // العقد الموقّع لا يمكن إظهاره للموظف
    const signed = await hr.post(`/api/admin/hr/employees/${emp}/documents`, { kind: 'signed_contract', visible_to_employee: true, document: { name: 's.png', data: PNG } });
    assert.equal(signed.status, 201);

    const docs = (await p.get('/api/portal/documents')).body.items;
    assert.equal(docs.length, 1, 'المستندات المخفية لا تظهر');
    assert.equal((await p.get('/api/portal/documents/' + docs[0].id, { raw: true })).status, 200);
    const prof = (await p.get('/api/portal/profile')).body;
    assert.ok(!('notes' in prof.profile));

    const n = (await p.get('/api/portal/notifications')).body.items;
    assert.ok(n.some((x) => x.kind === 'contract' && !x.link), 'إشعار العقد بلا رابط للعرض');
    assert.equal((await p.post('/api/portal/notifications/read', { ids: [n[0].id] })).status, 200);
    assert.equal((await p.post('/api/portal/notifications/read', { ids: [n[0].id] }, { headers: { 'x-csrf-token': 'bad' } })).status, 403);

    // إعلان لكل الموظفين
    const sent = await manager.post('/api/admin/hr/notifications', { to: 'all', title: 'اجتماع عام', body: 'الأحد الساعة 9' });
    assert.equal(sent.status, 201, sent.text);
    assert.ok(sent.body.count >= 3);
    assert.ok((await p.get('/api/portal/notifications')).body.items.some((x) => x.title === 'اجتماع عام'));
    const hist = (await hr.get('/api/admin/hr/notifications')).body.items;
    assert.equal(hist[0].title, 'اجتماع عام');

    // اشتراك الجوال
    assert.match((await p.get('/api/portal/push/key')).body.key, /^[A-Za-z0-9_-]{80,}$/);
    assert.equal((await p.post('/api/portal/push/subscribe', { subscription: { endpoint: 'http://x' } })).status, 400);
    assert.equal((await p.post('/api/portal/push/subscribe', { subscription: { endpoint: 'https://push.example.invalid/abc', keys: { p256dh: 'k', auth: 'a' } } })).status, 200);

    // إيقاف الحساب ينهي الجلسة فوراً
    assert.equal((await hr.post(`/api/admin/hr/employees/${emp}/portal`, { action: 'disable' })).status, 200);
    assert.equal((await p.get('/api/portal/me')).status, 401);
    assert.equal((await portalLogin(srv.base, number, 'MyNewPass2026')).login.status, 401);
    assert.equal((await srv.db.prepare('SELECT COUNT(*) c FROM push_subscriptions WHERE employee_id = ?').get(emp)).c, 0);
  });

  await t.test('طلبات الموظف: إجازة، شكوى سرية، ردود، قرار، إلغاء', async () => {
    const p = await portalLogin(srv.base, 'EMP1001', PASSWORD);
    const meta = (await p.get('/api/portal/requests/meta')).body;
    assert.ok(meta.types.some((x) => x.key === 'leave') && meta.types.some((x) => x.key === 'grievance'));
    assert.equal(meta.leave_balance.used, 5, 'إجازة سنوية معتمدة في البيانات التجريبية');
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    // تحقق المدخلات
    assert.equal((await p.post('/api/portal/requests', { type: 'leave', data: { leave_type: 'annual', start_date: day(30), end_date: day(28) } })).status, 400);
    assert.equal((await p.post('/api/portal/requests', { type: 'nope', data: {} })).status, 400);
    assert.equal((await p.post('/api/portal/requests', { type: 'complaint', data: { category: 'colleague' } })).status, 400, 'التفاصيل مطلوبة');
    assert.equal((await p.post('/api/portal/requests', { type: 'leave', data: { leave_type: 'annual', start_date: day(15), end_date: day(16) } })).status, 400, 'تتداخل مع طلب قائم');
    const lv = await p.post('/api/portal/requests', { type: 'leave', data: { leave_type: 'sick', start_date: day(40), end_date: day(42) }, details: 'عملية', attachment: { name: 'r.png', data: PNG } });
    assert.equal(lv.status, 201, lv.text);
    assert.match(lv.body.reference, /^RQ-\d{4}-\d{4}$/);
    const cp = await p.post('/api/portal/requests', { type: 'complaint', data: { category: 'colleague' }, details: 'تفاصيل الشكوى للاختبار' });
    assert.equal(cp.status, 201);
    const mine = (await p.get('/api/portal/requests')).body.items;
    assert.equal(mine[0].id, cp.body.id);
    assert.match(mine.find((x) => x.id === lv.body.id).summary, /3 أيام/);
    // لا يرى طلبات غيره
    const others = (await srv.db.prepare("SELECT r.id FROM hr_requests r JOIN employees e ON e.id = r.employee_id WHERE e.employee_number != 'EMP1001' LIMIT 1").get()).id;
    assert.equal((await p.get('/api/portal/requests/' + others)).status, 404);

    // الإدارة: الشكوى سرية عن المحلل ومن يملك العرض فقط
    const anal2 = (await analyst.get('/api/admin/hr/requests?status=all'));
    assert.equal(anal2.status, 403, 'المحلل بلا نطاق موارد بشرية');
    const viewer = (await owner.post('/api/admin/admins', { username: 'hrview', full_name: 'عرض فقط', role: 'analyst', scopes: ['hr'], password: PASSWORD }));
    assert.equal(viewer.status, 201, viewer.text);
    const hv = await adminLogin(srv.base, 'hrview');
    const vlist = (await hv.get('/api/admin/hr/requests?status=all')).body.items;
    assert.ok(vlist.length && vlist.every((x) => x.type !== 'complaint'), 'الشكاوى مخفية عن صلاحية العرض');
    assert.equal((await hv.get('/api/admin/hr/requests/' + cp.body.id)).status, 403);
    assert.equal((await hv.post(`/api/admin/hr/requests/${lv.body.id}/status`, { status: 'approved' })).status, 403);
    const list = (await hr.get('/api/admin/hr/requests')).body;
    assert.ok(list.items.some((x) => x.id === cp.body.id) && list.counts.pending >= 2);
    assert.ok((await hr.get('/api/admin/hr/overview')).body.requests.pending >= 2);

    const det = (await hr.get('/api/admin/hr/requests/' + lv.body.id)).body;
    assert.equal(det.request.employee_number, 'EMP1001');
    assert.ok(det.leave_balance && det.request.attachment);
    assert.equal((await hr.get(`/api/admin/hr/requests/${lv.body.id}/attachment`, { raw: true })).headers.get('content-type'), 'image/png');
    // رد داخلي لا يراه الموظف، ورد عادي يصله بإشعار
    assert.equal((await hr.post(`/api/admin/hr/requests/${lv.body.id}/comments`, { body: 'ملاحظة داخلية', internal: true })).status, 201);
    assert.equal((await hr.post(`/api/admin/hr/requests/${lv.body.id}/comments`, { body: 'يرجى إرسال التقرير الأصلي' })).status, 201);
    assert.equal((await hr.post(`/api/admin/hr/requests/${lv.body.id}/status`, { status: 'rejected' })).status, 400, 'الرفض يتطلب سبباً');
    assert.equal((await hr.post(`/api/admin/hr/requests/${lv.body.id}/status`, { status: 'completed' })).status, 400, 'الإجازة تُقبل أو تُرفض');
    assert.equal((await hr.post(`/api/admin/hr/requests/${lv.body.id}/status`, { status: 'in_review' })).status, 200);
    assert.equal((await p.post(`/api/portal/requests/${lv.body.id}/cancel`)).status, 400, 'لا إلغاء بعد بدء المراجعة');
    assert.equal((await p.post(`/api/portal/requests/${lv.body.id}/comments`, { body: 'أرسلته اليوم' })).status, 201);
    const ap = await hr.post(`/api/admin/hr/requests/${lv.body.id}/status`, { status: 'approved', days: 2, note: 'اعتُمدت يومان' });
    assert.equal(ap.status, 200, ap.text);
    const view = (await p.get('/api/portal/requests/' + lv.body.id)).body;
    assert.equal(view.request.status, 'approved');
    assert.equal(view.request.data.days, 2);
    assert.ok(!view.events.some((e) => e.internal || e.body === 'ملاحظة داخلية'), 'الملاحظة الداخلية مخفية');
    assert.ok(view.events.some((e) => e.author === 'admin' && e.author_name === 'الموارد البشرية'));
    assert.equal((await p.post(`/api/portal/requests/${lv.body.id}/comments`, { body: 'شكراً' })).status, 400, 'الطلب مغلق');
    assert.equal((await hr.post(`/api/admin/hr/requests/${lv.body.id}/status`, { status: 'rejected', note: 'x' })).status, 400, 'لا تغيير بعد الإغلاق');
    const notes = (await p.get('/api/portal/notifications')).body.items;
    assert.ok(notes.some((x) => x.kind === 'request' && x.link === '#/requests/' + lv.body.id));
    // الإلغاء من الموظف
    assert.equal((await p.post(`/api/portal/requests/${cp.body.id}/cancel`)).status, 200);
    assert.equal((await p.get('/api/portal/requests/' + cp.body.id)).body.request.status, 'cancelled');
  });

  await t.test('بيانات الدخول التجريبية للبوابة وقفل الحساب بعد محاولات فاشلة', async () => {
    const ok = await portalLogin(srv.base, 'EMP1001', PASSWORD);
    assert.equal(ok.login.status, 200);
    assert.equal(ok.login.body.must_change, false);
    const home = (await ok.get('/api/portal/home')).body;
    assert.ok(home.requests.length >= 1 && home.open_requests >= 1);
    for (let i = 0; i < 5; i++) await portalLogin(srv.base, 'EMP1002', 'nope-nope1');
    assert.equal((await portalLogin(srv.base, 'EMP1002', 'TEMP2026')).login.status, 423);
  });

  await t.test('المالك ينشئ مستخدماً للموارد البشرية مع/دون الرواتب', async () => {
    assert.equal((await owner.post('/api/admin/admins', { username: 'hr2', full_name: 'شؤون موظفين', role: 'manager', scopes: ['hr', 'payroll'], password: PASSWORD })).status, 201);
    const h2 = await adminLogin(srv.base, 'hr2');
    assert.ok(h2.user.permissions.includes('view_salaries'));
    assert.equal((await h2.get('/api/admin/hr/contracts')).body.salary_hidden, false);
  });

  await t.test('إنشاء مستخدم موظف: حساب البوابة عند الإضافة، ودفعة لمن ليس لديهم حساب', async () => {
    // من ملفات الموظفين مع حساب البوابة مباشرة
    const r = await hr.post('/api/admin/hr/employees', { employee_number: 'NEW-501', full_name: 'موظف جديد للبوابة', create_portal: true, profile: { phone: '+967 777000111' } });
    assert.equal(r.status, 201, r.text);
    assert.match(r.body.portal.temp_password, /^[A-Z]{4}\d{4}$/);
    const p1 = await portalLogin(srv.base, 'NEW-501', r.body.portal.temp_password);
    assert.equal(p1.login.status, 200, p1.login.text);
    assert.equal(p1.login.body.must_change, true);
    // دون صلاحية البوابة لا يُنشأ حساب (المحلل لا يملك إنشاء الموظف أصلاً)
    assert.equal((await analyst.post('/api/admin/hr/employees', { employee_number: 'NEW-502', full_name: 'x', create_portal: true })).status, 403);
    // من صفحة الأقسام ورموز الاستبيان: رمز استبيان + حساب بوابة
    const s2 = await hr.post('/api/admin/employees', { employee_number: 'NEW-503', full_name: 'موظف من صفحة الأقسام', create_portal: true });
    assert.equal(s2.status, 201, s2.text);
    assert.ok(s2.body.access_code && s2.body.portal.temp_password);
    assert.equal((await portalLogin(srv.base, 'NEW-503', s2.body.access_code)).login.status, 401, 'رمز الاستبيان ليس كلمة مرور البوابة');
    assert.equal((await portalLogin(srv.base, 'NEW-503', s2.body.portal.temp_password)).login.status, 200);
    // موظف بلا حساب (مثل الموظفين المضافين سابقاً من صفحة الاستبيان) ← دفعة
    const s3 = await hr.post('/api/admin/employees', { employee_number: 'NEW-504', full_name: 'موظف بلا حساب' });
    assert.equal(s3.body.portal, null);
    const list = (await hr.get('/api/admin/employees')).body.items;
    assert.equal(list.find((e) => e.employee_number === 'NEW-504').has_account, false);
    assert.equal(list.find((e) => e.employee_number === 'NEW-503').has_account, true);
    assert.equal((await clerk.post('/api/admin/hr/portal/accounts', {})).status, 403);
    const before = (await srv.db.prepare('SELECT COUNT(*) c FROM employee_accounts').get()).c;
    const bulk = await hr.post('/api/admin/hr/portal/accounts', {});
    assert.equal(bulk.status, 200, bulk.text);
    const mine = bulk.body.items.find((i) => i.employee_number === 'NEW-504');
    assert.ok(mine && !mine.reset);
    assert.ok(!bulk.body.items.some((i) => i.employee_number === 'NEW-503' || i.employee_number === 'EMP1001'), 'لا يعيد تعيين الحسابات الموجودة');
    assert.equal((await srv.db.prepare('SELECT COUNT(*) c FROM employee_accounts').get()).c, before + bulk.body.items.length);
    assert.equal((await portalLogin(srv.base, 'NEW-504', mine.temp_password)).login.status, 200);
    assert.equal((await hr.post('/api/admin/hr/portal/accounts', {})).body.items.length, 0, 'الدفعة الثانية لا تجد أحداً');
    // كلمات المرور لا تُخزَّن نصاً
    const row = await srv.db.prepare('SELECT password_hash FROM employee_accounts a JOIN employees e ON e.id = a.employee_id WHERE e.employee_number = ?').get('NEW-504');
    assert.ok(!row.password_hash.includes(mine.temp_password));
  });
});
