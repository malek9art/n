-- ════════════════════════════════════════════════════════════════════
-- بوابة المندوب: تنبيه ملزم «أضف رصيد عهدتك افتتاحياً في مجموعة الواتساب قبل أي عملية»
-- يُحفظ إقرار كل مندوب (موظف) مرة واحدة بتاريخه. لا تُقبل عمليات البوابة قبل الإقرار.
-- في hudhaifa_hr فقط؛ الصلاحيات لدور hudhaifa_app فقط. قابل لإعادة التشغيل.
-- ════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS hudhaifa_hr.agent_notice_acks (
  employee_id INTEGER NOT NULL REFERENCES hudhaifa_hr.employees(id) ON DELETE CASCADE,
  notice      TEXT NOT NULL,
  acked_at    TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso(),
  PRIMARY KEY (employee_id, notice)
);
REVOKE ALL ON hudhaifa_hr.agent_notice_acks FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON hudhaifa_hr.agent_notice_acks FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON hudhaifa_hr.agent_notice_acks TO hudhaifa_app;
