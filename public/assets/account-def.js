/* تعريف نموذج فتح حساب العملاء + التحقق منه. ملف مشترك بين المتصفح والخادم (UMD)
   حتى تكون قواعد التحقق واحدة في الطرفين، والخادم هو المرجع النهائي. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AccountDef = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // حدود الحجم متوافقة مع الاستضافة السحابية (حد الطلب الواحد 4.5 ميجابايت بعد ترميز base64)
  var MAX_FILE_BYTES = Math.round(2.5 * 1024 * 1024);
  var MAX_TOTAL_BYTES = 3 * 1024 * 1024;
  var FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

  function o(value, label) { return { value: value, label: label }; }

  var SECTIONS = [
    {
      key: 'account', title: 'نوع الحساب والخدمات', icon: 'wallet',
      fields: [
        { key: 'account_type', label: 'نوع الحساب', type: 'radio', required: true, options: [o('individual', 'حساب فردي'), o('business', 'حساب تجاري (منشأة)')] },
        { key: 'branch_id', label: 'الفرع المفضّل للتعامل', type: 'branch', required: true },
        { key: 'currencies', label: 'العملات التي ستتعامل بها', type: 'multi', required: true, options: [o('YER', 'ريال يمني'), o('SAR', 'ريال سعودي'), o('USD', 'دولار أمريكي'), o('AED', 'درهم إماراتي'), o('EUR', 'يورو')] },
        { key: 'purposes', label: 'الخدمات المطلوبة / الغرض من الحساب', type: 'multi', required: true, options: [
          o('receive', 'استلام حوالات'), o('send_local', 'إرسال حوالات داخلية'), o('send_intl', 'حوالات خارجية'),
          o('exchange', 'صرافة العملات'), o('deposit', 'إيداع وسحب'), o('salaries', 'صرف رواتب'), o('other', 'أخرى')] },
        { key: 'purposes_other', label: 'وضّح الغرض', type: 'text', required: true, max: 200, show_if: { field: 'purposes', includes: 'other' } },
        { key: 'expected_volume', label: 'حجم التعامل الشهري المتوقع (بما يعادل الدولار)', type: 'select', required: true, options: [
          o('lt1k', 'أقل من 1,000 دولار'), o('1k_5k', 'من 1,000 إلى 5,000 دولار'), o('5k_20k', 'من 5,000 إلى 20,000 دولار'), o('gt20k', 'أكثر من 20,000 دولار')] },
      ],
    },
    {
      key: 'personal', title: 'البيانات الشخصية', icon: 'id',
      note: 'للحساب التجاري: أدخل بيانات صاحب المنشأة أو المفوّض بالتوقيع.',
      fields: [
        { key: 'full_name', label: 'الاسم الرباعي (كما في الهوية)', type: 'text', required: true, max: 120, min_words: 3, half: false },
        { key: 'full_name_en', label: 'الاسم بالإنجليزية (كما في الجواز)', type: 'text', max: 120, latin: true, dir: 'ltr' },
        { key: 'gender', label: 'الجنس', type: 'radio', required: true, options: [o('male', 'ذكر'), o('female', 'أنثى')] },
        { key: 'birth_date', label: 'تاريخ الميلاد', type: 'date', required: true, past: true, min_age: 18 },
        { key: 'birth_place', label: 'مكان الميلاد', type: 'text', max: 80 },
        { key: 'nationality', label: 'الجنسية', type: 'select', required: true, options: [o('YE', 'يمني'), o('SA', 'سعودي'), o('other', 'أخرى')] },
        { key: 'nationality_other', label: 'اذكر الجنسية', type: 'text', required: true, max: 60, show_if: { field: 'nationality', eq: 'other' } },
        { key: 'occupation', label: 'المهنة', type: 'text', required: true, max: 80 },
        { key: 'employer', label: 'جهة العمل', type: 'text', max: 120 },
        { key: 'monthly_income', label: 'الدخل الشهري التقريبي (بما يعادل الدولار)', type: 'select', options: [
          o('lt300', 'أقل من 300 دولار'), o('300_1000', 'من 300 إلى 1,000 دولار'), o('1000_3000', 'من 1,000 إلى 3,000 دولار'), o('gt3000', 'أكثر من 3,000 دولار')] },
        { key: 'source_of_funds', label: 'مصدر الأموال', type: 'select', required: true, options: [
          o('salary', 'راتب'), o('business', 'تجارة أو أعمال حرة'), o('remittances', 'حوالات من الأقارب في الخارج'), o('investment', 'استثمار أو إيجارات'), o('other', 'أخرى')] },
        { key: 'source_of_funds_other', label: 'وضّح مصدر الأموال', type: 'text', required: true, max: 200, show_if: { field: 'source_of_funds', eq: 'other' } },
      ],
    },
    {
      key: 'identity', title: 'وثيقة الهوية', icon: 'shield',
      fields: [
        { key: 'id_type', label: 'نوع الوثيقة', type: 'select', required: true, options: [o('national_id', 'البطاقة الشخصية'), o('passport', 'جواز السفر'), o('residence', 'بطاقة الإقامة')] },
        { key: 'id_number', label: 'رقم الوثيقة', type: 'text', required: true, max: 30, id_number: true, dir: 'ltr' },
        { key: 'id_issue_date', label: 'تاريخ الإصدار', type: 'date', required: true, past: true },
        { key: 'id_expiry_date', label: 'تاريخ الانتهاء', type: 'date', required: true, future: true },
        { key: 'id_issue_place', label: 'مكان الإصدار', type: 'text', max: 80 },
        { key: 'doc_id_front', label: 'صورة الوثيقة (الوجه الأمامي)', type: 'file', required: true, help: 'صورة واضحة أو ملف PDF، بحد أقصى 2.5 ميجابايت. للجواز: صفحة البيانات التي تحمل الصورة.' },
        // البطاقة الشخصية: الوجهان إلزاميان. الجواز والإقامة: الوجه الأمامي فقط
        { key: 'doc_id_back', label: 'صورة البطاقة الشخصية (الوجه الخلفي)', type: 'file', required: true, show_if: { field: 'id_type', eq: 'national_id' } },
        { key: 'doc_selfie', label: 'صورة سيلفي وأنت تحمل وثيقة الهوية', type: 'camera', required: true,
          help: 'تُلتقط مباشرة من كاميرا جهازك (لا يمكن رفعها من المعرض). أمسك الوثيقة بجانب وجهك بحيث يظهر الوجه والوثيقة بوضوح.' },
      ],
    },
    {
      key: 'contact', title: 'التواصل والعنوان', icon: 'home',
      fields: [
        { key: 'phone', label: 'رقم الجوال', type: 'tel', required: true, help: 'سنتواصل معك على هذا الرقم لإكمال فتح الحساب.' },
        { key: 'whatsapp', label: 'رقم الواتساب', type: 'tel', required: true, same_as: 'phone', help: 'سنرسل لك تحديثات حالة طلبك على واتساب. اكتب الرقم مع مفتاح الدولة إن كان خارج اليمن (مثل ‎+966…).' },
        { key: 'phone_alt', label: 'رقم جوال إضافي', type: 'tel' },
        { key: 'email', label: 'البريد الإلكتروني', type: 'email', max: 120 },
        { key: 'city', label: 'المحافظة / المدينة', type: 'text', required: true, max: 80 },
        { key: 'district', label: 'المديرية / الحي', type: 'text', max: 80 },
        { key: 'address', label: 'العنوان التفصيلي', type: 'textarea', max: 300 },
      ],
    },
    {
      key: 'business', title: 'بيانات المنشأة', icon: 'building', show_if: { field: 'account_type', eq: 'business' },
      fields: [
        { key: 'business_name', label: 'اسم المنشأة', type: 'text', required: true, max: 150 },
        { key: 'commercial_reg', label: 'رقم السجل التجاري', type: 'text', required: true, max: 40, dir: 'ltr' },
        { key: 'business_activity', label: 'نشاط المنشأة', type: 'text', required: true, max: 150 },
        { key: 'tax_number', label: 'الرقم الضريبي', type: 'text', max: 40, dir: 'ltr' },
        { key: 'business_address', label: 'عنوان المنشأة', type: 'textarea', max: 300 },
        { key: 'doc_commercial_reg', label: 'صورة السجل التجاري', type: 'file' },
      ],
    },
    {
      key: 'declarations', title: 'الإقرارات', icon: 'check',
      fields: [
        { key: 'acts_for_self', label: 'هل تتعامل لحسابك الشخصي (أنت المستفيد الفعلي)؟', type: 'radio', required: true, options: [o('yes', 'نعم'), o('no', 'لا، لصالح شخص أو جهة أخرى')] },
        { key: 'beneficiary_name', label: 'اسم المستفيد الفعلي', type: 'text', required: true, max: 120, show_if: { field: 'acts_for_self', eq: 'no' } },
        { key: 'is_pep', label: 'هل تشغل أنت أو أحد أقاربك من الدرجة الأولى منصباً عاماً بارزاً (سياسياً أو حكومياً)؟', type: 'radio', required: true, options: [o('no', 'لا'), o('yes', 'نعم')] },
        { key: 'customer_notes', label: 'ملاحظات إضافية', type: 'textarea', max: 1000 },
        { key: 'consent', label: 'أقرّ بأن جميع البيانات والمستندات المقدمة صحيحة وكاملة، وأوافق على استخدامها لغرض فتح الحساب والتحقق من الهوية وفق المتطلبات التنظيمية، وأتعهد بإبلاغ الشركة بأي تغيير فيها.', type: 'consent', required: true },
      ],
    },
  ];

  var FIELDS = [];
  SECTIONS.forEach(function (s) { s.fields.forEach(function (f) { f.section = s.key; FIELDS.push(f); }); });
  var BY_KEY = {};
  FIELDS.forEach(function (f) { BY_KEY[f.key] = f; });

  /**
   * رقم دولي لروابط واتساب (wa.me) بلا «+» ولا أصفار بادئة.
   * الأرقام المحلية اليمنية (7xxxxxxxx أو 07xxxxxxxx) تُسبق بـ 967، والسعودية (05xxxxxxxx) بـ 966.
   */
  function waNumber(raw) {
    if (!raw) return null;
    var t = normalizeDigits(String(raw)).replace(/[^\d+]/g, '');
    if (/^\+/.test(t)) t = t.slice(1);
    else if (/^00/.test(t)) t = t.slice(2);
    else if (/^0?7\d{8}$/.test(t)) t = '967' + t.replace(/^0/, '');
    else if (/^05\d{8}$/.test(t)) t = '966' + t.slice(1);
    t = t.replace(/\D/g, '');
    return /^\d{8,15}$/.test(t) ? t : null;
  }

  /** يحوّل الأرقام العربية والفارسية إلى أرقام لاتينية. */
  function normalizeDigits(s) {
    return String(s).replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  }
  function isEmpty(v) { return v == null || v === '' || v === false || (Array.isArray(v) && v.length === 0) || (typeof v === 'string' && v.trim() === ''); }

  function visible(cond, data) {
    if (!cond) return true;
    var v = data[cond.field];
    if (cond.eq !== undefined) return v === cond.eq;
    if (cond.includes !== undefined) return Array.isArray(v) && v.indexOf(cond.includes) !== -1;
    return true;
  }
  function sectionVisible(s, data) { return visible(s.show_if, data); }
  function fieldVisible(f, data) {
    var s = SECTIONS.filter(function (x) { return x.key === f.section; })[0];
    return visible(s && s.show_if, data) && visible(f.show_if, data);
  }

  function todayISO() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function isISODate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')); }

  /** يتحقق من حقل واحد. ctx: { branchIds, files: {fieldKey: true} } */
  function isFileField(f) { return f.type === 'file' || f.type === 'camera'; }

  function validateField(f, raw, ctx) {
    ctx = ctx || {};
    if (isFileField(f)) {
      // تعديل سجل قائم: المستندات تُدار من السجل نفسه لا من النموذج
      if (ctx.edit) return { value: null };
      var has = ctx.files && ctx.files[f.key];
      // الطلب المُدخل بواسطة الموظف في الفرع (العميل حاضر) لا يُلزم بصورة الكاميرا
      var required = f.required && !(f.type === 'camera' && ctx.staff);
      return has || !required ? { value: null } : { error: f.type === 'camera' ? 'التقط صورة السيلفي مع الهوية' : 'أرفق هذا المستند' };
    }
    if (f.type === 'consent') {
      if (ctx.edit) return { value: raw === true ? true : null }; // الإقرار يبقى كما وقّعه العميل
      return raw === true ? { value: true } : { error: 'يجب الموافقة على الإقرار للمتابعة' };
    }
    if (isEmpty(raw)) return f.required ? { error: 'هذا الحقل مطلوب' } : { value: null };
    var vals = (f.options || []).map(function (x) { return x.value; });
    switch (f.type) {
      case 'radio': case 'select':
        if (typeof raw !== 'string' || vals.indexOf(raw) === -1) return { error: 'اختيار غير صالح' };
        return { value: raw };
      case 'multi': {
        if (!Array.isArray(raw)) return { error: 'اختيار غير صالح' };
        var out = [];
        for (var i = 0; i < raw.length; i++) {
          if (vals.indexOf(raw[i]) === -1) return { error: 'اختيار غير صالح' };
          if (out.indexOf(raw[i]) === -1) out.push(raw[i]);
        }
        return out.length ? { value: out } : (f.required ? { error: 'اختر خياراً واحداً على الأقل' } : { value: null });
      }
      case 'branch': {
        var b = Number(raw);
        if (!Number.isInteger(b) || (ctx.branchIds && ctx.branchIds.indexOf(b) === -1)) return { error: 'اختر الفرع' };
        return { value: b };
      }
      case 'date': {
        var d = normalizeDigits(raw).trim();
        if (!isISODate(d)) return { error: 'تاريخ غير صالح' };
        var today = todayISO();
        if (f.past && d > today) return { error: 'التاريخ لا يمكن أن يكون في المستقبل' };
        // عند تصحيح سجل قديم لا نمنع الحفظ لأن الوثيقة انتهت بعد تقديم الطلب
        if (f.future && d <= today && !ctx.edit) return { error: 'الوثيقة منتهية الصلاحية. يلزم تجديدها لفتح الحساب.' };
        if (d < '1900-01-01') return { error: 'تاريخ غير صالح' };
        if (f.min_age) {
          var lim = new Date(); lim.setFullYear(lim.getFullYear() - f.min_age);
          if (d > lim.toISOString().slice(0, 10)) return { error: 'يجب أن يكون عمر صاحب الحساب ' + f.min_age + ' عاماً على الأقل' };
        }
        return { value: d };
      }
      case 'tel': {
        var t = normalizeDigits(raw).replace(/[\s\-()]/g, '');
        if (!/^\+?\d{7,15}$/.test(t)) return { error: 'رقم جوال غير صالح' };
        return { value: t };
      }
      case 'email': {
        var e = String(raw).trim().toLowerCase();
        if (e.length > (f.max || 120) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(e)) return { error: 'بريد إلكتروني غير صالح' };
        return { value: e };
      }
      case 'text': case 'textarea': {
        if (typeof raw !== 'string') return { error: 'قيمة غير صالحة' };
        var s = raw.replace(/\r\n/g, '\n').trim();
        if (f.type === 'text') s = s.replace(/\s+/g, ' ');
        if (f.id_number) {
          s = normalizeDigits(s).replace(/\s+/g, '').toUpperCase();
          if (!/^[A-Z0-9/-]{4,30}$/.test(s)) return { error: 'رقم الوثيقة غير صالح' };
        }
        if (s.length > (f.max || 300)) return { error: 'النص أطول من المسموح (' + (f.max || 300) + ' حرف)' };
        if (f.min_words && s.split(' ').filter(Boolean).length < f.min_words) return { error: 'أدخل الاسم الرباعي (ثلاثة أسماء على الأقل)' };
        if (f.latin && /[^A-Za-z\s.\-']/.test(s)) return { error: 'استخدم الحروف الإنجليزية فقط' };
        return { value: s };
      }
      default: return { error: 'نوع حقل غير معروف' };
    }
  }

  /** يتحقق من الطلب كاملاً؛ الحقول المخفية تُحذف. */
  function validate(data, ctx) {
    data = data || {};
    var errors = {}, clean = {};
    var effective = {};
    SECTIONS.forEach(function (s) {
      s.fields.forEach(function (f) {
        if (!visible(s.show_if, effective) || !visible(f.show_if, effective)) return;
        var r = validateField(f, data[f.key], ctx);
        if (r.error) errors[f.key] = r.error;
        else if (r.value != null && !isFileField(f)) { clean[f.key] = r.value; effective[f.key] = r.value; }
      });
    });
    if (clean.id_issue_date && clean.id_expiry_date && clean.id_issue_date >= clean.id_expiry_date) errors.id_expiry_date = 'تاريخ الانتهاء يجب أن يكون بعد تاريخ الإصدار';
    return { ok: Object.keys(errors).length === 0, errors: errors, data: clean };
  }

  /** الحقول المطلوبة من نوع ملف والظاهرة حسب البيانات. */
  function visibleFileFields(data) {
    return FIELDS.filter(function (f) { return isFileField(f) && fieldVisible(f, data || {}); });
  }

  function displayValue(f, v, ctx) {
    if (v == null || v === '') return '—';
    if (f.type === 'branch') { var b = ((ctx && ctx.branches) || []).filter(function (x) { return x.id === Number(v); })[0]; return b ? b.name : '—'; }
    if (f.type === 'consent') return v ? 'موافق' : '—';
    var lab = function (x) { var op = (f.options || []).filter(function (p) { return p.value === x; })[0]; return op ? op.label : x; };
    if (Array.isArray(v)) return v.map(lab).join('، ');
    if (f.options) return lab(v);
    return String(v);
  }

  var STATUSES = [
    o('new', 'جديد'), o('under_review', 'قيد المراجعة'), o('approved', 'مقبول — تم فتح الحساب'),
    o('rejected', 'مرفوض'), o('archived', 'مؤرشف'),
  ];

  return {
    SECTIONS: SECTIONS, FIELDS: FIELDS, BY_KEY: BY_KEY, STATUSES: STATUSES, MAX_FILE_BYTES: MAX_FILE_BYTES, MAX_TOTAL_BYTES: MAX_TOTAL_BYTES, FILE_TYPES: FILE_TYPES,
    normalizeDigits: normalizeDigits, waNumber: waNumber, isFileField: isFileField, isEmpty: isEmpty, visible: visible, sectionVisible: sectionVisible, fieldVisible: fieldVisible,
    validateField: validateField, validate: validate, visibleFileFields: visibleFileFields, displayValue: displayValue,
  };
});
