-- ════════════════════════════════════════════════════════════════════
-- إصلاح أمني ٢ — نظام المناديب (مخطط public)
-- الثغرة: approve_transaction و reject_transaction و get_pending_approvals
-- تتحقق بالشرط  IF v_caller_role NOT IN ('admin','admin_assistant')
-- وعند عدم وجود مستخدم مسجّل (مفتاح anon العام) يكون v_caller_role = NULL
-- فيصبح الشرط NULL ولا يُرفع الاستثناء ← يمكن لأي شخص اعتماد/رفض المعاملات
-- المعلّقة أو عرضها.
-- الإصلاح: إضافة «v_caller_role IS NULL OR» فقط — لا تغيير آخر في المنطق.
-- قابل لإعادة التشغيل؛ يفشل إن لم يجد موضع الإدراج. نسخة التراجع:
-- docs/migrations/agents-legacy/approve_reject_reverse.original.sql
-- ════════════════════════════════════════════════════════════════════
DO $$
DECLARE
  f text; def text; n int;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.approve_transaction(uuid)',
                           'public.reject_transaction(uuid,text)',
                           'public.get_pending_approvals()'] LOOP
    def := pg_get_functiondef(f::regprocedure);
    IF position('v_caller_role IS NULL OR v_caller_role NOT IN' IN def) > 0 THEN
      RAISE NOTICE '% مُصلحة مسبقاً', f;
      CONTINUE;
    END IF;
    n := (length(def) - length(replace(def, 'IF v_caller_role NOT IN (', ''))) / length('IF v_caller_role NOT IN (');
    IF n <> 1 THEN
      RAISE EXCEPTION 'موضع التحقق غير متوقع في % (عدد المطابقات: %)', f, n;
    END IF;
    EXECUTE replace(def, 'IF v_caller_role NOT IN (', 'IF v_caller_role IS NULL OR v_caller_role NOT IN (');
  END LOOP;
END $$;
