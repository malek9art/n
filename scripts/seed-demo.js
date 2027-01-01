'use strict';
/**
 * بيانات تجريبية في قاعدة بيانات منفصلة تماماً (data/demo.db) — لا تختلط بالنتائج الحقيقية.
 *   npm run seed-demo            → ينشئ/يعيد إنشاء data/demo.db
 *   npm run demo                 → يشغّل الخادم على قاعدة البيانات التجريبية
 * الأسماء وهمية، والإجابات مولّدة عشوائياً لأغراض العرض والاختبار فقط.
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../server/config');
const { openDatabase, createSurveyFromTemplate, loadStructure } = require('../server/db');
const { hashPassword, hashAccessCode } = require('../server/lib/security');
const { saveSubmission } = require('../server/lib/submission');

const args = process.argv.slice(2);
const dbFile = (args.find((a) => a.startsWith('--db=')) || '').slice(5) || path.join(__dirname, '..', 'data', 'demo.db');
const withCustomers = args.includes('--customers');
const responsesTarget = Number((args.find((a) => a.startsWith('--responses=')) || '').slice(12)) || 34;
const resolvedDb = /^postgres(ql)?:\/\//.test(dbFile) ? dbFile : path.resolve(dbFile);
if (/survey\.db$/.test(resolvedDb)) { console.error('رفض: لا تُكتب البيانات التجريبية فوق قاعدة البيانات الحقيقية.'); process.exit(1); }
const isPg = /^postgres(ql)?:\/\//.test(dbFile);
if (!isPg) for (const f of [resolvedDb, `${resolvedDb}-wal`, `${resolvedDb}-shm`]) if (fs.existsSync(f)) fs.unlinkSync(f);

const config = loadConfig({ demo: true, dbFile: resolvedDb });
(async () => {
const db = (await openDatabase(resolvedDb));

// بذرة ثابتة لنتائج قابلة للتكرار
let seed = 20261208;
const rand = () => { // mulberry32
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const weighted = (pairs) => { const t = pairs.reduce((a, [, w]) => a + w, 0); let r = rand() * t; for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; } return pairs[pairs.length - 1][0]; };
const clamp = (x) => Math.max(1, Math.min(5, Math.round(x)));

const DEPARTMENTS = [
  ['الفرع الرئيسي', 'branch'], ['فرع السوق المركزي', 'branch'], ['فرع الشارع التجاري', 'branch'],
  ['قسم التحويلات', 'department'], ['قسم المحاسبة', 'department'], ['خدمة العملاء', 'department'], ['تقنية المعلومات', 'department'],
];
const FIRST = ['أحمد', 'محمد', 'خالد', 'عبدالله', 'يوسف', 'سالم', 'عمر', 'فهد', 'ناصر', 'إبراهيم', 'سارة', 'مريم', 'هدى', 'نور', 'ريم', 'أسماء', 'حسن', 'علي', 'طارق', 'ماجد', 'هاني', 'وليد', 'منى', 'ليلى'];
const LAST = ['العمري', 'الحسني', 'السالمي', 'الكثيري', 'البكري', 'الزبيدي', 'المهدي', 'الشامي', 'العطاس', 'باوزير', 'الجابري', 'القحطاني', 'النهدي', 'الهاشمي'];
const TITLES = { branch: ['صرّاف', 'صرّاف أول', 'مدير فرع', 'موظف خدمة عملاء'], department: ['محاسب', 'موظف تحويلات', 'مسؤول خدمة عملاء', 'فني دعم تقني', 'رئيس قسم'] };

const deptIds = [];
for (const [name, kind] of DEPARTMENTS) deptIds.push({ id: Number((await db.prepare('INSERT INTO departments (name, kind) VALUES (?, ?)').run(name, kind)).lastInsertRowid), name, kind });
const employees = [];
const used = new Set();
for (let i = 0; i < 46; i++) {
  let name;
  do { name = `${pick(FIRST)} ${pick(LAST)}`; } while (used.has(name));
  used.add(name);
  const d = deptIds[i % deptIds.length];
  const number = `EMP${String(1001 + i)}`;
  const code = `DEMO${String(1001 + i)}`;
  const r = (await db.prepare('INSERT INTO employees (employee_number, full_name, job_title, department_id, access_code_hash, access_code_set_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(number, name, pick(TITLES[d.kind]), d.id, hashAccessCode(code, config.secret), new Date().toISOString()));
  employees.push({ id: Number(r.lastInsertRowid), number, code, name, department_id: d.id, job_title: null });
}

const DEMO_PASSWORD = 'Demo-Pass-2026';
for (const [u, n, role, scopes] of [['owner', 'مالك النظام (تجريبي)', 'owner', 'surveys,customers'], ['manager', 'مدير الموارد البشرية (تجريبي)', 'manager', 'surveys,customers,hr,payroll'],
  ['analyst', 'محلل البيانات (تجريبي)', 'analyst', 'surveys'], ['clerk', 'موظف خدمة العملاء (تجريبي)', 'manager', 'customers'],
  ['hrofficer', 'موظف شؤون الموظفين (تجريبي)', 'manager', 'hr'], ['custodian', 'أمين العهد (تجريبي)', 'manager', 'assets'],
  ['dispatcher', 'مشرف المناديب (تجريبي)', 'manager', 'agents']]) {
  (await db.prepare('INSERT INTO admin_users (username, full_name, password_hash, role, scopes) VALUES (?, ?, ?, ?, ?)').run(u, n, hashPassword(DEMO_PASSWORD), role, scopes));
}

// ───── بيانات تجريبية للموارد البشرية ─────
{
  const { DEFAULT_TEMPLATE } = require('../server/lib/contracts');
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const tpl = JSON.stringify(DEFAULT_TEMPLATE);
  const nat = ['national_id', 'national_id', 'passport', 'national_id', 'residence', 'national_id'];
  for (let i = 0; i < 6; i++) {
    const e = employees[i];
    (await db.prepare(`INSERT INTO hr_profiles (employee_id, national_id, id_type, id_expiry, nationality, gender, phone, whatsapp, address, hire_date, emergency_name, emergency_phone)
                       VALUES (?, ?, ?, ?, 'يمني', ?, ?, ?, 'صنعاء', ?, 'قريب الموظف', '777000111')`)
      .run(e.id, String(10000000 + i * 1111), nat[i], i === 4 ? day(12) : day(800), i % 2 ? 'female' : 'male', `77${String(1234560 + i)}`, `77${String(1234560 + i)}`, day(-400 + i * 30)));
  }
  const contract = async (e, kind, status, start, end, probation, salary, ref) => (await db.prepare(`INSERT INTO hr_contracts (reference, employee_id, kind, status, job_title, department_id,
      work_location, start_date, end_date, probation_months, basic_salary, allowances, currency, weekly_hours, annual_leave_days, notice_days, clauses, activated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'الفرع الرئيسي', ?, ?, ?, ?, ?, 'YER', 48, 30, 30, ?, ?)`)
    .run(ref, e.id, kind, status, 'صرّاف', e.department_id, start, end, probation, salary,
      salary ? JSON.stringify([{ name: 'بدل مواصلات', amount: 20000 }]) : '[]', tpl, status === 'active' ? new Date().toISOString() : null));
  const y = new Date().getFullYear();
  await contract(employees[0], 'full_time', 'active', day(-400), null, 3, 180000, `CT-${y}-0001`);
  await contract(employees[1], 'temporary', 'active', day(-345), day(20), 0, 150000, `CT-${y}-0002`);
  await contract(employees[2], 'full_time', 'active', day(-70), null, 3, 140000, `CT-${y}-0003`);
  await contract(employees[3], 'full_time', 'draft', day(5), null, 3, null, `CT-${y}-0004`);
  // حساب بوابة جاهز لـ EMP1001 (كلمة المرور التجريبية نفسها)، وحساب بكلمة مرور مؤقتة لـ EMP1002
  (await db.prepare('INSERT INTO employee_accounts (employee_id, password_hash, must_change) VALUES (?, ?, 0)').run(employees[0].id, hashPassword(DEMO_PASSWORD)));
  (await db.prepare('INSERT INTO employee_accounts (employee_id, password_hash, must_change) VALUES (?, ?, 1)').run(employees[1].id, hashPassword('TEMP2026')));
  for (const [t, b] of [['مرحباً بك في بوابة الموظف', 'من هنا تقدّم طلباتك وتتابع مستنداتك وإشعارات الموارد البشرية.'], ['تعميم: تحديث جدول الدوام', 'يبدأ العمل بجدول الورديات الجديد من الأسبوع القادم.']]) {
    (await db.prepare("INSERT INTO employee_notifications (employee_id, batch_id, kind, title, body) VALUES (?, ?, 'announcement', ?, ?)").run(employees[0].id, 'demo-' + t.length, t, b));
  }
  // طلبات تجريبية
  const dd = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const yr = new Date().getFullYear();
  const reqs = [
    [0, 'leave', 'approved', { leave_type: 'annual', start_date: dd(-40), end_date: dd(-36), days: 5 }, 'إجازة عائلية', 'تمت الموافقة، نتمنى لك إجازة سعيدة.'],
    [0, 'leave', 'pending', { leave_type: 'annual', start_date: dd(14), end_date: dd(17), days: 4, substitute: 'سالم' }, 'سفر', null],
    [0, 'letter', 'in_review', { letter_type: 'salary', addressed_to: 'بنك التضامن' }, 'لفتح حساب بنكي', null],
    [2, 'advance', 'pending', { amount: 50000, installments: 5 }, 'ظرف عائلي طارئ', null],
    [3, 'permission', 'pending', { date: dd(1), from_time: '10:00', to_time: '12:00' }, 'مراجعة طبية', null],
    [4, 'complaint', 'pending', { category: 'environment', incident_date: dd(-3) }, 'التكييف في صالة العملاء معطل منذ أسبوع ويؤثر على العمل.', null],
    [5, 'suggestion', 'completed', {}, 'إضافة شاشة لعرض أسعار الصرف للعملاء في الصالة.', 'شكراً لاقتراحك، تمت إحالته للإدارة.'],
  ];
  let rn = 0;
  for (const [ei, type, status, data, details, note] of reqs) {
    rn += 1;
    const r = await db.prepare('INSERT INTO hr_requests (reference, employee_id, type, status, data, details, decision_note, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`RQ-${yr}-${String(rn).padStart(4, '0')}`, employees[ei].id, type, status, JSON.stringify(data), details, note, note ? new Date().toISOString() : null);
    if (status !== 'pending') {
      (await db.prepare("INSERT INTO hr_request_events (request_id, author_type, kind, to_status, body) VALUES (?, 'admin', 'status', ?, ?)").run(Number(r.lastInsertRowid), status, note));
    }
  }
}

// ───── الدوام والحضور: ورديات، جدول الأسبوع السابق والحالي (منشوران) والقادم (غير منشور)، وحضور الأيام الماضية ─────
const DEMO_KIOSK_KEY = 'demo-kiosk-screen-key-2026';
{
  const A = require('../server/lib/attendance');
  let aseed = 7341; // مولّد مستقل كي لا يتغير تسلسل بيانات الاستبيان
  const arand = () => { aseed = (aseed * 16807) % 2147483647; return (aseed - 1) / 2147483646; };
  const { getSettings, setSetting } = require('../server/db');
  await A.ensureDefaultShifts(db, setSetting);
  await setSetting(db, 0, 'hr_kiosk_key_hash', A.hashKey(DEMO_KIOSK_KEY));
  const st = A.settingsOf(await getSettings(db, 0));
  const shifts = await db.prepare('SELECT * FROM hr_shifts ORDER BY sort_order').all();
  const [morning, evening, friday] = shifts;
  const nowD = new Date();
  const today = A.local(nowD, st.tz).date;
  const ws = A.weekStart(today, st.weekStartDow);
  const staff = employees.slice(0, 10);
  const owner = (await db.prepare("SELECT id FROM admin_users WHERE username = 'manager'").get()).id;
  for (const [w, publish] of [[A.addDays(ws, -7), true], [ws, true], [A.addDays(ws, 7), false]]) {
    for (let i = 0; i < staff.length; i++) {
      for (let k = 0; k < 7; k++) {
        const d = A.addDays(w, k);
        let sh = i % 3 === 2 ? evening : morning;
        if (A.dow(d) === 5) sh = i % 2 ? null : friday; // الجمعة: نصف دوام بالتناوب
        await db.prepare('INSERT INTO hr_schedule (employee_id, work_date, kind, shift_id, start_time, end_time, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(staff[i].id, d, sh ? 'shift' : 'off', sh ? sh.id : null, sh ? sh.start_time : null, sh ? sh.end_time : null, owner);
        if (!sh || !publish) continue;
        // الحضور: الأيام الماضية كاملة، واليوم حتى الآن فقط
        const start = A.zoned(d, sh.start_time, st.tz);
        const end = new Date(start.getTime() + A.shiftMinutes(sh.start_time, sh.end_time) * 60000);
        if (start > nowD) continue;
        const r = arand();
        if (r < 0.06 && d < today) continue; // غياب
        const late = r < 0.25 ? Math.round(11 + arand() * 30) : Math.round(-12 + arand() * 18);
        const inAt = new Date(start.getTime() + late * 60000);
        if (inAt > nowD) continue;
        const outAt = new Date(end.getTime() + Math.round(arand() * 20 - (r > 0.94 ? 40 : 0)) * 60000);
        await db.prepare("INSERT INTO hr_attendance (employee_id, work_date, check_in, check_out, in_method, out_method) VALUES (?, ?, ?, ?, 'qr', ?)")
          .run(staff[i].id, d, inAt.toISOString(), outAt <= nowD ? outAt.toISOString() : null, outAt <= nowD ? 'qr' : null);
      }
    }
    if (publish) await db.prepare('INSERT INTO hr_schedule_weeks (week_start, published_at, published_by) VALUES (?, ?, ?)').run(w, new Date().toISOString(), owner);
  }
}


// ───── العهد والأصول الثابتة: أصول متنوعة، عهد لدى موظفين (إحداها مُقرّ بها)، عهدة نقدية، وأصل في الصيانة ─────
{
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const owner = (await db.prepare("SELECT id FROM admin_users WHERE username = 'owner'").get()).id;
  const branch = deptIds[0].id;
  const list = [
    ['AS-0001', 'حاسوب مكتبي — شباك الصرافة 1', 'computer', 'Dell', 'OptiPlex 7010', 'DL7010-55821', -500, 420000, 36, 'assigned'],
    ['AS-0002', 'جهاز عدّ نقود وكشف تزوير', 'cash_equipment', 'Glory', 'GFS-220', 'GL220-9931', -300, 650000, 60, 'assigned'],
    ['AS-0003', 'خزينة حديدية مقاومة للحريق', 'safe', 'Chubb', 'Ultra 6', 'CB-U6-118', -900, 1200000, 120, 'available'],
    ['AS-0004', 'طابعة إيصالات حرارية', 'printer', 'Epson', 'TM-T20III', 'EPT20-7712', -200, 95000, 36, 'maintenance'],
    ['AS-0005', 'جوال الفرع لخدمة العملاء', 'phone', 'Samsung', 'Galaxy A35', 'SMA35-3301', -60, 140000, 24, 'assigned'],
    ['AS-0006', 'كاميرا مراقبة — صالة العملاء', 'cctv', 'Hikvision', 'DS-2CD1043', 'HK1043-0042', -700, 60000, 48, 'available'],
    ['AS-0007', 'حاسوب محمول — المحاسبة', 'computer', 'Lenovo', 'ThinkPad E14', 'LNE14-2218', -1200, 380000, 36, 'available'],
  ];
  const ids = {};
  for (const [code, name, cat, brand, model, serial, ago, cost, life, status] of list) {
    const r = await db.prepare(`INSERT INTO assets (code, name, category, brand, model, serial_number, department_id, purchase_date, purchase_cost, currency, useful_life_months,
      warranty_until, supplier, status, condition, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'YER', ?, ?, 'مؤسسة التقنية الحديثة', ?, 'good', ?)`)
      .run(code, name, cat, brand, model, serial, branch, day(ago), cost, life, code === 'AS-0002' ? day(20) : day(ago + 365), status === 'assigned' ? 'available' : status, owner);
    ids[code] = Number(r.lastInsertRowid);
    await db.prepare("INSERT INTO asset_events (asset_id, kind, admin_id) VALUES (?, 'created', ?)").run(ids[code], owner);
  }
  await db.prepare("INSERT INTO asset_events (asset_id, kind, note, admin_id) VALUES (?, 'maintenance', 'رأس الطباعة لا يعمل', ?)").run(ids['AS-0004'], owner);
  const y = new Date().getUTCFullYear();
  let n = 0;
  const custody = async (emp, kind, assetCode, desc, amount, issuedAgo, ack) => {
    n += 1;
    const aid = assetCode ? ids[assetCode] : null;
    const r = await db.prepare(`INSERT INTO asset_custody (reference, employee_id, kind, asset_id, description, amount, currency, issued_date, condition_out, issued_by, acknowledged_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'good', ?, ?)`).run(`CU-${y}-${String(n).padStart(4, '0')}`, emp.id, kind, aid, desc, amount, amount ? 'YER' : null, day(issuedAgo), owner, ack ? new Date().toISOString() : null);
    if (aid) {
      await db.prepare("UPDATE assets SET status = 'assigned' WHERE id = ?").run(aid);
      await db.prepare("INSERT INTO asset_events (asset_id, kind, employee_id, custody_id, admin_id) VALUES (?, 'assigned', ?, ?, ?)").run(aid, emp.id, Number(r.lastInsertRowid), owner);
    }
  };
  await custody(employees[0], 'asset', 'AS-0001', 'حاسوب مكتبي — شباك الصرافة 1 (AS-0001)', null, -120, true);
  await custody(employees[0], 'cash', null, 'عهدة نقدية لمصروفات الفرع النثرية', 50000, -10, false);
  await custody(employees[1], 'asset', 'AS-0002', 'جهاز عدّ نقود وكشف تزوير (AS-0002)', null, -90, true);
  await custody(employees[2], 'asset', 'AS-0005', 'جوال الفرع لخدمة العملاء (AS-0005)', null, -30, false);
  await custody(employees[2], 'item', null, 'مفتاح الخزينة الاحتياطي', null, -30, true);
}

const surveyId = (await createSurveyFromTemplate(db, { status: 'open', title: 'استبيان رضا الموظفين وتطوير بيئة العمل — 2026' }));
const survey = (await db.prepare('SELECT * FROM surveys WHERE id = ?').get(surveyId));
const sections = (await loadStructure(db, surveyId));

const TEXT = {
  js_change: ['زيادة الرواتب بما يتناسب مع غلاء المعيشة', 'وضوح نظام الحوافز والمكافآت', 'تحسين جدول الدوام في أيام الذروة', 'تقدير جهود الموظفين بشكل معلن', 'إتاحة فرص ترقية واضحة', 'تقليل ضغط العمل في نهاية الشهر'],
  env_productivity: ['بطء النظام وتعطل الشبكة أحياناً', 'كثرة المعاملات في أوقات الذروة مع نقص الموظفين', 'الازعاج داخل الصالة وازدحام العملاء', 'انقطاع الانترنت يؤخر التحويلات', 'عدم وضوح بعض التعليمات الجديدة'],
  env_procedures_improve: ['إجراءات الموافقة على التحويلات الكبيرة تحتاج تبسيط', 'توثيق إجراءات فتح الحساب في دليل واحد', 'تقليل الأوراق والتواقيع المطلوبة', 'لا يوجد'],
  env_admin_action: ['توفير موظف إضافي في الفرع وقت الذروة', 'تحسين التكييف والإضاءة في الفرع', 'اجتماع شهري للاستماع للموظفين', 'تحديث أجهزة الكمبيوتر والطابعات', 'توضيح نظام الحوافز'],
  ch_main: ['ضغط العمل الكبير في نهاية الشهر', 'بطء النظام عند ارسال الحوالات', 'التعامل مع العملاء الغاضبين في أوقات الازدحام', 'تأخر الرد من قسم المحاسبة على الاستفسارات', 'نقص الموظفين في الفرع'],
  ch_recurring: ['تعطل النظام وانقطاع الشبكة', 'تأخر الموافقات على المعاملات', 'ازدحام العملاء وطول الطوابير', 'عدم وضوح التعليمات عند تغيير الإجراءات', 'لا شيء'],
  ch_support_needed: ['دورات في استخدام النظام الجديد', 'دعم تقني أسرع عند الأعطال', 'زيادة عدد الموظفين في الفروع', 'تواصل أوضح من الإدارة عند التغييرات'],
  problem_categories_other: ['مشكلة في المواصلات إلى الفرع', 'نقص في قطع النقد الصغيرة'],
  food_choice_reason: ['الوجبات الحالية متكررة وغير متنوعة', 'البدل يعطيني حرية اختيار ما يناسبني', 'المطعم الخارجي يوفر جودة أفضل', 'النظام الحالي مناسب ولا يحتاج تغيير', 'أفضل وجبة صحية تعد خصيصاً للموظفين', 'التوقيت الحالي يتأخر كثيراً'],
  food_choice_other: ['وجبة خفيفة صباحية مع بدل نقدي للغداء', 'التناوب بين مطعمين أسبوعياً'],
  food_suggestions: ['تنويع الوجبات خلال الأسبوع', 'تقديم الغداء في وقت أبكر', 'إضافة خيارات صحية', 'زيادة كمية الطعام', 'لا يوجد'],
  dev_skill: ['استخدام برنامج التحويلات بشكل متقدم', 'مهارات التواصل مع العملاء', 'اللغة الإنجليزية', 'كشف العملات المزورة', 'إدارة الوقت'],
  gen_like: ['روح الفريق والتعاون بين الزملاء', 'سمعة الشركة الطيبة', 'الاستقرار الوظيفي', 'تعامل الإدارة باحترام', 'الخبرة التي أكتسبها في مجال الصرافة'],
  gen_improve: ['الرواتب والحوافز', 'سرعة الأنظمة التقنية', 'التواصل بين الأقسام', 'نظام التغذية', 'وضوح مسار الترقي'],
  gen_change_one: ['تبسيط إجراءات الموافقة', 'توزيع المناوبات بعدالة', 'إضافة بدل تغذية', 'تحديث النظام التقني'],
  gen_suggestion: ['برنامج تقدير شهري للموظف المتميز', 'مكافأة سنوية مرتبطة بالأداء', 'دورات تدريبية منتظمة', 'اجتماع دوري مفتوح مع الإدارة', 'زيادة الرواتب'],
  gen_message: ['شكراً على هذا الاستبيان ونتمنى أن نرى نتائجه', 'نرجو الاهتمام بالفروع المزدحمة', 'نحتاج تواصلاً أكثر من الإدارة', 'نقدر جهودكم'],
  gen_notes: ['أتمنى أن يتكرر الاستبيان كل ستة أشهر', 'التكييف في الفرع يحتاج صيانة', ''],
  nominee_cooperative_reason: ['دائماً يساعد الجميع دون تردد', 'متفهم ويحل المشكلات بهدوء', 'يشرح للموظفين الجدد بصبر', 'يتعاون مع كل الأقسام'],
  nominee_leader_reason: ['ينظم العمل وقت الضغط بشكل ممتاز', 'يحفز الفريق ويرفع المعنويات', 'قدوة في الالتزام والانضباط'],
  training_areas_other: ['اللغة الإنجليزية'],
};

// "مرشحون" محتملون يتكرر اختيارهم بشكل واقعي
const popularCoop = [employees[3], employees[10], employees[17]];
const popularLeader = [employees[5], employees[10], employees[22]];
const respondents = [...employees].sort(() => rand() - 0.5).slice(0, responsesTarget);
const start = Date.now() - 9 * 24 * 3600_000;

for (const [idx, emp] of respondents.entries()) {
  const mood = rand() * 1.6 - 0.6; // ميل عام لكل موظف
  const answers = {};
  for (const s of sections) {
    for (const q of s.questions) {
      const bias = { js_salary: -1.1, js_growth: -0.6, env_workload: -0.7, env_stress: 0.8, ch_systems: 0.4, food_quality: -0.7, food_variety: -0.9, food_timing: -0.3, rel_respect: 0.5, rel_help: 0.4, gen_like: 0, mg_listening: -0.3, mg_informed: -0.4, env_tools: -0.2, js_stability: 0.4 }[q.key] || 0;
      switch (q.type) {
        case 'profile':
          if (q.settings.field === 'department') answers[q.key] = emp.department_id;
          if (q.settings.field === 'job_title') answers[q.key] = (await db.prepare('SELECT job_title FROM employees WHERE id = ?').get(emp.id)).job_title;
          break;
        case 'rating': answers[q.key] = clamp(3.4 + mood + bias + (rand() - 0.5) * 1.8); break;
        case 'single':
          if (q.key === 'food_choice') answers[q.key] = weighted([['current', 5], ['restaurant', 7], ['kitchen', 4], ['allowance', 11], ['menu', 5], ['other', 1]]);
          else if (q.key === 'profile_tenure') answers[q.key] = weighted([['lt1', 4], ['1to3', 9], ['3to5', 8], ['5to10', 6], ['gt10', 3]]);
          else if (q.key === 'dev_training_wish') answers[q.key] = weighted([['yes', 7], ['maybe', 3], ['no', 1]]);
          else answers[q.key] = pick(q.options).value;
          break;
        case 'multi':
          if (q.key === 'problem_categories') {
            if (rand() < 0.12) answers[q.key] = ['none'];
            else answers[q.key] = [...new Set([weighted([['workload', 6], ['tech', 5], ['admin', 3], ['communication', 3], ['resources', 2], ['tasks', 2], ['other', 0.5]]), weighted([['workload', 3], ['tech', 3], ['resources', 3], ['communication', 2], ['admin', 2]])])];
          } else if (q.key === 'training_areas') {
            answers[q.key] = [...new Set([weighted([['systems', 5], ['customer_service', 4], ['exchange', 4], ['communication', 2], ['leadership', 2], ['security', 2], ['accounting', 2], ['other', 0.4]]), weighted([['exchange', 3], ['systems', 3], ['security', 2], ['leadership', 2]])])];
          }
          break;
        case 'employee': {
          const pool = (q.key === 'nominee_cooperative' ? popularCoop : popularLeader).filter((e) => e.id !== emp.id);
          const r = rand();
          answers[q.key] = r < 0.15 ? 'none' : r < 0.75 ? pick(pool).id : pick(employees.filter((e) => e.id !== emp.id)).id;
          break;
        }
        default:
          if (TEXT[q.key] && (q.is_required || rand() < (q.key.endsWith('_reason') ? 0.7 : 0.75))) answers[q.key] = pick(TEXT[q.key]);
      }
    }
  }
  const when = new Date(start + idx * (8.5 * 24 * 3600_000 / respondents.length) + rand() * 3600_000 * 5);
  try { (await saveSubmission(db, survey, emp, answers, { submittedAt: when })); } catch (e) {
    console.error(`تعذر حفظ إجابة ${emp.number}:`, e.message, e.fields || '');
  }
}

// سجلات عملاء تجريبية (اختيارية: --customers) — تمر عبر نفس التحقق الذي يمر به النموذج الحقيقي
if (withCustomers) {
  const zlib = require('node:zlib');
  const { createApplication, updateStatus } = require('../server/lib/customers');
  const crc32 = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  // صورة PNG بسيطة (بطاقة ملونة) تمثل صورة الوثيقة — ليست وثيقة حقيقية
  const png = (w, h, [r, g, b]) => {
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3, band = (y > h * 0.2 && y < h * 0.3) || (x > w * 0.65 && x < w * 0.9 && y > h * 0.4 && y < h * 0.85);
      raw[o] = band ? 255 - r : r; raw[o + 1] = band ? 255 - g : g; raw[o + 2] = band ? 255 - b : b;
    }
    return 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  };
  const branches = deptIds.filter((d) => d.kind === 'branch');
  const clerkId = (await db.prepare("SELECT id FROM admin_users WHERE username = 'clerk'").get()).id;
  const CITIES = ['صنعاء', 'عدن', 'تعز', 'المكلا', 'إب', 'الحديدة', 'سيئون'];
  const JOBS = ['تاجر', 'موظف حكومي', 'مهندس', 'معلم', 'سائق', 'طبيب', 'محاسب', 'صاحب محل'];
  const BIZ = ['مؤسسة النور للتجارة', 'محلات الأمانة للمواد الغذائية', 'شركة الريان للمقاولات', 'مكتب الوفاء للسفريات'];
  const pastDay = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const target = 26;
  for (let i = 0; i < target; i++) {
    const female = rand() < 0.3;
    const business = i % 6 === 5;
    const idType = weighted([['national_id', 6], ['passport', 3], ['residence', 1]]);
    const first = female ? pick(['سارة', 'مريم', 'هدى', 'نور', 'ريم', 'أسماء', 'منى']) : pick(['أحمد', 'محمد', 'خالد', 'عبدالله', 'يوسف', 'سالم', 'عمر', 'فهد']);
    const phone = '+9677' + String(10000000 + Math.floor(rand() * 89999999));
    const data = {
      account_type: business ? 'business' : 'individual', branch_id: pick(branches).id,
      currencies: weighted([[['YER'], 3], [['YER', 'SAR'], 4], [['YER', 'USD'], 3], [['YER', 'SAR', 'USD'], 2]]),
      purposes: weighted([[['receive'], 4], [['receive', 'exchange'], 4], [['send_local', 'receive'], 3], [['send_intl', 'exchange'], 2], [['salaries', 'deposit'], 1]]),
      expected_volume: weighted([['lt1k', 5], ['1k_5k', 4], ['5k_20k', 2], ['gt20k', 1]]),
      full_name: `${first} ${pick(FIRST.filter((n) => !['سارة', 'مريم', 'هدى', 'نور', 'ريم', 'أسماء', 'منى', 'ليلى'].includes(n)))} ${pick(LAST)}`,
      gender: female ? 'female' : 'male', birth_date: pastDay(365 * (22 + Math.floor(rand() * 40)) + Math.floor(rand() * 300)),
      nationality: rand() < 0.9 ? 'YE' : 'SA', occupation: business ? 'صاحب منشأة' : pick(JOBS),
      source_of_funds: business ? 'business' : weighted([['salary', 4], ['remittances', 3], ['business', 2], ['investment', 1]]),
      id_type: idType, id_number: (idType === 'passport' ? 'P' : idType === 'residence' ? 'R' : '') + String(10000000 + Math.floor(rand() * 89999999)),
      id_issue_date: pastDay(200 + Math.floor(rand() * 1500)), id_expiry_date: new Date(Date.now() + (200 + Math.floor(rand() * 2000)) * 86400000).toISOString().slice(0, 10),
      phone, whatsapp: rand() < 0.8 ? phone : '+9677' + String(10000000 + Math.floor(rand() * 89999999)), city: pick(CITIES), acts_for_self: 'yes', is_pep: 'no', consent: true,
    };
    if (business) Object.assign(data, { business_name: BIZ[(i / 6 | 0) % BIZ.length], commercial_reg: 'CR-' + (20000 + i), business_activity: 'تجارة عامة' });
    const tint = [40 + Math.floor(rand() * 120), 90 + Math.floor(rand() * 100), 140 + Math.floor(rand() * 100)];
    const documents = { doc_id_front: { name: 'id-front.png', data: png(96, 60, tint) } };
    if (idType === 'national_id') documents.doc_id_back = { name: 'id-back.png', data: png(96, 60, tint.map((c) => 255 - c)) };
    try {
      const { id } = await createApplication(db, { data, documents, source: 'staff', adminId: clerkId });
      const status = weighted([['new', 4], ['under_review', 3], ['approved', 6], ['rejected', 1], ['archived', 1]]);
      if (status !== 'new') await updateStatus(db, id, { status, account_number: status === 'approved' ? String(300100 + id) : undefined, note: status === 'rejected' ? 'الوثيقة منتهية أو غير واضحة' : undefined }, clerkId);
      // توزيع التواريخ على آخر 75 يوماً لإظهار الاتجاهات
      const created = new Date(Date.now() - Math.floor((target - i) * (75 / target) * 86400000) + Math.floor(rand() * 6) * 3600000);
      const reviewed = new Date(Math.min(Date.now(), created.getTime() + (1 + Math.floor(rand() * 3)) * 86400000));
      await db.prepare('UPDATE customer_applications SET created_at = ?, updated_at = ?, reviewed_at = CASE WHEN reviewed_at IS NULL THEN NULL ELSE ? END WHERE id = ?')
        .run(created.toISOString(), reviewed.toISOString(), reviewed.toISOString(), id);
      await db.prepare('UPDATE customer_events SET created_at = ? WHERE application_id = ?').run(created.toISOString(), id);
    } catch (e) { console.error(`تعذر إنشاء عميل تجريبي ${i}:`, e.message, e.fields || ''); }
  }
}

// إدارة المناديب: نسخة تجريبية من بيانات نظام المناديب (الإنتاج يقرأها من النظام الحقيقي)
(await require('../server/lib/agents').seedDemo(db));

// بعض الإجابات تمت مراجعتها
(await db.prepare("UPDATE survey_responses SET review_status = 'reviewed' WHERE id IN (SELECT id FROM survey_responses ORDER BY id LIMIT 6)").run());
(await db.prepare("UPDATE survey_responses SET review_status = 'follow_up', review_note = 'متابعة ملاحظة ضغط العمل مع مدير الفرع' WHERE id IN (SELECT id FROM survey_responses ORDER BY id DESC LIMIT 3)").run());

const count = (await db.prepare('SELECT COUNT(*) c FROM survey_responses').get()).c;
const remaining = [];
for (const e of employees) if (remaining.length < 3 && !(await db.prepare('SELECT 1 FROM survey_participations WHERE employee_id = ?').get(e.id))) remaining.push(e);
console.log(`✓ قاعدة البيانات التجريبية: ${resolvedDb}`);
console.log(`  ${employees.length} موظف، ${deptIds.length} أقسام/فروع، ${count} إجابة.`);
if (withCustomers) console.log(`  ${(await db.prepare('SELECT COUNT(*) c FROM customer_applications').get()).c} سجل عميل تجريبي.`);
console.log(`  حسابات لوحة التحكم (كلمة المرور: ${DEMO_PASSWORD}):  owner  /  manager  /  analyst  /  clerk (سجلات العملاء فقط)  /  hrofficer (الموارد البشرية دون الرواتب)  /  custodian (العهد والأصول)  /  dispatcher (إدارة المناديب)`);
  console.log(`  بوابة الموظف (/employee): EMP1001 / ${DEMO_PASSWORD}   —   EMP1002 / TEMP2026 (كلمة مرور مؤقتة)`);
console.log(`  شاشة الحضور: /attendance-screen#k=${DEMO_KIOSK_KEY}`);
console.log('  موظفون لم يشاركوا بعد (لتجربة الاستبيان):');
for (const e of remaining) console.log(`    الرقم الوظيفي: ${e.number}   رمز الدخول: ${e.code}`);
db.close();
})().catch((e) => { console.error(e); process.exit(1); });
