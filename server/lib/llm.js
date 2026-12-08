'use strict';
/**
 * تحليل اختياري عبر Claude (Anthropic API).
 * لا يعمل إلا إذا:
 *   1) تم ضبط مفتاح ANTHROPIC_API_KEY على الخادم، و
 *   2) فعّل مالك النظام الخيار من الإعدادات (موافقة إدارية مسجلة في سجل العمليات).
 * البيانات المرسلة: إحصائيات مجمّعة + نصوص الإجابات المفتوحة بعد حذف أسماء الموظفين.
 * لا تُرسل أسماء المشاركين أو أرقامهم الوظيفية أو أقسامهم أو ترشيحات الزملاء.
 */
const { z } = require('zod');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';

const Item = z.object({ title: z.string(), evidence: z.string() });
const Rec = z.object({
  title: z.string(), indicator: z.string(), evidence: z.array(z.string()), action: z.string(),
  priority: z.enum(['high', 'medium', 'low']), horizon: z.enum(['short', 'medium', 'long']),
  expected_outcome: z.string(), kpi: z.string(),
});
const Output = z.object({
  executive_summary: z.array(z.string()),
  strengths: z.array(Item), weaknesses: z.array(Item),
  top_problems: z.array(Item), top_suggestions: z.array(Item),
  intervention_areas: z.array(Item), opportunities: z.array(Item),
  recommendations: z.array(Rec),
  data_limitations: z.array(z.string()),
});

const itemSchema = { type: 'object', additionalProperties: false, required: ['title', 'evidence'], properties: { title: { type: 'string' }, evidence: { type: 'string' } } };
const JSON_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['executive_summary', 'strengths', 'weaknesses', 'top_problems', 'top_suggestions', 'intervention_areas', 'opportunities', 'recommendations', 'data_limitations'],
  properties: {
    executive_summary: { type: 'array', items: { type: 'string' } },
    strengths: { type: 'array', items: itemSchema },
    weaknesses: { type: 'array', items: itemSchema },
    top_problems: { type: 'array', items: itemSchema },
    top_suggestions: { type: 'array', items: itemSchema },
    intervention_areas: { type: 'array', items: itemSchema },
    opportunities: { type: 'array', items: itemSchema },
    recommendations: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'indicator', 'evidence', 'action', 'priority', 'horizon', 'expected_outcome', 'kpi'],
        properties: {
          title: { type: 'string' }, indicator: { type: 'string' },
          evidence: { type: 'array', items: { type: 'string' } },
          action: { type: 'string' },
          priority: { type: 'string', enum: ['high', 'medium', 'low'] },
          horizon: { type: 'string', enum: ['short', 'medium', 'long'] },
          expected_outcome: { type: 'string' }, kpi: { type: 'string' },
        },
      },
    },
    data_limitations: { type: 'array', items: { type: 'string' } },
  },
};

const SYSTEM = `أنت محلل موارد بشرية تساعد إدارة شركة صرافة وتحويلات على فهم نتائج استبيان رضا الموظفين.
قواعد ملزمة:
- اعتمد فقط على البيانات المرفقة. لا تخترع أرقاماً أو موضوعات أو استنتاجات غير مدعومة بها.
- كل نقطة قوة أو ضعف أو توصية يجب أن تذكر الدليل الرقمي أو مضمون الإجابات المرتبطة بها.
- إذا كانت البيانات غير كافية لاستنتاج ما، فاذكر ذلك في data_limitations ولا تُصدر الاستنتاج.
- لا تحاول استنتاج هوية أي موظف من النصوص.
- اكتب بالعربية الفصحى المهنية المختصرة.
- رتّب التوصيات حسب الأولوية، واجعل كل إجراء عملياً وقابلاً للتنفيذ وطريقة قياسه واضحة.`;

function isConfigured() {
  return !!process.env.ANTHROPIC_API_KEY;
}

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Replaces employee names (full names and distinctive first names) with a neutral placeholder. */
function redactNames(text, names) {
  let out = String(text);
  for (const n of names) {
    if (!n || n.length < 3) continue;
    out = out.replace(new RegExp(escapeRegExp(n), 'g'), '[زميل]');
  }
  return out;
}

function buildPayload(analytics, ruleInsights, textItems, employeeNames) {
  const names = [...new Set(employeeNames.flatMap((full) => [full, ...full.split(/\s+/).filter((p) => p.length >= 4)]))]
    .sort((a, b) => b.length - a.length);
  const a = analytics;
  return {
    totals: a.totals,
    sections: a.sections.map((s) => ({ title: s.title, avg: s.avg, n: s.n, questions: s.questions.map((q) => ({ text: q.text, avg: q.avg, n: q.n, distribution_1_to_5: q.distribution, reverse_scored: q.reverse_scored })) })),
    food: { choices: a.food.choices.items, ratings_avg: a.food.avg, by_choice: a.food.by_choice, meals_count: a.food.meals_count.items },
    problem_categories: a.challenges.categories.items,
    problem_themes: a.challenges.themes.map((t) => ({ label: t.label, respondents: t.respondents, pct: t.pct })),
    suggestion_themes: a.suggestions.themes.map((t) => ({ label: t.label, respondents: t.respondents, pct: t.pct })),
    training_areas: a.training_areas.items,
    rule_based_recommendations: ruleInsights.recommendations.map((r) => ({ title: r.title, evidence: r.evidence, priority: r.priority })),
    open_text_answers: textItems.slice(0, 400).map((t) => ({ question: t.questionText, answer: redactNames(t.text, names).slice(0, 800) })),
  };
}

async function generateLLMInsights({ analytics, ruleInsights, textItems, employeeNames }) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic();
  const payload = buildPayload(analytics, ruleInsights, textItems, employeeNames);
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high', format: { type: 'json_schema', schema: JSON_SCHEMA } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: `هذه نتائج الاستبيان (مجمّعة ومجهّلة) بصيغة JSON. حلّلها وأعد النتيجة وفق المخطط المطلوب.\n\n${JSON.stringify(payload)}`,
    }],
  });
  if (response.stop_reason === 'refusal') {
    throw Object.assign(new Error('رفضت خدمة الذكاء الاصطناعي معالجة الطلب'), { status: 502 });
  }
  if (response.stop_reason === 'max_tokens') {
    throw Object.assign(new Error('انقطعت استجابة خدمة الذكاء الاصطناعي قبل اكتمالها'), { status: 502 });
  }
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try {
    parsed = Output.parse(JSON.parse(text));
  } catch {
    throw Object.assign(new Error('تعذّر قراءة استجابة خدمة الذكاء الاصطناعي'), { status: 502 });
  }
  const PRIORITY_LABEL = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };
  const HORIZON_LABEL = { short: 'قصير المدى (خلال شهر)', medium: 'متوسط المدى (1–3 أشهر)', long: 'طويل المدى (3–12 شهراً)' };
  const recommendations = parsed.recommendations.map((r, i) => ({ ...r, id: i + 1, priority_label: PRIORITY_LABEL[r.priority], horizon_label: HORIZON_LABEL[r.horizon] }));
  const plan = { short: [], medium: [], long: [] };
  for (const r of recommendations) plan[r.horizon].push({ id: r.id, title: r.title, priority_label: r.priority_label });
  return {
    source: 'llm',
    model: response.model,
    generated_at: new Date().toISOString(),
    response_count: analytics.totals.responses,
    data_sufficiency: ruleInsights.data_sufficiency,
    executive_summary: parsed.executive_summary,
    strengths: parsed.strengths,
    weaknesses: parsed.weaknesses,
    top_problems: parsed.top_problems,
    top_suggestions: parsed.top_suggestions,
    intervention_areas: parsed.intervention_areas,
    opportunities: parsed.opportunities,
    recommendations,
    plan,
    data_limitations: parsed.data_limitations,
    method_note: 'تحليل مولّد بالذكاء الاصطناعي من بيانات مجمّعة ومجهّلة (دون أسماء أو أقسام أو ترشيحات). راجعه مع التحليل المحلي قبل اعتماد أي قرار.',
  };
}

module.exports = { isConfigured, generateLLMInsights, redactNames, buildPayload, MODEL };
