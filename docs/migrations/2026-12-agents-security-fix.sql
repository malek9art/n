-- إصلاح أمني في نظام المناديب (بموافقة صاحب النظام): create_transaction_with_entries
-- قبل: لا تتحقق من هوية المستدعي، وصلاحية تنفيذها ممنوحة لـ PUBLIC (يشمل الزائر anon بمفتاحه المنشور).
-- بعد: لا تُنفَّذ إلا لمستخدم مسجّل ونشط في public.users (أو دور الخدمة)، وسُحبت صلاحية PUBLIC و anon.
-- التعديل يُدرج سطور التحقق فقط ويُبقي بقية الدالة حرفياً كما هي. الرجوع: agents-legacy/create_transaction_with_entries.original.sql
DO $mig$
DECLARE d text; n text;
BEGIN
  d := pg_get_functiondef('public.create_transaction_with_entries(jsonb,jsonb)'::regprocedure);
  IF position('ag_security_auth_check' in d) > 0 THEN
    RAISE NOTICE 'الإصلاح مطبّق مسبقاً';
  ELSE
    n := replace(d, E'BEGIN\n  v_idempotency_key := ',
      E'BEGIN\n'
      || E'  -- ag_security_auth_check: لا تنفيذ دون مستخدم مسجّل ونشط (أو دور الخدمة)\n'
      || E'  IF COALESCE(auth.role(), '''') <> ''service_role''\n'
      || E'     AND NOT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND is_active = TRUE) THEN\n'
      || E'    RAISE EXCEPTION ''غير مصرح: يجب تسجيل الدخول بحساب نشط'' USING ERRCODE = ''42501'';\n'
      || E'  END IF;\n\n'
      || E'  v_idempotency_key := ');
    IF n = d THEN RAISE EXCEPTION 'لم يُعثر على موضع الإدراج — تغيّر تعريف الدالة، لا تطبيق'; END IF;
    EXECUTE n;
  END IF;
END $mig$;
REVOKE EXECUTE ON FUNCTION public.create_transaction_with_entries(jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.create_transaction_with_entries(jsonb, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_transaction_with_entries(jsonb, jsonb) TO authenticated, service_role;
