'use strict';
/**
 * محرك التوصيات (يعمل محلياً دون أي خدمة خارجية).
 * كل استنتاج مبني على أرقام فعلية من إجابات الموظفين، ومرفق بالأدلة.
 * إذا كانت البيانات غير كافية يوضّح ذلك صراحة ولا يُصدر توصيات.
 */

const LEVEL_WORDS = (avg) => {
  if (avg == null) return 'غير متاح';
  if (avg >= 4.2) return 'مرتفع جداً';
  if (avg >= 3.6) return 'جيد';
  if (avg >= 3.0) return 'متوسط';
  if (avg >= 2.4) return 'منخفض';
  return 'منخفض جداً';
};
const fmt = (x) => (x == null ? '—' : Number(x).toFixed(2));
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const PRIORITY_LABEL = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };
const HORIZON_LABEL = { short: 'قصير المدى (خلال شهر)', medium: 'متوسط المدى (1–3 أشهر)', long: 'طويل المدى (3–12 شهراً)' };

// مجموعات المؤشرات وما يقابلها من إجراءات مقترحة
const GROUPS = [
  { key: 'pay', title: 'مراجعة الرواتب والمزايا', questions: ['js_salary'], theme: 'salary', horizon: 'medium',
    action: 'مقارنة الرواتب والمزايا بمتوسط سوق الصرافة المحلي، ومراجعة سلم الحوافز المرتبطة بالأداء، ثم إعلان نتيجة المراجعة ومعاييرها للموظفين بشفافية.',
    outcome: 'تحسن الرضا عن الراتب وانخفاض احتمالية مغادرة الموظفين ذوي الخبرة.' },
  { key: 'recognition', title: 'برنامج تقدير وتحفيز منتظم', questions: ['js_appreciation', 'js_motivation'], horizon: 'short',
    action: 'إطلاق تقدير شهري معلن (موظف الشهر/شكر مكتوب من الإدارة) بمعايير واضحة، وربط الإنجازات المميزة بمكافآت رمزية.',
    outcome: 'ارتفاع شعور الموظفين بتقدير جهودهم وزيادة الحماس للاستمرار.' },
  { key: 'growth', title: 'مسارات تطوير وترقٍّ واضحة', questions: ['js_growth', 'dev_opportunities'], theme: 'training', horizon: 'long',
    action: 'نشر مسار وظيفي مكتوب لكل وظيفة (المتطلبات والمهارات للترقي)، وإجراء مراجعة أداء نصف سنوية تتضمن خطة تطوير فردية.',
    outcome: 'وضوح فرص الترقي وزيادة الاستقرار الوظيفي.' },
  { key: 'hours', title: 'مراجعة ساعات الدوام والمناوبات', questions: ['js_hours'], theme: 'hours', horizon: 'short',
    action: 'مراجعة جداول الدوام والمناوبات مع رؤساء الأقسام وتوزيع أوقات الذروة بعدالة، وتوضيح سياسة الإجازات والاستراحات.',
    outcome: 'تحسن الرضا عن أوقات العمل وتقليل الإرهاق.' },
  { key: 'stability', title: 'تعزيز الشعور بالاستقرار الوظيفي', questions: ['js_stability'], horizon: 'medium',
    action: 'توضيح العقود والسياسات الوظيفية مكتوبة، والتواصل المبكر حول أي تغييرات تنظيمية.',
    outcome: 'ارتفاع الشعور بالأمان الوظيفي.' },
  { key: 'teamwork', title: 'تعزيز التعاون وروح الفريق', questions: ['rel_cooperation', 'rel_help', 'rel_respect', 'rel_comm_difficulty', 'rel_team_spirit', 'ch_coordination'], theme: 'communication', horizon: 'short',
    action: 'اجتماع تنسيقي أسبوعي قصير بين الأقسام والفروع، وتحديد نقطة تواصل لكل قسم، وتنظيم نشاط جماعي دوري لتقوية العلاقات.',
    outcome: 'تقليل صعوبات التواصل وتحسن التعاون بين الزملاء والأقسام.' },
  { key: 'workload', title: 'دراسة حجم العمل وضغطه', questions: ['env_workload', 'env_stress', 'ch_workload_fit'], theme: 'workload', horizon: 'medium',
    action: 'قياس حجم المعاملات لكل موظف وفرع خلال أوقات الذروة، وإعادة توزيع المهام أو دعم الفروع الأكثر ضغطاً بموظفين مؤقتين.',
    outcome: 'انخفاض الضغط الوظيفي المتكرر وتحسن جودة الخدمة.' },
  { key: 'tools_place', title: 'تحسين مكان العمل والتجهيزات', questions: ['env_tools', 'env_place', 'env_focus'], theme: 'workplace', horizon: 'medium',
    action: 'جولة ميدانية على الفروع بقائمة فحص (التجهيزات، التكييف، الإضاءة، الهدوء) ومعالجة النواقص حسب الأولوية مع ميزانية محددة.',
    outcome: 'بيئة عمل أكثر راحة وتركيزاً.' },
  { key: 'supervision', title: 'تسريع الدعم ومعالجة المشكلات', questions: ['env_supervisor', 'env_support', 'env_problem_speed', 'mg_support', 'mg_access'], horizon: 'short',
    action: 'إنشاء قناة موحدة لتسجيل المشكلات الإدارية مع زمن استجابة محدد (مثلاً 48 ساعة)، وتخصيص وقت أسبوعي ثابت للقاء المسؤول المباشر.',
    outcome: 'معالجة أسرع للمشكلات وسهولة الوصول إلى الإدارة.' },
  { key: 'fairness', title: 'عدالة توزيع المهام', questions: ['env_fairness', 'mg_fairness'], horizon: 'short',
    action: 'اعتماد جدول توزيع مهام معلن ودوري داخل كل قسم، ومراجعته شهرياً مع الموظفين.',
    outcome: 'ارتفاع الشعور بالعدالة والاحترام.' },
  { key: 'procedures', title: 'توثيق الإجراءات والتعليمات', questions: ['env_clarity', 'env_procedures', 'mg_clarity'], theme: 'procedures', horizon: 'medium',
    action: 'إعداد دليل إجراءات مختصر لكل وظيفة (الصرافة، التحويلات، خدمة العملاء) وتحديثه عند أي تغيير، مع جلسة تعريفية للموظفين.',
    outcome: 'وضوح المهام وتقليل الأخطاء والاستفسارات المتكررة.' },
  { key: 'listening', title: 'قناة استماع وتواصل إداري منتظمة', questions: ['mg_listening', 'mg_informed', 'mg_style'], theme: 'management', horizon: 'short',
    action: 'لقاء شهري مفتوح بين الإدارة والموظفين، ونشر ملخص "ماذا سمعنا وماذا فعلنا" بعد كل استبيان، وإبلاغ الموظفين بالتغييرات قبل تطبيقها.',
    outcome: 'شعور أكبر بأن الإدارة تستمع، وثقة أعلى في التواصل الإداري.' },
  { key: 'systems', title: 'معالجة صعوبات الأنظمة التقنية', questions: ['ch_systems'], theme: 'tech', horizon: 'medium',
    action: 'حصر الأعطال والبطء في الأنظمة مع الجهة التقنية، وتحديد خطة تحسين، وتدريب قصير للموظفين على الخصائص الأكثر استخداماً.',
    outcome: 'انخفاض تعطل العمل بسبب الأنظمة وتحسن الإنتاجية.' },
  { key: 'food', title: 'تطوير خدمة التغذية', questions: ['food_quality', 'food_quantity', 'food_timing', 'food_variety'], theme: 'food', horizon: 'short',
    action: null, outcome: 'ارتفاع الرضا عن خدمة التغذية.' },
  { key: 'customers', title: 'دعم الموظفين في التعامل مع العملاء', questions: [], theme: 'customers', horizon: 'short',
    action: 'تدريب قصير على التعامل مع العملاء في أوقات الذروة والحالات الصعبة، وتنظيم الانتظار في الفروع المزدحمة.',
    outcome: 'تقليل الضغط الناتج عن التعامل مع العملاء.' },
  { key: 'security', title: 'مراجعة إجراءات الأمن والسلامة', questions: [], theme: 'security', horizon: 'short',
    action: 'مراجعة إجراءات الأمن في الفروع مع الموظفين، والتأكد من عمل الكاميرات وأنظمة الحماية، وتدريب على التعامل مع الحالات المشبوهة.',
    outcome: 'شعور أعلى بالأمان أثناء العمل.' },
];

function evaluateSufficiency(a) {
  const n = a.totals.responses;
  const rate = a.totals.participation_rate;
  if (n < 5) {
    return { level: 'insufficient', message: `عدد الإجابات (${n}) غير كافٍ لاستخلاص استنتاجات موثوقة. يُنصح بانتظار ما لا يقل عن 5 إجابات، ويفضل أن تتجاوز نسبة المشاركة 40٪.` };
  }
  if (n < 15 || rate < 40) {
    return { level: 'limited', message: `البيانات محدودة (${n} إجابة، نسبة مشاركة ${rate}٪). النتائج مؤشرات أولية وقد لا تمثل جميع الموظفين؛ تعامل معها بحذر.` };
  }
  return { level: 'adequate', message: `البيانات كافية للتحليل (${n} إجابة، نسبة مشاركة ${rate}٪).` };
}

function allQuestionStats(a) {
  const map = new Map();
  for (const s of a.sections) for (const q of s.questions) map.set(q.key, { ...q, section: s.title });
  return map;
}

function buildInsights(a) {
  const sufficiency = evaluateSufficiency(a);
  const qs = allQuestionStats(a);
  const minN = 3;
  const themeByKey = new Map(a.challenges.themes.map((t) => [t.key, t]));
  const suggestionThemes = a.suggestions.themes;

  const ratedSections = a.sections.filter((s) => s.avg != null && s.n >= minN);
  const sortedSections = [...ratedSections].sort((x, y) => y.avg - x.avg);
  const ratedQuestions = [...qs.values()].filter((q) => q.avg != null && q.n >= minN);

  // نقاط القوة والضعف (على مستوى الأسئلة، مع الأدلة)
  const strengths = ratedQuestions.filter((q) => q.avg >= 3.8).sort((x, y) => y.avg - x.avg).slice(0, 6)
    .map((q) => ({ title: q.text, section: q.section, evidence: `المتوسط ${fmt(q.avg)} من 5 (${LEVEL_WORDS(q.avg)}) بناءً على ${q.n} إجابة.`, avg: q.avg, n: q.n }));
  const weaknesses = ratedQuestions.filter((q) => q.avg < 3.0).sort((x, y) => x.avg - y.avg).slice(0, 6)
    .map((q) => ({ title: q.text, section: q.section, evidence: `المتوسط ${fmt(q.avg)} من 5 (${LEVEL_WORDS(q.avg)}) بناءً على ${q.n} إجابة${q.reverse_scored ? ' (سؤال عكسي: القيمة بعد عكس المقياس)' : ''}.`, avg: q.avg, n: q.n }));

  const topProblems = a.challenges.themes.slice(0, 6).map((t) => ({
    title: t.label, respondents: t.respondents, pct: t.pct, priority: t.priority,
    evidence: `ورد لدى ${t.pct}٪ من المشاركين (العدد: ${t.respondents}) في ${t.mentions} من الإجابات المفتوحة.`,
    examples: t.examples.slice(0, 3).map((e) => e.text),
  }));
  const catTop = [...(a.challenges.categories.items || [])].filter((i) => i.value !== 'none' && i.count > 0).sort((x, y) => y.count - x.count).slice(0, 4)
    .map((i) => ({ title: i.label, count: i.count, pct: i.pct }));
  const topSuggestions = suggestionThemes.slice(0, 6).map((t) => ({
    title: t.label, respondents: t.respondents, pct: t.pct,
    evidence: `ورد في مقترحات ${t.pct}٪ من المشاركين (العدد: ${t.respondents}).`,
    examples: t.examples.slice(0, 3).map((e) => e.text),
  }));

  // التوصيات
  const recommendations = [];
  if (sufficiency.level !== 'insufficient') {
    for (const g of GROUPS) {
      const stats = g.questions.map((k) => qs.get(k)).filter((q) => q && q.avg != null && q.n >= minN);
      const worst = stats.length ? stats.reduce((m, q) => (q.avg < m.avg ? q : m)) : null;
      const theme = g.theme ? themeByKey.get(g.theme) : null;
      const sugTheme = g.theme ? suggestionThemes.find((t) => t.key === g.theme) : null;
      const themePct = theme ? theme.pct : 0;

      let triggered = (worst && worst.avg < 3.2) || themePct >= 15;
      let action = g.action;
      const evidence = [];
      if (worst) {
        for (const q of stats.sort((x, y) => x.avg - y.avg).slice(0, 3)) {
          evidence.push(`«${q.text}»: ${fmt(q.avg)}/5 (${q.n} إجابة)`);
        }
      }
      if (theme) evidence.push(`ذُكر موضوع «${theme.label}» كمشكلة لدى ${theme.pct}٪ من المشاركين (العدد: ${theme.respondents})`);
      if (sugTheme) evidence.push(`وورد في المقترحات لدى ${sugTheme.pct}٪ من المشاركين (العدد: ${sugTheme.respondents})`);

      if (g.key === 'food') {
        const d = a.food.decision;
        const choiceN = a.food.choices.n;
        if (choiceN >= minN && d.leader) {
          evidence.unshift(`الخيار الأكثر تفضيلاً: «${d.leader.label}» بنسبة ${d.leader.pct}٪ (${d.leader.count} من ${choiceN})${d.runner_up && d.runner_up.count ? `، يليه «${d.runner_up.label}» بنسبة ${d.runner_up.pct}٪` : ''}`);
          evidence.push(`يرغب ${d.want_change_pct}٪ من المشاركين في تغيير النظام الحالي`);
          if (d.want_change_pct >= 50) triggered = true;
          const leaderIsChange = d.leader.value !== 'current';
          const decisive = d.margin_pts == null || d.margin_pts >= 10;
          if (leaderIsChange && decisive) {
            action = `دراسة تطبيق خيار «${d.leader.label}» (الأكثر تفضيلاً) من حيث التكلفة والجودة، والتواصل مع جهتين أو ثلاث جهات مزوّدة لعروض أسعار، ثم تجربته لمدة شهر قبل الاعتماد النهائي.`;
          } else if (leaderIsChange) {
            action = `الفارق بين «${d.leader.label}» و«${d.runner_up.label}» محدود (${d.margin_pts} نقطة)؛ يُقترح استطلاع قصير للمفاضلة بينهما مع عرض التكلفة التقديرية لكل خيار قبل القرار.`;
          } else {
            action = 'الاستمرار على النظام الحالي مع معالجة الملاحظات المحددة (الجودة، الكمية، التوقيت، التنوع) حسب أدنى التقييمات.';
          }
        } else if (worst) {
          action = 'معالجة أدنى جوانب خدمة التغذية تقييماً بالتنسيق مع الجهة المقدمة للوجبات.';
        }
      }

      if (!triggered || !action) continue;
      let priority = 'low';
      if ((worst && worst.avg < 2.6) || themePct >= 30) priority = 'high';
      else if ((worst && worst.avg < 3.0) || themePct >= 15 || (g.key === 'food' && a.food.decision.want_change_pct >= 60)) priority = 'medium';

      const target = worst ? Math.min(5, Math.max(3.5, Math.round((worst.avg + 0.5) * 10) / 10)) : null;
      const kpi = worst
        ? `رفع متوسط «${worst.text}» من ${fmt(worst.avg)} إلى ${target.toFixed(1)} على الأقل في الاستبيان القادم${theme ? `، وخفض نسبة من يذكرون «${theme.label}» كمشكلة عن ${theme.pct}٪` : ''}.`
        : theme ? `خفض نسبة من يذكرون «${theme.label}» كمشكلة من ${theme.pct}٪ إلى النصف في الاستبيان القادم.` : 'متابعة المؤشر في الاستبيان القادم.';

      recommendations.push({
        key: g.key,
        title: g.title,
        indicator: worst ? `${worst.text} (${worst.section})` : theme ? `تكرار موضوع «${theme.label}» في التحديات` : g.title,
        evidence,
        action,
        priority, priority_label: PRIORITY_LABEL[priority],
        horizon: g.horizon, horizon_label: HORIZON_LABEL[g.horizon],
        expected_outcome: g.outcome,
        kpi,
        severity: worst ? worst.avg : 5 - themePct / 20,
      });
    }

    // التدريب: مبني على طلب الموظفين الصريح
    const ta = a.training_areas;
    if (ta && ta.n >= minN) {
      const top = [...ta.items].filter((i) => i.count > 0 && i.value !== 'other').sort((x, y) => y.count - x.count).slice(0, 3);
      if (top.length) {
        recommendations.push({
          key: 'training',
          title: 'خطة تدريب مبنية على احتياجات الموظفين',
          indicator: 'المجالات التدريبية المطلوبة',
          evidence: top.map((i) => `«${i.label}»: ${i.pct}٪ ممن حددوا مجالات تدريبية (العدد: ${i.count})`),
          action: `إعداد خطة تدريب ربع سنوية تبدأ بـ: ${top.map((i) => i.label).join('، ')}، مع قياس أثر كل دورة.`,
          priority: top[0].pct >= 50 ? 'medium' : 'low', priority_label: PRIORITY_LABEL[top[0].pct >= 50 ? 'medium' : 'low'],
          horizon: 'medium', horizon_label: HORIZON_LABEL.medium,
          expected_outcome: 'رفع كفاءة الموظفين في المجالات التي طلبوها مباشرة.',
          kpi: 'نسبة الموظفين الذين حضروا دورة واحدة على الأقل ≥ 60٪ خلال 6 أشهر، وتحسن مؤشر «فرص التطوير» في الاستبيان القادم.',
          severity: 4,
        });
      }
    }
    recommendations.sort((x, y) => PRIORITY_RANK[x.priority] - PRIORITY_RANK[y.priority] || x.severity - y.severity);
    recommendations.forEach((r, i) => { r.id = i + 1; delete r.severity; });
  }

  const interventionAreas = recommendations.filter((r) => r.priority === 'high' || r.priority === 'medium')
    .map((r) => ({ title: r.title, indicator: r.indicator, priority_label: r.priority_label }));
  const opportunities = [];
  for (const s of sortedSections.filter((x) => x.avg >= 3.0 && x.avg < 3.6)) {
    opportunities.push({ title: `رفع محور «${s.title}» من مستوى متوسط إلى جيد`, evidence: `المتوسط الحالي ${fmt(s.avg)}/5 (${s.n} إجابة) — قريب من مستوى "جيد" ويمكن تحسينه بإجراءات بسيطة.` });
  }
  for (const t of suggestionThemes.slice(0, 3)) {
    opportunities.push({ title: `الاستفادة من مقترحات الموظفين حول «${t.label}»`, evidence: `قدّم ${t.pct}٪ من المشاركين مقترحات في هذا الموضوع.` });
  }

  // الملخص التنفيذي — جمل مبنية على الأرقام فقط
  const summary = [];
  summary.push(`بلغت نسبة المشاركة ${a.totals.participation_rate}٪ (${a.totals.participants} من أصل ${a.totals.employees} موظفاً).`);
  if (sufficiency.level === 'insufficient') {
    summary.push(sufficiency.message);
  } else {
    const sat = a.cards.satisfaction;
    if (sat && sat.avg != null) summary.push(`متوسط الرضا الوظيفي ${fmt(sat.avg)} من 5 (${LEVEL_WORDS(sat.avg)}).`);
    const dist = a.satisfaction_distribution;
    if (dist && dist.n) {
      const satisfied = dist.distribution[3] + dist.distribution[4];
      const unsatisfied = dist.distribution[0] + dist.distribution[1];
      summary.push(`في سؤال الرضا العام: ${Math.round((satisfied / dist.n) * 100)}٪ راضون أو راضون جداً، مقابل ${Math.round((unsatisfied / dist.n) * 100)}٪ غير راضين.`);
    }
    if (sortedSections.length >= 2) {
      const best = sortedSections[0];
      const worst = sortedSections[sortedSections.length - 1];
      summary.push(`أعلى المحاور تقييماً «${best.title}» (${fmt(best.avg)})، وأدناها «${worst.title}» (${fmt(worst.avg)}).`);
    }
    if (a.challenges.themes[0]) {
      const t = a.challenges.themes[0];
      summary.push(`أكثر التحديات تكراراً في الإجابات المفتوحة: «${t.label}» (${t.pct}٪ من المشاركين).`);
    }
    const d = a.food.decision;
    if (d.leader && a.food.choices.n) summary.push(`في التغذية: الخيار الأكثر تفضيلاً «${d.leader.label}» (${d.leader.pct}٪)، ويرغب ${d.want_change_pct}٪ في تغيير النظام الحالي.`);
    summary.push(`عدد الإجابات المتضمنة مقترحات: ${a.cards.suggestions}، وعدد التوصيات العملية الناتجة عن التحليل: ${recommendations.length}.`);
    if (sufficiency.level === 'limited') summary.push(sufficiency.message);
  }

  const plan = { short: [], medium: [], long: [] };
  for (const r of recommendations) plan[r.horizon].push({ id: r.id, title: r.title, priority_label: r.priority_label });

  return {
    source: 'rules',
    generated_at: new Date().toISOString(),
    response_count: a.totals.responses,
    data_sufficiency: { ...sufficiency, responses: a.totals.responses, participation_rate: a.totals.participation_rate },
    executive_summary: summary,
    strengths,
    weaknesses,
    top_problems: topProblems,
    problem_categories: catTop,
    top_suggestions: topSuggestions,
    intervention_areas: interventionAreas,
    opportunities,
    recommendations,
    plan,
    method_note: 'التحليل آلي ومحلي: يعتمد على متوسطات التقييم (مع عكس الأسئلة السلبية)، وتكرار الموضوعات في الإجابات المفتوحة بقاموس كلمات مفتاحية عربية. يُنصح بمراجعة الأمثلة النصية قبل اتخاذ القرار.',
  };
}

module.exports = { buildInsights, evaluateSufficiency, PRIORITY_LABEL, HORIZON_LABEL };
