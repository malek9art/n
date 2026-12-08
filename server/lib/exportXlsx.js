'use strict';
const ExcelJS = require('exceljs');
const { loadDataset, scored } = require('./analytics');
const { SCALES } = require('../db/surveyTemplate');

const NAVY = 'FF082D59';
const TURQ = 'FF079BB5';
const ICE = 'FFD9EFF8';

function styleHeader(row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Arial' };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
  row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  row.height = 28;
}

function sheet(wb, name, columns) {
  const ws = wb.addWorksheet(name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = columns;
  styleHeader(ws.getRow(1));
  return ws;
}

function zebra(ws) {
  ws.eachRow((row, i) => {
    if (i > 1 && i % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4FAFD' } };
    if (i > 1) row.alignment = { vertical: 'top', wrapText: true };
  });
}

function answerToCell(q, v, ds) {
  if (v == null) return '';
  switch (q.type) {
    case 'rating': return v;
    case 'single': return q.options.find((o) => o.value === v)?.label || v;
    case 'multi': return (v || []).map((x) => q.options.find((o) => o.value === x)?.label || x).join('، ');
    case 'employee': return v === 'none' ? 'أفضّل عدم الإجابة' : (ds.empById.get(Number(v))?.full_name || '');
    case 'profile': return q.settings.field === 'department' ? (ds.departments.find((d) => d.id === Number(v))?.name || '') : v;
    default: return String(v);
  }
}

async function buildWorkbook(db, surveyId, analytics, insights, { canSeeIdentity }) {
  const ds = (await loadDataset(db, surveyId));
  const showIdentity = canSeeIdentity && ds.survey.identity_mode === 'confidential';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'نظام استبيان الموظفين — أبو حذيفة للصرافة والتحويلات';
  wb.created = new Date();

  // 1) الملخص
  const s = sheet(wb, 'الملخص', [{ header: 'المؤشر', key: 'k', width: 46 }, { header: 'القيمة', key: 'v', width: 30 }]);
  const a = analytics;
  const rows = [
    ['الاستبيان', `${ds.survey.title} (النسخة ${ds.survey.version})`],
    ['تاريخ التصدير', new Date().toLocaleString('ar')],
    ['إجمالي الموظفين النشطين', a.totals.employees],
    ['عدد المشاركين', a.totals.participants],
    ['نسبة المشاركة ٪', a.totals.participation_rate],
    ['متوسط الرضا الوظيفي (من 5)', a.cards.satisfaction?.avg ?? '—'],
    ['متوسط تقييم بيئة العمل (من 5)', a.cards.environment?.avg ?? '—'],
    ['متوسط العلاقات والتعاون (من 5)', a.cards.relations?.avg ?? '—'],
    ['مستوى الرضا عن التغذية (من 5)', a.cards.food?.avg ?? '—'],
    ['عدد المقترحات الواردة', a.cards.suggestions],
    ['عدد المشكلات والتحديات المسجلة', a.cards.problems],
  ];
  rows.forEach((r) => s.addRow({ k: r[0], v: r[1] }));
  s.addRow({});
  const h = s.addRow({ k: 'المحور', v: 'المتوسط (من 5)' });
  h.font = { bold: true, color: { argb: NAVY } };
  h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ICE } };
  a.sections.filter((x) => x.avg != null).forEach((x) => s.addRow({ k: x.title, v: x.avg }));

  // 2) الإجابات التفصيلية
  const qs = ds.questions;
  const cols = [
    { header: 'المعرف', key: 'pid', width: 14 },
    ...(showIdentity ? [{ header: 'الاسم', key: 'name', width: 24 }, { header: 'الرقم الوظيفي', key: 'num', width: 14 }] : []),
    { header: 'القسم/الفرع', key: 'dept', width: 18 },
    { header: 'تاريخ المشاركة', key: 'date', width: 20 },
    { header: 'حالة المراجعة', key: 'status', width: 14 },
    ...qs.map((q) => ({ header: q.text, key: `q_${q.id}`, width: q.type === 'textarea' ? 50 : q.type === 'rating' ? 12 : 24 })),
  ];
  const ws = sheet(wb, 'الإجابات', cols);
  ws.getRow(1).height = 60;
  const statusLabel = { new: 'جديدة', reviewed: 'تمت المراجعة', follow_up: 'تحتاج متابعة' };
  for (const r of ds.responses) {
    const row = {
      pid: r.public_id.slice(0, 8).toUpperCase(),
      dept: r.department_name || '', date: r.submitted_at.replace('T', ' ').slice(0, 16),
      status: statusLabel[r.review_status] || r.review_status,
    };
    if (showIdentity) { row.name = r.employee_name || ''; row.num = r.employee_number || ''; }
    for (const q of qs) row[`q_${q.id}`] = answerToCell(q, r.answers[q.key], ds);
    ws.addRow(row);
  }
  zebra(ws);

  // 3) التقييمات حسب السؤال
  const qsSheet = sheet(wb, 'التقييمات', [
    { header: 'المحور', key: 'sec', width: 26 }, { header: 'السؤال', key: 'q', width: 60 },
    { header: 'عدد الإجابات', key: 'n', width: 12 }, { header: 'المتوسط', key: 'avg', width: 10 },
    { header: '1', key: 'd1', width: 8 }, { header: '2', key: 'd2', width: 8 }, { header: '3', key: 'd3', width: 8 },
    { header: '4', key: 'd4', width: 8 }, { header: '5', key: 'd5', width: 8 }, { header: 'سؤال عكسي', key: 'rev', width: 10 },
  ]);
  for (const sec of a.sections) for (const q of sec.questions) {
    qsSheet.addRow({ sec: sec.title, q: q.text, n: q.n, avg: q.avg, d1: q.distribution[0], d2: q.distribution[1], d3: q.distribution[2], d4: q.distribution[3], d5: q.distribution[4], rev: q.reverse_scored ? 'نعم' : '' });
  }
  zebra(qsSheet);

  // 4) التغذية
  const fs = sheet(wb, 'التغذية', [{ header: 'الخيار', key: 'l', width: 40 }, { header: 'العدد', key: 'c', width: 10 }, { header: 'النسبة ٪', key: 'p', width: 10 }, { header: 'متوسط الرضا عن الجودة لدى مؤيديه', key: 'qa', width: 30 }]);
  for (const i of a.food.choices.items) {
    const bc = a.food.by_choice.find((b) => b.value === i.value);
    fs.addRow({ l: i.label, c: i.count, p: i.pct, qa: bc?.quality_avg ?? '' });
  }
  fs.addRow({});
  a.food.ratings.forEach((r) => fs.addRow({ l: r.text, c: r.n, p: '', qa: r.avg }));
  fs.addRow({});
  const nh = fs.addRow({ l: 'ملاحظات التغذية', c: '', p: '', qa: 'الخيار المفضّل' });
  nh.font = { bold: true, color: { argb: NAVY } };
  a.food.notes.forEach((n) => fs.addRow({ l: n.text, qa: n.choice_label || '' }));
  zebra(fs);

  // 5) الترشيحات الإيجابية
  const ns = sheet(wb, 'الترشيحات', [
    { header: 'السؤال', key: 'q', width: 30 }, { header: 'الترتيب', key: 'rank', width: 8 }, { header: 'الزميل', key: 'name', width: 24 },
    { header: 'القسم', key: 'dept', width: 18 }, { header: 'عدد الترشيحات', key: 'c', width: 12 },
    { header: '٪ من المشاركين', key: 'p', width: 12 }, { header: 'المبررات', key: 'reasons', width: 70 },
  ]);
  for (const nq of a.nominations) for (const x of nq.ranking) {
    ns.addRow({ q: nq.label, rank: x.rank, name: x.name, dept: x.department || '', c: x.count, p: x.pct_of_participants, reasons: x.reasons.join('\n• ') ? `• ${x.reasons.join('\n• ')}` : '' });
  }
  zebra(ns);

  // 6) التحديات
  const cs = sheet(wb, 'التحديات', [
    { header: 'الموضوع', key: 't', width: 34 }, { header: 'عدد المشاركين', key: 'r', width: 12 }, { header: 'النسبة ٪', key: 'p', width: 10 },
    { header: 'المحور المرتبط', key: 's', width: 22 }, { header: 'الأولوية', key: 'pr', width: 10 }, { header: 'أمثلة من التعليقات', key: 'e', width: 80 },
  ]);
  const prl = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };
  for (const t of a.challenges.themes) cs.addRow({ t: t.label, r: t.respondents, p: t.pct, s: t.linked_section_title, pr: prl[t.priority], e: t.examples.map((x) => `• ${x.text}`).join('\n') });
  zebra(cs);

  // 7) التوصيات
  if (insights) {
    const rs = sheet(wb, 'التوصيات', [
      { header: '#', key: 'id', width: 5 }, { header: 'التوصية', key: 't', width: 30 }, { header: 'المؤشر', key: 'i', width: 30 },
      { header: 'الأدلة', key: 'e', width: 50 }, { header: 'الإجراء المقترح', key: 'a', width: 60 },
      { header: 'الأولوية', key: 'p', width: 10 }, { header: 'المدى', key: 'h', width: 20 },
      { header: 'النتيجة المتوقعة', key: 'o', width: 36 }, { header: 'قياس النجاح', key: 'k', width: 50 },
    ]);
    for (const r of insights.recommendations || []) {
      rs.addRow({ id: r.id, t: r.title, i: r.indicator, e: (r.evidence || []).map((x) => `• ${x}`).join('\n'), a: r.action, p: r.priority_label, h: r.horizon_label, o: r.expected_outcome, k: r.kpi });
    }
    zebra(rs);
  }

  return wb.xlsx.writeBuffer();
}

module.exports = { buildWorkbook, SCALES, scored };
