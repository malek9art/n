'use strict';
/**
 * تحليل نصي بسيط وشفاف للإجابات المفتوحة باللغة العربية.
 * يعتمد على قاموس كلمات مفتاحية لكل موضوع بعد توحيد الكتابة (الهمزات، التاء المربوطة، الياء، التشكيل).
 * لا يغيّر النص الأصلي إطلاقاً: يحتفظ به كما كتبه الموظف ويعرضه كأمثلة.
 */

function normalizeArabic(text) {
  return String(text || '')
    .replace(/[ً-ٰٟـ]/g, '')    // التشكيل والتطويل
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^؀-ۿa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// الموضوعات: المفتاح، الاسم، المحور المرتبط، أسئلة التقييم المرتبطة (للأدلة الرقمية)، الكلمات المفتاحية.
const THEMES = [
  { key: 'salary', label: 'الرواتب والمزايا والحوافز', section: 'satisfaction', ratings: ['js_salary'],
    words: ['راتب', 'رواتب', 'الراتب', 'اجر', 'اجور', 'مكافا', 'حافز', 'حوافز', 'زياده', 'علاوه', 'مستحقات', 'بدلات', 'تامين', 'مزايا', 'المعاش'] },
  { key: 'workload', label: 'ضغط العمل وحجمه', section: 'environment', ratings: ['env_workload', 'env_stress', 'ch_workload_fit'],
    words: ['ضغط', 'حجم العمل', 'كثره العمل', 'كثره المعاملات', 'ارهاق', 'مرهق', 'تعب', 'مجهد', 'نقص الموظفين', 'قله الموظفين', 'عدد الموظفين', 'ساعات اضافيه', 'زحمه', 'ازدحام'] },
  { key: 'hours', label: 'ساعات الدوام والإجازات', section: 'satisfaction', ratings: ['js_hours'],
    words: ['ساعات', 'الدوام', 'دوام', 'اوقات العمل', 'وقت العمل', 'اجازه', 'اجازات', 'راحه', 'عطله', 'مناوبه', 'مناوبات', 'استراحه', 'شفت'] },
  { key: 'tech', label: 'الأنظمة والتقنية', section: 'challenges', ratings: ['ch_systems'],
    words: ['سيستم', 'الانظمه', 'انظمه', 'البرنامج', 'برامج', 'شبكه', 'انترنت', 'الاجهزه', 'جهاز', 'طابعه', 'كمبيوتر', 'حاسوب', 'تقني', 'بطء النظام', 'النظام بطيء', 'النظام يتعطل', 'تعطل', 'عطل', 'تحديث النظام', 'نظام التحويلات', 'الكهرباء'] },
  { key: 'communication', label: 'التواصل والتنسيق بين الزملاء والأقسام', section: 'relations', ratings: ['rel_cooperation', 'rel_comm_difficulty', 'ch_coordination'],
    words: ['تواصل', 'التواصل', 'تنسيق', 'التنسيق', 'تعاون', 'الزملاء', 'زملاء', 'تفاهم', 'خلاف', 'خلافات', 'الاقسام الاخرى', 'بين الاقسام', 'روح الفريق'] },
  { key: 'management', label: 'الإدارة والتقدير والعدالة', section: 'management', ratings: ['mg_listening', 'mg_fairness', 'js_appreciation'],
    words: ['الاداره', 'اداره', 'المدير', 'مدير', 'المسؤول', 'قرارات', 'تقدير', 'تحفيز', 'عداله', 'العدل', 'ظلم', 'تمييز', 'محاباه', 'استماع', 'الاستماع', 'متابعه'] },
  { key: 'procedures', label: 'الإجراءات والتعليمات', section: 'environment', ratings: ['env_procedures', 'mg_clarity'],
    words: ['اجراء', 'اجراءات', 'تعليمات', 'روتين', 'موافقات', 'توقيع', 'تواقيع', 'ورقي', 'اوراق', 'بيروقراطيه', 'تعقيد', 'الموافقه', 'موافقه'] },
  { key: 'workplace', label: 'مكان العمل والتجهيزات', section: 'environment', ratings: ['env_place', 'env_focus', 'env_tools'],
    words: ['مكان العمل', 'المكتب', 'مكتب', 'تكييف', 'مكيف', 'اضاءه', 'ازعاج', 'ضوضاء', 'نظافه', 'مقاعد', 'كراسي', 'كرسي', 'مساحه', 'دورات المياه', 'الحمام', 'مستلزمات', 'ادوات', 'قرطاسيه', 'معدات', 'اله عد'] },
  { key: 'food', label: 'التغذية والوجبات', section: 'food', ratings: ['food_quality', 'food_variety'],
    words: ['اكل', 'الاكل', 'وجبه', 'وجبات', 'طعام', 'غداء', 'فطور', 'عشاء', 'مطعم', 'مطبخ', 'التغذيه', 'تغذيه', 'بدل تغذيه'] },
  { key: 'training', label: 'التدريب والتطوير والترقي', section: 'development', ratings: ['js_growth', 'dev_opportunities'],
    words: ['تدريب', 'تدريبيه', 'دورات', 'تطوير', 'تعلم', 'مهارات', 'ترقي', 'ترقيه', 'ترقيات', 'مسار وظيفي', 'تاهيل'] },
  { key: 'customers', label: 'التعامل مع العملاء', section: 'challenges', ratings: [],
    words: ['عميل', 'عملاء', 'العملاء', 'زبائن', 'زبون', 'جمهور', 'المراجعين', 'طابور', 'طوابير'] },
  { key: 'security', label: 'الأمن والسلامة', section: 'challenges', ratings: [],
    words: ['امن', 'الامن', 'سلامه', 'حمايه', 'كاميرا', 'كاميرات', 'حراسه', 'مزور', 'تزوير', 'سرقه', 'مخاطر'] },
];

// إجابات لا تحمل محتوى (لا يوجد، لا شيء…)
const EMPTY_PATTERNS = ['لا يوجد', 'لايوجد', 'لا شي', 'لاشي', 'لا شيء', 'لا', 'لا اعرف', 'لا ادري', 'نعم', 'كل شي تمام', 'لا توجد', 'لا تعليق', 'شكرا', 'كل شيء جيد', 'لا يوجد شيء'];
const EMPTY_SET = new Set(EMPTY_PATTERNS.map(normalizeArabic));

function isMeaningful(text) {
  const n = normalizeArabic(text);
  if (n.length < 3) return false;
  return !EMPTY_SET.has(n);
}

// الكلمات القصيرة (4 أحرف فأقل) تُطابق في بداية الكلمة فقط (مع السوابق الشائعة) لتجنب
// المطابقات الخاطئة مثل "اكل" داخل "مشاكل" أو "راحه" داخل "صراحه".
const PREFIXES = '(?:و|ف|ب|ل|ال|وال|بال|لل|فال)?';
const MATCHERS = THEMES.map((t) => ({
  key: t.key,
  tests: t.words.map((w) => {
    const nw = normalizeArabic(w);
    if (nw.length <= 4) {
      const re = new RegExp(`(?:^|\\s)${PREFIXES}${nw}`);
      return (s) => re.test(s);
    }
    return (s) => s.includes(nw);
  }),
}));

function detectThemes(text) {
  const n = normalizeArabic(text);
  const found = [];
  for (const m of MATCHERS) {
    if (m.tests.some((test) => test(n))) found.push(m.key);
  }
  return found;
}

/**
 * items: [{ text, responseId, questionKey, sectionKey }]
 * totalRespondents: لعدد النسب المئوية
 * Returns themes sorted by number of respondents mentioning them.
 */
function analyzeThemes(items, totalRespondents) {
  const map = new Map(THEMES.map((t) => [t.key, { ...t, mentions: 0, respondents: new Set(), sections: {}, examples: [] }]));
  let unclassified = 0;
  let meaningful = 0;
  for (const it of items) {
    if (!isMeaningful(it.text)) continue;
    meaningful++;
    const keys = detectThemes(it.text);
    if (!keys.length) { unclassified++; continue; }
    for (const k of keys) {
      const t = map.get(k);
      t.mentions++;
      t.respondents.add(it.responseId);
      t.sections[it.sectionKey] = (t.sections[it.sectionKey] || 0) + 1;
      if (t.examples.length < 6) t.examples.push({ text: it.text, question: it.questionKey });
    }
  }
  const themes = [...map.values()]
    .filter((t) => t.mentions > 0)
    .map((t) => ({
      key: t.key,
      label: t.label,
      linked_section: t.section,
      mentioned_in_sections: t.sections,
      rating_keys: t.ratings,
      mentions: t.mentions,
      respondents: t.respondents.size,
      pct: totalRespondents ? round1((t.respondents.size / totalRespondents) * 100) : 0,
      examples: t.examples,
    }))
    .sort((a, b) => b.respondents - a.respondents || b.mentions - a.mentions);
  return { themes, meaningful, unclassified };
}

const round1 = (x) => Math.round(x * 10) / 10;

module.exports = { normalizeArabic, detectThemes, analyzeThemes, isMeaningful, THEMES };
