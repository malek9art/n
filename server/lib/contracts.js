'use strict';
/* عقود العمل: القالب الافتراضي وتعبئته ببيانات الموظف والعقد.
   ⚠ مسودة عامة تحتاج مراجعة مستشار قانوني قبل اعتمادها؛ كل البنود قابلة للتعديل من إعدادات الموارد البشرية.
   المتغيرات تُكتب بين قوسين مزدوجين مثل {{employee_name}}. البند الذي له شرط (when) لا يظهر إلا إذا تحقق. */

const KIND_LABEL = { full_time: 'دوام كامل', part_time: 'دوام جزئي', temporary: 'مؤقت (محدد المدة)', probation: 'تجربة' };
const STATUS_LABEL = { draft: 'مسودة', active: 'ساري', ended: 'منتهٍ', terminated: 'مُنهى' };
const CURRENCIES = { YER: 'ريال يمني', SAR: 'ريال سعودي', USD: 'دولار أمريكي' };
const ID_TYPES = { national_id: 'البطاقة الشخصية', passport: 'جواز السفر', residence: 'بطاقة الإقامة' };
// العقود التي يلزم لها تاريخ انتهاء
const FIXED_KINDS = ['temporary', 'probation'];

const CONDITIONS = {
  always: 'دائماً',
  fixed_term: 'العقود محددة المدة (مؤقت / تجربة)',
  open_term: 'العقود غير محددة المدة (دوام كامل / جزئي)',
  probation: 'عند وجود فترة تجربة',
  part_time: 'الدوام الجزئي فقط',
  has_allowances: 'عند وجود بدلات',
};

const DEFAULT_TEMPLATE = {
  title: 'عقد عمل',
  preamble: 'إنه في تاريخ {{contract_date}} تم الاتفاق بين كلٍّ من:\n'
    + 'الطرف الأول: {{company_name}}، سجل تجاري رقم {{commercial_reg}}، وعنوانها {{company_address}}، ويمثلها في التوقيع على هذا العقد {{signatory_name}} بصفته {{signatory_title}}، ويُشار إليها فيما بعد بـ«صاحب العمل».\n'
    + 'الطرف الثاني: {{employee_name}}، {{nationality}} الجنسية، ويحمل {{id_type}} رقم {{national_id}}، وعنوانه {{employee_address}}، ورقم هاتفه {{employee_phone}}، ويُشار إليه فيما بعد بـ«الموظف».\n'
    + 'وبعد أن أقرّ الطرفان بأهليتهما القانونية للتعاقد، اتفقا على ما يلي:',
  clauses: [
    { title: 'التمهيد', when: 'always', body: 'يُعدّ التمهيد السابق وأي ملاحق يوقّعها الطرفان جزءاً لا يتجزأ من هذا العقد ومكمّلاً له.' },
    { title: 'الوظيفة ومكان العمل', when: 'always', body: 'يعمل الموظف لدى صاحب العمل بوظيفة «{{job_title}}» في {{department}}، ومقر عمله {{work_location}}. ويلتزم بأداء المهام المرتبطة بوظيفته وفق الوصف الوظيفي وتعليمات رؤسائه المباشرين بما لا يخالف القانون، ويجوز لصاحب العمل تكليفه بأعمال أخرى تتناسب مع مؤهلاته وخبرته، أو نقله إلى أحد فروعه عند حاجة العمل، دون المساس بأجره.' },
    { title: 'نوع العقد ومدته', when: 'open_term', body: 'هذا العقد غير محدد المدة، بنظام {{contract_kind}}، ويبدأ سريانه من تاريخ {{start_date}}.' },
    { title: 'نوع العقد ومدته', when: 'fixed_term', body: 'هذا العقد محدد المدة ({{contract_kind}})، ومدته {{duration_text}} تبدأ من تاريخ {{start_date}} وتنتهي في تاريخ {{end_date}}، ويجوز تجديده باتفاق مكتوب بين الطرفين قبل انتهائه.' },
    { title: 'فترة التجربة', when: 'probation', body: 'يخضع الموظف لفترة تجربة مدتها {{probation_text}} تبدأ من تاريخ مباشرته العمل، يُقيَّم خلالها أداؤه والتزامه، ويحق لأيٍّ من الطرفين خلالها إنهاء العقد وفق ما يقرره قانون العمل النافذ.' },
    { title: 'الأجر', when: 'always', body: 'يتقاضى الموظف أجراً شهرياً أساسياً قدره {{basic_salary}} {{currency}}{{allowances_text}}، بإجمالي {{total_salary}} {{currency}} شهرياً، يُصرف في نهاية كل شهر ميلادي، وتُستقطع منه الاستقطاعات المقررة قانوناً، وما يترتب وفق لوائح العمل المعتمدة لدى صاحب العمل على الغياب أو التأخير، وأقساط السلف التي يوافق عليها الموظف كتابياً.' },
    { title: 'ساعات العمل والدوام', when: 'always', body: 'ساعات العمل {{weekly_hours}} ساعة أسبوعياً، تُوزَّع على ورديات يحددها صاحب العمل في جدول الدوام المعتمد، وقد تكون صباحية أو مسائية أو متغيرة بحسب حاجة العمل، ويُبلَّغ الموظف بجدول دوامه مسبقاً. ويلتزم الموظف بالحضور والانصراف في المواعيد المحددة وتسجيلهما بالوسيلة المعتمدة (البصمة أو غيرها)، ويُعوَّض عن العمل الإضافي الذي يُكلَّف به كتابياً وفق قانون العمل النافذ.' },
    { title: 'الإجازات', when: 'always', body: 'يستحق الموظف إجازة سنوية مدفوعة الأجر مدتها {{annual_leave_days}} يوماً عن كل سنة خدمة، تُحدَّد مواعيدها بالتنسيق مع الإدارة بما يتفق مع مصلحة العمل، كما يستحق الإجازات المرضية والرسمية وسائر الإجازات المقررة في قانون العمل النافذ.' },
    { title: 'التزامات الموظف', when: 'always', body: 'يلتزم الموظف بما يلي:\n'
      + '1. أداء عمله بنفسه بأمانة ودقة، والتقيد بأنظمة صاحب العمل ولوائحه الداخلية وتعليماته المكتوبة.\n'
      + '2. المحافظة على أموال صاحب العمل والعُهد والأجهزة والمستندات المسلَّمة إليه، ويكون مسؤولاً عن أي عجز أو تلف ينتج عن إهماله أو تقصيره وفق الأنظمة المعتمدة.\n'
      + '3. التقيد التام بإجراءات مكافحة غسل الأموال وتمويل الإرهاب، وقواعد التحقق من هوية العملاء («اعرف عميلك»)، والإبلاغ الفوري لمسؤول الامتثال عن أي عملية مشتبه بها.\n'
      + '4. الدقة في العمليات النقدية وعمليات الصرف والتحويل، ومطابقة الصندوق في نهاية كل وردية وفق الإجراءات المعتمدة.\n'
      + '5. عدم العمل لدى الغير أو ممارسة نشاط منافس لصاحب العمل طوال مدة سريان هذا العقد إلا بموافقة كتابية منه.\n'
      + '6. حسن التعامل مع العملاء والزملاء، والمحافظة على المظهر اللائق وسمعة المنشأة.' },
    { title: 'السرية وحماية البيانات', when: 'always', body: 'يلتزم الموظف بالمحافظة التامة على سرية جميع المعلومات التي يطّلع عليها بحكم عمله، وبخاصة بيانات العملاء وحساباتهم وحوالاتهم ومعاملاتهم، وأسعار الصرف الداخلية، وأنظمة العمل وكلمات المرور، وألّا يُفشيها أو يستخدمها لغير أغراض العمل، ويستمر هذا الالتزام أثناء سريان العقد وبعد انتهائه لأي سبب.' },
    { title: 'التزامات صاحب العمل', when: 'always', body: 'يلتزم صاحب العمل بصرف أجر الموظف في موعده، وتوفير بيئة عمل آمنة والأدوات اللازمة لأداء العمل، وتمكين الموظف من إجازاته المستحقة، وتسليمه نسخة من هذا العقد، ومنحه شهادة خبرة عند انتهاء خدمته بناءً على طلبه.' },
    { title: 'انتهاء العقد', when: 'always', body: 'ينتهي هذا العقد باتفاق الطرفين، أو بانتهاء مدته إن كان محدد المدة، أو بإرادة أحد الطرفين بعد إخطار الطرف الآخر كتابياً قبل {{notice_days}} يوماً على الأقل، أو للأسباب المنصوص عليها في قانون العمل النافذ. ويلتزم الموظف عند انتهاء العقد بتسليم كل ما في عهدته وإخلاء طرفه، ويستحق مستحقاته النظامية.' },
    { title: 'القانون الواجب التطبيق', when: 'always', body: 'تسري على هذا العقد أحكام قانون العمل النافذ في الجمهورية اليمنية والقرارات المنفذة له، وفيما لم يرد فيه نص يُرجَع إلى اللوائح الداخلية لصاحب العمل بما لا يتعارض مع القانون. ويسعى الطرفان إلى حل أي خلاف ينشأ عن هذا العقد ودياً، فإن تعذّر ذلك يُحال إلى الجهة المختصة.' },
    { title: 'أحكام ختامية', when: 'always', body: 'حُرِّر هذا العقد من نسختين أصليتين باللغة العربية، بيد كل طرف نسخة للعمل بموجبها، ولا يكون أي تعديل عليه نافذاً إلا إذا كان مكتوباً وموقَّعاً من الطرفين.' },
  ],
};

const VARIABLES = {
  contract_date: 'تاريخ تحرير العقد', company_name: 'اسم الشركة', commercial_reg: 'رقم السجل التجاري', company_address: 'عنوان الشركة',
  signatory_name: 'اسم ممثل الشركة', signatory_title: 'صفة ممثل الشركة', employee_name: 'اسم الموظف', employee_number: 'الرقم الوظيفي',
  nationality: 'الجنسية', id_type: 'نوع الهوية', national_id: 'رقم الهوية', employee_address: 'عنوان الموظف', employee_phone: 'هاتف الموظف',
  job_title: 'المسمى الوظيفي', department: 'القسم/الفرع', work_location: 'مقر العمل', contract_kind: 'نوع العقد', start_date: 'تاريخ البداية',
  end_date: 'تاريخ النهاية', duration_text: 'مدة العقد', probation_text: 'مدة التجربة', basic_salary: 'الراتب الأساسي', allowances_text: 'البدلات',
  total_salary: 'إجمالي الراتب', currency: 'العملة', weekly_hours: 'ساعات العمل الأسبوعية', annual_leave_days: 'أيام الإجازة السنوية', notice_days: 'مدة الإخطار بالأيام',
};

const BLANK = '…………………';
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function fmtDate(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return '';
  const [y, m, day] = d.slice(0, 10).split('-');
  return `${day}/${m}/${y}م`;
}
function arMonths(n) {
  if (n === 1) return 'شهر واحد';
  if (n === 2) return 'شهران';
  if (n >= 3 && n <= 10) return `${n} أشهر`;
  if (n === 12) return 'سنة واحدة (12 شهراً)';
  if (n === 24) return 'سنتان (24 شهراً)';
  return `${n} شهراً`;
}
function durationText(start, end) {
  if (!start || !end) return '';
  const a = new Date(start + 'T00:00:00Z'); const b = new Date(end + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return '';
  const next = new Date(b.getTime() + 86400000); // تاريخ النهاية داخل المدة
  let months = (next.getUTCFullYear() - a.getUTCFullYear()) * 12 + (next.getUTCMonth() - a.getUTCMonth());
  if (next.getUTCDate() === a.getUTCDate() && months > 0) return arMonths(months);
  const days = Math.round((next - a) / 86400000);
  return `${days} يوماً`;
}

function parseJSON(s, fb) { if (s == null || s === '') return fb; try { return JSON.parse(s); } catch { return fb; } }

/** القالب الفعّال: من الإعدادات إن وُجد وكان صالحاً، وإلا الافتراضي. */
function activeTemplate(settings) {
  const t = parseJSON(settings && settings.hr_contract_template, null);
  if (t && Array.isArray(t.clauses) && t.clauses.length) return t;
  return DEFAULT_TEMPLATE;
}

/** يتحقق من قالب مُدخل من الإعدادات ويُرجع نسخة نظيفة. */
function cleanTemplate(t) {
  if (!t || typeof t !== 'object') throw new Error('القالب غير صالح');
  const s = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  const clauses = (Array.isArray(t.clauses) ? t.clauses : []).map((c) => ({
    title: s(c && c.title, 120), body: s(c && c.body, 4000), when: Object.keys(CONDITIONS).includes(c && c.when) ? c.when : 'always',
  })).filter((c) => c.title && c.body);
  if (!clauses.length) throw new Error('أضف بنداً واحداً على الأقل');
  if (clauses.length > 40) throw new Error('عدد البنود كبير جداً');
  return { title: s(t.title, 80) || 'عقد عمل', preamble: s(t.preamble, 4000), clauses };
}

function allowancesOf(c) { return (parseJSON(c.allowances, []) || []).filter((a) => a && a.name && Number(a.amount) > 0); }

function conditionHolds(when, c) {
  switch (when) {
    case 'fixed_term': return FIXED_KINDS.includes(c.kind);
    case 'open_term': return !FIXED_KINDS.includes(c.kind);
    case 'probation': return Number(c.probation_months) > 0;
    case 'part_time': return c.kind === 'part_time';
    case 'has_allowances': return allowancesOf(c).length > 0;
    default: return true;
  }
}

const ORDINALS = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر',
  'الحادي عشر', 'الثاني عشر', 'الثالث عشر', 'الرابع عشر', 'الخامس عشر', 'السادس عشر', 'السابع عشر', 'الثامن عشر', 'التاسع عشر', 'العشرون'];

/**
 * يعبّئ العقد: يُرجع { title, preamble, clauses:[{no,title,body}], parties, missing }.
 * hideSalary: لمن لا يملك صلاحية الرواتب.
 */
function renderContract({ contract: c, employee: e, profile: p, department, settings, hideSalary = false }) {
  p = p || {};
  const allowances = allowancesOf(c);
  const cur = CURRENCIES[c.currency] || c.currency || '';
  const hasSalary = c.basic_salary != null && c.basic_salary !== '';
  const total = hasSalary ? Number(c.basic_salary) + allowances.reduce((t, a) => t + Number(a.amount), 0) : null;
  const money = (v) => (hideSalary ? '(مخفي)' : v == null ? '' : nf.format(v));
  const values = {
    contract_date: fmtDate((c.activated_at || c.created_at || '').slice(0, 10)) || fmtDate(c.start_date),
    company_name: settings.hr_company_legal_name, commercial_reg: settings.hr_commercial_reg, company_address: settings.hr_company_address,
    signatory_name: settings.hr_signatory_name, signatory_title: settings.hr_signatory_title,
    employee_name: e.full_name, employee_number: e.employee_number, nationality: p.nationality, id_type: ID_TYPES[p.id_type] || p.id_type,
    national_id: p.national_id, employee_address: p.address, employee_phone: p.phone,
    job_title: c.job_title || e.job_title, department: department || '', work_location: c.work_location || settings.hr_work_location,
    contract_kind: KIND_LABEL[c.kind], start_date: fmtDate(c.start_date), end_date: fmtDate(c.end_date), duration_text: durationText(c.start_date, c.end_date),
    probation_text: Number(c.probation_months) > 0 ? arMonths(Number(c.probation_months)) : '',
    basic_salary: money(hasSalary ? Number(c.basic_salary) : null),
    allowances_text: allowances.length ? `، إضافة إلى البدلات التالية: ${allowances.map((a) => `${a.name} ${money(Number(a.amount))} ${cur}`).join('، ')}` : '',
    total_salary: money(total), currency: cur,
    weekly_hours: c.weekly_hours, annual_leave_days: c.annual_leave_days, notice_days: c.notice_days,
  };
  const missing = new Set();
  const fill = (text) => String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => {
    if (!(k in values)) return m;
    const v = values[k];
    if (v == null || v === '') { if (k !== 'allowances_text') missing.add(k); return k === 'allowances_text' ? '' : BLANK; }
    return String(v);
  });
  const tpl = parseJSON(c.clauses, null) || DEFAULT_TEMPLATE;
  const clauses = (tpl.clauses || []).filter((cl) => conditionHolds(cl.when, c)).map((cl, i) => ({
    no: i + 1, ordinal: ORDINALS[i] || String(i + 1), title: cl.title, body: fill(cl.body),
  }));
  if (c.extra_terms && String(c.extra_terms).trim()) {
    const i = clauses.length;
    clauses.splice(Math.max(0, i - 1), 0, { title: 'شروط خاصة', body: fill(c.extra_terms) });
    clauses.forEach((cl, j) => { cl.no = j + 1; cl.ordinal = ORDINALS[j] || String(j + 1); });
  }
  return {
    title: tpl.title || 'عقد عمل',
    preamble: fill(tpl.preamble),
    clauses,
    parties: {
      company: settings.hr_company_legal_name, signatory_name: settings.hr_signatory_name || '', signatory_title: settings.hr_signatory_title || '',
      employee: e.full_name, employee_number: e.employee_number,
    },
    missing: [...missing].map((k) => VARIABLES[k] || k),
  };
}

module.exports = {
  DEFAULT_TEMPLATE, VARIABLES, CONDITIONS, KIND_LABEL, STATUS_LABEL, CURRENCIES, ID_TYPES, FIXED_KINDS,
  activeTemplate, cleanTemplate, renderContract, allowancesOf, fmtDate, durationText,
};
