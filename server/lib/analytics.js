'use strict';
const { loadStructure, getSettings, parseJSON } = require('../db');
const { SCALES } = require('../db/surveyTemplate');
const { analyzeThemes, isMeaningful } = require('./textThemes');

const round = (x, d = 2) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const pct = (part, whole) => (whole ? round((part / whole) * 100, 1) : 0);
const toPercentScore = (avg) => (avg == null ? null : round(((avg - 1) / 4) * 100, 1));

/** Loads survey, structure and every response with decoded answers (in memory — sized for a company's staff). */
async function loadDataset(db, surveyId) {
  const survey = (await db.prepare('SELECT * FROM surveys WHERE id = ?').get(surveyId));
  if (!survey) return null;
  const sections = (await loadStructure(db, surveyId));
  const questions = sections.flatMap((s) => s.questions);
  const qById = new Map(questions.map((q) => [q.id, q]));
  const qByKey = new Map(questions.map((q) => [q.key, q]));

  const responses = (await db.prepare(`
      SELECT r.*, e.full_name AS employee_name, e.employee_number, d.name AS department_name
      FROM survey_responses r
      LEFT JOIN employees e ON e.id = r.employee_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE r.survey_id = ? ORDER BY r.submitted_at DESC, r.id DESC`).all(surveyId));
  const byId = new Map(responses.map((r) => [r.id, { ...r, answers: {} }]));
  const answers = (await db.prepare(`
      SELECT a.response_id, a.question_id, a.value_number, a.value_text, a.value_json
      FROM response_answers a JOIN survey_responses r ON r.id = a.response_id
      WHERE r.survey_id = ?`).all(surveyId));
  for (const a of answers) {
    const q = qById.get(a.question_id);
    const r = byId.get(a.response_id);
    if (!q || !r) continue;
    r.answers[q.key] = decodeAnswer(q, a);
  }
  const settings = (await getSettings(db, surveyId));
  const employees = (await db.prepare(`SELECT e.id, e.full_name, e.department_id, d.name AS department_name
                                FROM employees e LEFT JOIN departments d ON d.id = e.department_id`).all());
  const empById = new Map(employees.map((e) => [e.id, e]));
  const departments = (await db.prepare('SELECT * FROM departments ORDER BY kind, name').all());
  return { survey, sections, questions, qByKey, responses: [...byId.values()], settings, empById, departments };
}

function decodeAnswer(q, a) {
  if (a.value_json != null) return parseJSON(a.value_json);
  if (q.type === 'rating' || (q.type === 'profile' && q.settings.field === 'department')) return a.value_number;
  if (q.type === 'employee') return a.value_number != null ? a.value_number : a.value_text;
  return a.value_text;
}

/** Rating value oriented so that higher is always better (reverse-scored questions flipped). */
function scored(q, v) {
  if (typeof v !== 'number') return null;
  return q.reverse_scored ? 6 - v : v;
}

function questionStats(q, responses) {
  const dist = [0, 0, 0, 0, 0];
  const vals = [];
  for (const r of responses) {
    const v = r.answers[q.key];
    if (typeof v === 'number' && v >= 1 && v <= 5) {
      dist[v - 1]++;
      vals.push(scored(q, v));
    }
  }
  return {
    key: q.key, text: q.text, scale: q.scale, reverse_scored: q.reverse_scored,
    labels: SCALES[q.scale] || SCALES.satisfaction,
    n: vals.length, avg: round(mean(vals)), score_pct: toPercentScore(mean(vals)), distribution: dist,
  };
}

/** Section index: mean of each respondent's mean across the section's rating questions. */
function sectionIndex(section, responses) {
  const ratingQs = section.questions.filter((q) => q.type === 'rating');
  if (!ratingQs.length) return null;
  const perRespondent = [];
  for (const r of responses) {
    const vals = ratingQs.map((q) => scored(q, r.answers[q.key])).filter((x) => x != null);
    if (vals.length) perRespondent.push(mean(vals));
  }
  return { avg: round(mean(perRespondent)), n: perRespondent.length, score_pct: toPercentScore(mean(perRespondent)) };
}

function respondentSectionAvg(section, r) {
  if (!section) return null;
  const vals = section.questions.filter((q) => q.type === 'rating').map((q) => scored(q, r.answers[q.key])).filter((x) => x != null);
  return vals.length ? round(mean(vals)) : null;
}

function optionCounts(q, responses) {
  if (!q) return { question: null, n: 0, items: [] };
  const counts = new Map(q.options.map((o) => [o.value, 0]));
  let n = 0;
  for (const r of responses) {
    const v = r.answers[q.key];
    if (v == null) continue;
    n++;
    for (const x of Array.isArray(v) ? v : [v]) counts.set(x, (counts.get(x) || 0) + 1);
  }
  return {
    question: { key: q.key, text: q.text, type: q.type },
    n,
    items: q.options.map((o) => ({ value: o.value, label: o.label, count: counts.get(o.value) || 0, pct: pct(counts.get(o.value) || 0, n) })),
  };
}

function textItems(ds, predicate) {
  const items = [];
  for (const q of ds.questions) {
    if (!(q.type === 'text' || q.type === 'textarea') || !predicate(q)) continue;
    for (const r of ds.responses) {
      const t = r.answers[q.key];
      if (typeof t === 'string' && t.trim()) items.push({ text: t, responseId: r.id, questionKey: q.key, questionText: q.text, sectionKey: q.section_key });
    }
  }
  return items;
}

function nominationAnalysis(ds) {
  const participants = ds.responses.length;
  const nomQs = ds.questions.filter((q) => q.type === 'employee');
  return nomQs.map((q) => {
    const reasonQ = ds.questions.find((x) => x.settings.analytics === 'nomination_reason' && x.settings.for === q.key);
    const tally = new Map();
    let preferNot = 0;
    let unanswered = 0;
    let excludedDeleted = 0;
    for (const r of ds.responses) {
      const v = r.answers[q.key];
      if (v == null) { unanswered++; continue; }
      if (v === 'none') { preferNot++; continue; }
      // لا يُعتمد ترشيح لموظف محذوف
      if (!ds.empById.has(Number(v))) { excludedDeleted++; continue; }
      if (!tally.has(v)) tally.set(v, { count: 0, reasons: [] });
      const t = tally.get(v);
      t.count++;
      const reason = reasonQ ? r.answers[reasonQ.key] : null;
      if (typeof reason === 'string' && reason.trim()) t.reasons.push(reason);
    }
    const totalNominations = [...tally.values()].reduce((a, b) => a + b.count, 0);
    const ranking = [...tally.entries()]
      .map(([id, t]) => {
        const e = ds.empById.get(Number(id));
        return {
          employee_id: Number(id), name: e.full_name, department: e.department_name,
          count: t.count, pct_of_participants: pct(t.count, participants), pct_of_nominations: pct(t.count, totalNominations),
          reasons: t.reasons,
        };
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));
    let rank = 0; let prev = null;
    ranking.forEach((x, i) => { if (x.count !== prev) { rank = i + 1; prev = x.count; } x.rank = rank; });
    return {
      key: q.key, text: q.text, label: q.settings.nomination_label || q.text,
      participants, total_nominations: totalNominations, prefer_not: preferNot, unanswered, excluded_deleted: excludedDeleted, ranking,
    };
  });
}

function foodAnalysis(ds) {
  const choiceQ = ds.questions.find((q) => q.settings.analytics === 'food_choice');
  const choices = optionCounts(choiceQ, ds.responses);
  const ratingQs = ds.questions.filter((q) => q.settings.analytics === 'food_rating');
  const ratings = ratingQs.map((q) => questionStats(q, ds.responses));
  const perRespondent = [];
  for (const r of ds.responses) {
    const v = ratingQs.map((q) => scored(q, r.answers[q.key])).filter((x) => x != null);
    if (v.length) perRespondent.push(mean(v));
  }
  const noteQs = ds.questions.filter((q) => q.settings.analytics === 'food_note');
  const labelOf = new Map((choiceQ?.options || []).map((o) => [o.value, o.label]));
  const notes = [];
  for (const r of ds.responses) {
    for (const q of noteQs) {
      const t = r.answers[q.key];
      if (typeof t === 'string' && isMeaningful(t)) {
        notes.push({ text: t, question: q.text, question_key: q.key, choice: choiceQ ? r.answers[choiceQ.key] || null : null, choice_label: choiceQ ? labelOf.get(r.answers[choiceQ.key]) || null : null });
      }
    }
  }
  // متوسط الرضا عن الجودة بحسب الخيار المفضّل — يوضح لماذا يفضّل الموظفون التغيير
  const qualityQ = ds.questions.find((q) => q.key === 'food_quality') || ratingQs[0];
  const byChoice = (choiceQ?.options || []).map((o) => {
    const group = ds.responses.filter((r) => r.answers[choiceQ.key] === o.value);
    const vals = qualityQ ? group.map((r) => scored(qualityQ, r.answers[qualityQ.key])).filter((x) => x != null) : [];
    return { value: o.value, label: o.label, n: group.length, quality_avg: round(mean(vals)) };
  });
  const mealsQ = ds.questions.find((q) => q.key === 'food_meals_count');
  const sorted = [...choices.items].sort((a, b) => b.count - a.count);
  const leader = sorted[0] && sorted[0].count > 0 ? sorted[0] : null;
  const runnerUp = sorted[1] || null;
  const changeCount = choices.items.filter((i) => i.value !== 'current').reduce((a, b) => a + b.count, 0);
  return {
    choices,
    ratings,
    avg: round(mean(perRespondent)), n: perRespondent.length, score_pct: toPercentScore(mean(perRespondent)),
    notes,
    by_choice: byChoice,
    meals_count: optionCounts(mealsQ, ds.responses),
    decision: {
      leader, runner_up: runnerUp,
      margin_pts: leader && runnerUp ? round(leader.pct - runnerUp.pct, 1) : null,
      want_change_count: changeCount, want_change_pct: pct(changeCount, choices.n),
      keep_current_pct: choices.items.find((i) => i.value === 'current')?.pct ?? 0,
    },
  };
}

function priorityFor(theme, ratingAvg) {
  if (theme.pct >= 30 || (theme.pct >= 15 && ratingAvg != null && ratingAvg < 3)) return 'high';
  if (theme.pct >= 10 || (ratingAvg != null && ratingAvg < 2.75)) return 'medium';
  return 'low';
}

function challengeAnalysis(ds) {
  const total = ds.responses.length;
  const problemItems = textItems(ds, (q) => q.settings.category === 'problem');
  const { themes, meaningful, unclassified } = analyzeThemes(problemItems, total);
  const sectionTitle = new Map(ds.sections.map((s) => [s.key, s.title]));
  const enriched = themes.map((t) => {
    const ratingStats = t.rating_keys.map((k) => ds.qByKey.get(k)).filter(Boolean).map((q) => questionStats(q, ds.responses));
    const ratingAvg = mean(ratingStats.filter((s) => s.avg != null).map((s) => s.avg));
    return {
      ...t,
      linked_section_title: sectionTitle.get(t.linked_section) || t.linked_section,
      related_ratings: ratingStats.map((s) => ({ key: s.key, text: s.text, avg: s.avg, n: s.n })),
      related_rating_avg: round(ratingAvg),
      priority: priorityFor(t, ratingAvg),
    };
  });
  const catQ = ds.questions.find((q) => q.settings.analytics === 'problem_categories');
  return {
    respondents: total,
    text_answers: meaningful,
    unclassified,
    themes: enriched,
    categories: optionCounts(catQ, ds.responses),
  };
}

function suggestionAnalysis(ds) {
  const items = textItems(ds, (q) => q.settings.category === 'suggestion');
  const meaningfulItems = items.filter((i) => isMeaningful(i.text));
  const { themes, unclassified } = analyzeThemes(meaningfulItems, ds.responses.length);
  return { count: meaningfulItems.length, themes, unclassified, items: meaningfulItems };
}

function departmentBreakdown(ds) {
  const minGroup = Math.max(1, Number(ds.settings.min_group_size) || 3);
  const satSection = ds.sections.find((s) => s.key === 'satisfaction');
  const envSection = ds.sections.find((s) => s.key === 'environment');
  return ds.departments.map((d) => {
    const group = ds.responses.filter((r) => r.department_id === d.id);
    const hidden = group.length > 0 && group.length < minGroup;
    return {
      id: d.id, name: d.name, kind: d.kind, n: group.length, hidden,
      satisfaction_avg: hidden || !satSection ? null : sectionIndex(satSection, group)?.avg ?? null,
      environment_avg: hidden || !envSection ? null : sectionIndex(envSection, group)?.avg ?? null,
    };
  }).filter((d) => d.n > 0);
}

async function computeAnalytics(db, surveyId) {
  const ds = (await loadDataset(db, surveyId));
  if (!ds) return null;
  const responses = ds.responses;
  const totalEmployees = (await db.prepare('SELECT COUNT(*) c FROM employees WHERE is_active = 1').get()).c;
  const participants = (await db.prepare('SELECT COUNT(*) c FROM survey_participations WHERE survey_id = ?').get(surveyId)).c;

  const sections = ds.sections.map((s) => {
    const idx = sectionIndex(s, responses);
    return {
      key: s.key, title: s.title, icon: s.icon,
      avg: idx?.avg ?? null, n: idx?.n ?? 0, score_pct: idx?.score_pct ?? null,
      questions: s.questions.filter((q) => q.type === 'rating').map((q) => questionStats(q, responses)),
    };
  });
  const sec = (k) => sections.find((s) => s.key === k);
  const overallQ = ds.qByKey.get('js_overall');
  const food = foodAnalysis(ds);
  const challenges = challengeAnalysis(ds);
  const suggestions = suggestionAnalysis(ds);
  const problemTextCount = textItems(ds, (q) => q.settings.category === 'problem').filter((i) => isMeaningful(i.text)).length;
  const categorySelections = challenges.categories.items.filter((i) => i.value !== 'none').reduce((a, b) => a + b.count, 0);

  const byDay = new Map();
  for (const r of responses) {
    const day = String(r.submitted_at).slice(0, 10);
    byDay.set(day, (byDay.get(day) || 0) + 1);
  }

  return {
    survey: { id: ds.survey.id, title: ds.survey.title, status: ds.survey.status, version: ds.survey.version, identity_mode: ds.survey.identity_mode, starts_at: ds.survey.starts_at, ends_at: ds.survey.ends_at },
    generated_at: new Date().toISOString(),
    totals: {
      employees: totalEmployees,
      participants,
      responses: responses.length,
      participation_rate: pct(participants, totalEmployees),
    },
    cards: {
      satisfaction: sec('satisfaction') ? { avg: sec('satisfaction').avg, score_pct: sec('satisfaction').score_pct, n: sec('satisfaction').n } : null,
      environment: sec('environment') ? { avg: sec('environment').avg, score_pct: sec('environment').score_pct, n: sec('environment').n } : null,
      relations: sec('relations') ? { avg: sec('relations').avg, score_pct: sec('relations').score_pct, n: sec('relations').n } : null,
      food: { avg: food.avg, score_pct: food.score_pct, n: food.n },
      suggestions: suggestions.count,
      problems: problemTextCount + categorySelections,
      problems_detail: { text_answers: problemTextCount, category_selections: categorySelections },
    },
    sections,
    satisfaction_distribution: overallQ ? questionStats(overallQ, responses) : null,
    relations: sec('relations') ? sec('relations').questions : [],
    environment: sec('environment') ? sec('environment').questions : [],
    food,
    challenges,
    suggestions: { count: suggestions.count, themes: suggestions.themes, unclassified: suggestions.unclassified },
    training_areas: optionCounts(ds.questions.find((q) => q.settings.analytics === 'training_areas'), responses),
    nominations: nominationAnalysis(ds),
    departments: departmentBreakdown(ds),
    min_group_size: Number(ds.settings.min_group_size) || 3,
    timeline: [...byDay.entries()].sort().map(([day, count]) => ({ day, count })),
  };
}

// ───────────── قائمة الإجابات والتفاصيل ─────────────
async function listResponses(db, surveyId, filters = {}, { canSeeIdentity }) {
  const ds = (await loadDataset(db, surveyId));
  if (!ds) return null;
  const envSection = ds.sections.find((s) => s.key === 'environment');
  const foodQ = ds.questions.find((q) => q.settings.analytics === 'food_choice');
  const foodLabel = new Map((foodQ?.options || []).map((o) => [o.value, o.label]));
  let rows = ds.responses;

  const showIdentity = canSeeIdentity && ds.survey.identity_mode === 'confidential';
  if (filters.q) {
    const term = String(filters.q).trim().toLowerCase();
    rows = rows.filter((r) => r.public_id.toLowerCase().includes(term) ||
      (showIdentity && ((r.employee_name || '').toLowerCase().includes(term) || (r.employee_number || '').toLowerCase().includes(term))));
  }
  if (filters.department) rows = rows.filter((r) => String(r.department_id) === String(filters.department));
  if (filters.satisfaction) {
    const f = String(filters.satisfaction);
    rows = rows.filter((r) => {
      const v = r.answers.js_overall;
      if (/^[1-5]$/.test(f)) return v === Number(f);
      if (f === 'low') return v != null && v <= 2;
      if (f === 'mid') return v === 3;
      if (f === 'high') return v != null && v >= 4;
      return true;
    });
  }
  if (filters.from) rows = rows.filter((r) => r.submitted_at.slice(0, 10) >= filters.from);
  if (filters.to) rows = rows.filter((r) => r.submitted_at.slice(0, 10) <= filters.to);
  if (filters.status) rows = rows.filter((r) => r.review_status === filters.status);
  if (filters.qkey && filters.qvalue != null && filters.qvalue !== '') {
    const q = ds.qByKey.get(filters.qkey);
    if (q) {
      rows = rows.filter((r) => {
        const v = r.answers[q.key];
        if (Array.isArray(v)) return v.includes(filters.qvalue);
        return String(v) === String(filters.qvalue);
      });
    }
  }
  if (filters.theme) {
    const { detectThemes } = require('./textThemes');
    const textQs = ds.questions.filter((q) => q.type === 'text' || q.type === 'textarea');
    rows = rows.filter((r) => textQs.some((q) => typeof r.answers[q.key] === 'string' && detectThemes(r.answers[q.key]).includes(filters.theme)));
  }

  const total = rows.length;
  const pageSize = Math.min(200, Math.max(5, Number(filters.page_size) || 25));
  const page = Math.max(1, Number(filters.page) || 1);
  const items = rows.slice((page - 1) * pageSize, page * pageSize).map((r) => ({
    id: r.id,
    public_id: r.public_id,
    display_name: showIdentity && r.employee_name ? r.employee_name : `مشارك ${r.public_id.slice(0, 6).toUpperCase()}`,
    employee_number: showIdentity ? r.employee_number : null,
    identity_visible: !!(showIdentity && r.employee_name),
    department: r.department_name,
    department_id: r.department_id,
    submitted_at: r.submitted_at,
    overall: r.answers.js_overall ?? null,
    environment_avg: respondentSectionAvg(envSection, r),
    food_choice: r.answers[foodQ?.key] ? foodLabel.get(r.answers[foodQ.key]) : null,
    review_status: r.review_status,
  }));
  return { total, page, page_size: pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), items, identity_mode: ds.survey.identity_mode, identity_visible: showIdentity };
}

function formatAnswer(q, v, ds) {
  if (v == null) return null;
  switch (q.type) {
    case 'rating': {
      const labels = SCALES[q.scale] || SCALES.satisfaction;
      return { display: `${v} — ${labels[v - 1]}`, value: v };
    }
    case 'single': return { display: q.options.find((o) => o.value === v)?.label || v, value: v };
    case 'multi': return { display: (v || []).map((x) => q.options.find((o) => o.value === x)?.label || x).join('، '), value: v, list: (v || []).map((x) => q.options.find((o) => o.value === x)?.label || x) };
    case 'employee': {
      if (v === 'none') return { display: 'أفضّل عدم الإجابة', value: v };
      const e = ds.empById.get(Number(v));
      return { display: e ? e.full_name : 'موظف محذوف', value: v };
    }
    case 'profile':
      if (q.settings.field === 'department') return { display: ds.departments.find((d) => d.id === Number(v))?.name || '—', value: v };
      return { display: String(v), value: v };
    default: return { display: String(v), value: v, long: q.type === 'textarea' };
  }
}

async function responseDetail(db, responseId, { canSeeIdentity }) {
  const row = (await db.prepare('SELECT survey_id FROM survey_responses WHERE id = ?').get(responseId));
  if (!row) return null;
  const ds = (await loadDataset(db, row.survey_id));
  const r = ds.responses.find((x) => x.id === Number(responseId));
  const showIdentity = canSeeIdentity && ds.survey.identity_mode === 'confidential';
  const sections = ds.sections.map((s) => {
    const idx = respondentSectionAvg(s, r);
    return {
      key: s.key, title: s.title, icon: s.icon, avg: idx,
      answers: s.questions.map((q) => ({ key: q.key, text: q.text, type: q.type, answer: formatAnswer(q, r.answers[q.key], ds) }))
        .filter((a) => a.answer != null),
    };
  });
  return {
    id: r.id, public_id: r.public_id, survey_id: r.survey_id,
    display_name: showIdentity && r.employee_name ? r.employee_name : `مشارك ${r.public_id.slice(0, 6).toUpperCase()}`,
    employee_number: showIdentity ? r.employee_number : null,
    identity_visible: !!(showIdentity && r.employee_name),
    department: r.department_name, job_title: showIdentity ? r.job_title : null, tenure: r.tenure,
    submitted_at: r.submitted_at, review_status: r.review_status, review_note: r.review_note,
    sections,
  };
}

module.exports = { computeAnalytics, listResponses, responseDetail, loadDataset, questionStats, sectionIndex, scored, round, mean, pct };
