/*
 * منطق الاستبيان المشترك بين المتصفح والخادم:
 * - تحديد الأسئلة الظاهرة (show_if)
 * - التحقق من صحة الإجابات
 * يُحمَّل في المتصفح كـ window.SurveyLogic وفي Node عبر require().
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SurveyLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LIMITS = { text: 300, textarea: 3000 };
  var NO_ANSWER = 'none';

  function isEmpty(v) {
    return v == null || v === '' || (Array.isArray(v) && v.length === 0) ||
      (typeof v === 'string' && v.trim() === '');
  }

  function isVisible(question, answers) {
    var c = question.show_if;
    if (!c || !c.question) return true;
    var v = answers[c.question];
    switch (c.op) {
      case 'answered': return !isEmpty(v);
      case 'selected_employee': return !isEmpty(v) && v !== NO_ANSWER;
      case 'eq': return v === c.value;
      case 'neq': return !isEmpty(v) && v !== c.value;
      case 'in': return Array.isArray(c.value) && c.value.indexOf(v) !== -1;
      case 'includes': return Array.isArray(v) && v.indexOf(c.value) !== -1;
      default: return true;
    }
  }

  /** Visibility resolved in question order, so chained conditions work. */
  function visibleQuestions(sections, answers) {
    var out = [];
    var effective = {};
    sections.forEach(function (s) {
      s.questions.forEach(function (q) {
        if (isVisible(q, effective)) {
          out.push(q);
          if (!isEmpty(answers[q.key])) effective[q.key] = answers[q.key];
        }
      });
    });
    return out;
  }

  /**
   * Validates one answer. ctx: { employeeIds: Set|Array, selfId, departmentIds }
   * Returns { value } (normalized) or { error }.
   */
  function validateAnswer(q, raw, ctx) {
    ctx = ctx || {};
    if (isEmpty(raw)) {
      return q.is_required ? { error: 'هذا السؤال مطلوب' } : { value: null };
    }
    var optionValues = (q.options || []).map(function (o) { return o.value; });
    switch (q.type) {
      case 'rating': {
        var n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 5) return { error: 'اختر قيمة من 1 إلى 5' };
        return { value: n };
      }
      case 'single': {
        if (typeof raw !== 'string' || optionValues.indexOf(raw) === -1) return { error: 'خيار غير صالح' };
        return { value: raw };
      }
      case 'multi': {
        if (!Array.isArray(raw)) return { error: 'قيمة غير صالحة' };
        var seen = {};
        var vals = [];
        for (var i = 0; i < raw.length; i++) {
          if (typeof raw[i] !== 'string' || optionValues.indexOf(raw[i]) === -1) return { error: 'خيار غير صالح' };
          if (!seen[raw[i]]) { seen[raw[i]] = 1; vals.push(raw[i]); }
        }
        var exclusive = (q.options || []).filter(function (o) { return o.exclusive; }).map(function (o) { return o.value; });
        var hasExclusive = vals.some(function (v) { return exclusive.indexOf(v) !== -1; });
        if (hasExclusive && vals.length > 1) return { error: 'لا يمكن الجمع بين هذا الخيار وخيارات أخرى' };
        if (q.is_required && vals.length === 0) return { error: 'هذا السؤال مطلوب' };
        return { value: vals.length ? vals : null };
      }
      case 'text':
      case 'textarea': {
        if (typeof raw !== 'string') return { error: 'قيمة غير صالحة' };
        var t = raw.replace(/\r\n/g, '\n').trim();
        var max = LIMITS[q.type];
        if (t.length > max) return { error: 'النص أطول من الحد المسموح (' + max + ' حرف)' };
        return { value: t };
      }
      case 'employee': {
        if (raw === NO_ANSWER) return { value: NO_ANSWER };
        var id = Number(raw);
        if (!Number.isInteger(id) || id <= 0) return { error: 'اختيار غير صالح' };
        if (ctx.selfId && id === ctx.selfId) return { error: 'لا يمكن ترشيح نفسك' };
        var ids = ctx.employeeIds;
        if (ids && !(ids.has ? ids.has(id) : ids.indexOf(id) !== -1)) return { error: 'الزميل غير موجود' };
        return { value: id };
      }
      case 'profile': {
        var field = q.settings && q.settings.field;
        if (field === 'department') {
          var d = Number(raw);
          var deps = ctx.departmentIds;
          if (!Number.isInteger(d) || (deps && !(deps.has ? deps.has(d) : deps.indexOf(d) !== -1))) return { error: 'اختر القسم أو الفرع' };
          return { value: d };
        }
        if (typeof raw !== 'string') return { error: 'قيمة غير صالحة' };
        var s = raw.trim();
        if (s.length > 120) return { error: 'النص طويل جداً' };
        return { value: s };
      }
      default:
        return { error: 'نوع سؤال غير معروف' };
    }
  }

  /** Validates a whole submission; hidden answers are dropped. */
  function validateSubmission(sections, answers, ctx) {
    answers = answers || {};
    var errors = {};
    var clean = {};
    var effective = {};
    sections.forEach(function (s) {
      s.questions.forEach(function (q) {
        if (!isVisible(q, effective)) return;
        var r = validateAnswer(q, answers[q.key], ctx);
        if (r.error) errors[q.key] = r.error;
        else if (r.value != null) { clean[q.key] = r.value; effective[q.key] = r.value; }
      });
    });
    return { ok: Object.keys(errors).length === 0, errors: errors, answers: clean };
  }

  return {
    LIMITS: LIMITS, NO_ANSWER: NO_ANSWER, isEmpty: isEmpty, isVisible: isVisible,
    visibleQuestions: visibleQuestions, validateAnswer: validateAnswer, validateSubmission: validateSubmission,
  };
});
