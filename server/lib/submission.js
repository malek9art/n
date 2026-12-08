'use strict';
const crypto = require('node:crypto');
const SurveyLogic = require('../../public/assets/survey-logic');
const { tx, loadStructure } = require('../db');

class SubmissionError extends Error {
  constructor(code, message, fields) { super(message); this.code = code; this.fields = fields; }
}

/**
 * Validates and stores one employee submission atomically.
 * - survey_participations (UNIQUE survey+employee) prevents duplicates, also in anonymous mode.
 * - In anonymous mode the response row carries no employee id, job title or time of day.
 */
async function saveSubmission(db, survey, employee, rawAnswers, { submittedAt = new Date() } = {}) {
  const sections = (await loadStructure(db, survey.id));
  const activeIds = new Set((await db.prepare('SELECT id FROM employees WHERE is_active = 1').all()).map((r) => r.id));
  const deptIds = new Set((await db.prepare('SELECT id FROM departments WHERE is_active = 1').all()).map((r) => r.id));
  const result = SurveyLogic.validateSubmission(sections, rawAnswers, { employeeIds: activeIds, selfId: employee.id, departmentIds: deptIds });
  if (!result.ok) throw new SubmissionError('INVALID', 'يرجى مراجعة الإجابات المطلوبة.', result.errors);

  const questions = sections.flatMap((s) => s.questions);
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const fieldValue = (field) => {
    const q = questions.find((x) => x.settings.field === field);
    return q ? result.answers[q.key] ?? null : null;
  };
  const confidential = survey.identity_mode === 'confidential';
  const iso = submittedAt.toISOString();
  const day = iso.slice(0, 10);

  try {
    return (await tx(db, async (db) => {
      if ((await db.prepare('SELECT 1 FROM survey_participations WHERE survey_id = ? AND employee_id = ?').get(survey.id, employee.id))) {
        throw new SubmissionError('DUP', 'تم استلام مشاركتك في هذا الاستبيان مسبقاً. شكراً لك.');
      }
      (await db.prepare('INSERT INTO survey_participations (survey_id, employee_id, submitted_on) VALUES (?, ?, ?)').run(survey.id, employee.id, day));
      const publicId = crypto.randomBytes(12).toString('hex');
      const r = (await db.prepare(`INSERT INTO survey_responses (public_id, survey_id, employee_id, department_id, job_title, tenure, submitted_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(publicId, survey.id, confidential ? employee.id : null, fieldValue('department'),
          confidential ? fieldValue('job_title') : null, fieldValue('tenure'), confidential ? iso : day));
      const responseId = Number(r.lastInsertRowid);
      const ins = db.prepare('INSERT INTO response_answers (response_id, question_id, value_number, value_text, value_json) VALUES (?, ?, ?, ?, ?)');
      for (const [key, value] of Object.entries(result.answers)) {
        const q = byKey.get(key);
        if (!q) continue;
        if (q.type === 'multi') (await ins.run(responseId, q.id, null, null, JSON.stringify(value)));
        else if (typeof value === 'number') (await ins.run(responseId, q.id, value, null, null));
        else (await ins.run(responseId, q.id, null, String(value), null));
      }
      return { responseId, publicId };
    }));
  } catch (err) {
    if (err instanceof SubmissionError) throw err;
    if (/UNIQUE/.test(String(err.message))) throw new SubmissionError('DUP', 'تم استلام مشاركتك في هذا الاستبيان مسبقاً. شكراً لك.');
    throw err;
  }
}

module.exports = { saveSubmission, SubmissionError };
