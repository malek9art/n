-- ════════════════════════════════════════════════════════════════════
-- إدارة المناديب — المرحلة الثالثة: تنفيذ العمليات من لوحتنا
-- ────────────────────────────────────────────────────────────────────
-- • جدول ربط مستخدمي لوحتنا بحسابات الإدارة في نظام المناديب
--   (admin / admin_assistant) — كل عملية تُنفَّذ بهوية ذلك الحساب،
--   فتبقى سجلات التدقيق والإشعارات في النظام القديم دقيقة.
-- • دوال SECURITY DEFINER في مخطط hudhaifa_hr فقط. لا تعديل على أي
--   كائن في مخطط public: الدوال تستدعي دوال النظام القديم كما هي
--   (approve/reject/reverse/create_transaction_with_entries) أو تكرّر
--   منطق التطبيق القديم حرفياً (طلبات العهدة، الإيداعات الفاشلة).
-- • EXECUTE لدور hudhaifa_app فقط.
-- قابل لإعادة التشغيل (idempotent).
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS hudhaifa_hr.agent_operators (
  admin_id   INTEGER PRIMARY KEY REFERENCES hudhaifa_hr.admin_users(id) ON DELETE CASCADE,
  ag_user_id TEXT NOT NULL UNIQUE,
  linked_by  INTEGER REFERENCES hudhaifa_hr.admin_users(id) ON DELETE SET NULL,
  linked_at  TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso()
);
REVOKE ALL ON hudhaifa_hr.agent_operators FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON hudhaifa_hr.agent_operators TO hudhaifa_app;

-- ── مساعدات داخلية (غير ممنوحة للتطبيق) ───────────────────────────

-- تنسيق المبالغ كما في formatCurrency بالتطبيق القديم: 1,234 ر.س
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_fmt(p numeric)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN round(COALESCE(p,0)) < 0 THEN '−' ELSE '' END
      || to_char(abs(round(COALESCE(p,0))), 'FM999,999,999,999,990') || ' ر.س'
$$;

-- يتحقق من ربط المشغّل وأن حسابه في النظام القديم مدير نشط، ثم يضبط
-- هوية الجلسة (محلية للمعاملة فقط) ليقرأها auth.uid() في دوال النظام.
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_actor(p_admin integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_uid uuid;
BEGIN
  SELECT ag_user_id::uuid INTO v_uid FROM hudhaifa_hr.agent_operators WHERE admin_id = p_admin;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'حسابك غير مربوط بحساب إدارة في نظام المناديب' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_uid AND u.is_active = TRUE
                 AND u.role IN ('admin','admin_assistant')) THEN
    RAISE EXCEPTION 'حساب الإدارة المربوط غير نشط أو ليس بصلاحية إدارة' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('request.jwt.claims',
            json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub',  v_uid::text,     true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  RETURN v_uid;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_clear()
RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
  SELECT set_config('request.jwt.claims', '', true),
         set_config('request.jwt.claim.sub', '', true),
         set_config('request.jwt.claim.role', '', true);
$$;

-- ── اعتماد / رفض / عكس معاملة ─────────────────────────────────────

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_approve(p_admin integer, p_tx uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  r := public.approve_transaction(p_tx);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_reject(p_admin integer, p_tx uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  IF COALESCE(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'سبب الرفض مطلوب'; END IF;
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  r := public.reject_transaction(p_tx, btrim(p_reason));
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_reverse(p_admin integer, p_tx uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb; v_st text; v_rev boolean;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  SELECT approval_status, is_reversed INTO v_st, v_rev FROM public.transactions WHERE id = p_tx FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'المعاملة غير موجودة'; END IF;
  IF v_rev THEN RAISE EXCEPTION 'هذه المعاملة معكوسة مسبقاً'; END IF;
  IF v_st IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'لا يمكن عكس معاملة غير معتمدة (الحالة: %)', v_st;
  END IF;
  r := public.reverse_transaction(p_tx);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── طلبات العهدة ───────────────────────────────────────────────────
-- القبول = عملية تسليم (delivery): الدافع هو المطلوب منه (to_user_id)
-- والمستلم هو الطالب (from_user_id)، بنفس قيود التطبيق القديم.

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_transfer_approve(p_admin integer, p_req uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid; q record; v_actor_name text; v_payer text; v_recv text;
  v_details text; v_notes text; v_voucher text; v_tx uuid := gen_random_uuid();
  v_date date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_time time := date_trunc('second', (now() AT TIME ZONE 'Asia/Riyadh')::time);
  r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  SELECT * INTO q FROM public.transfer_requests WHERE id = p_req FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'طلب العهدة غير موجود'; END IF;
  IF q.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'لا يمكن قبول طلب بحالة %', q.status;
  END IF;
  IF COALESCE(q.amount, 0) <= 0 THEN RAISE EXCEPTION 'مبلغ الطلب غير صالح'; END IF;

  SELECT display_name INTO v_actor_name FROM public.users WHERE id = v_actor;
  SELECT COALESCE(display_name, 'المدفوع') INTO v_payer FROM public.users WHERE id = q.to_user_id;
  SELECT COALESCE(display_name, 'الطالب')  INTO v_recv  FROM public.users WHERE id = q.from_user_id;
  v_payer := COALESCE(v_payer, 'المدفوع');
  v_recv  := COALESCE(v_recv,  'الطالب');
  v_details := COALESCE(NULLIF(q.reason, ''), 'قبول طلب عهدة');
  v_notes   := ' (' || v_details || ')';
  v_voucher := public.get_next_voucher_number();

  r := public.create_transaction_with_entries(
    jsonb_build_object(
      'id', v_tx, 'idempotency_key', p_req, 'type', 'delivery', 'amount', q.amount,
      'agent_id', q.to_user_id, 'from_agent_id', q.to_user_id, 'to_agent_id', q.from_user_id,
      'details', v_details, 'date', v_date, 'time', v_time, 'executed_by', v_actor,
      'sync_status', 'synced'),
    jsonb_build_array(
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date,
        'account_id', 'AGT_' || q.from_user_id, 'debit', q.amount, 'credit', 0,
        'description', 'عليكم تسليم عهدة من حساب ' || v_payer || v_notes),
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date,
        'account_id', 'AGT_' || q.to_user_id, 'debit', 0, 'credit', q.amount,
        'description', 'لكم تسليم عهدة من حسابكم إلى حساب ' || v_recv || v_notes)));
  IF COALESCE((r->>'skipped')::boolean, false) THEN
    RAISE EXCEPTION 'تم تنفيذ هذا الطلب مسبقاً';
  END IF;

  UPDATE public.transfer_requests SET status = 'approved', updated_at = now() WHERE id = p_req;

  IF q.from_user_id IS DISTINCT FROM v_actor THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
    VALUES ('✅ تم قبول طلب العهدة',
            COALESCE(v_actor_name, 'المستخدم') || ' قبل طلب عهدة بمبلغ ' || hudhaifa_hr.ag_fmt(q.amount) || ' إليك.',
            'success', jsonb_build_array(q.from_user_id::text), v_actor, '[]'::jsonb, '[]'::jsonb);
  END IF;

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'transaction_id', r->>'transaction_id', 'voucher', v_voucher);
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_transfer_reject(p_admin integer, p_req uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_actor uuid; q record; v_actor_name text; v_reason text := NULLIF(btrim(COALESCE(p_reason,'')), '');
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  SELECT * INTO q FROM public.transfer_requests WHERE id = p_req FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'طلب العهدة غير موجود'; END IF;
  IF q.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'لا يمكن رفض طلب بحالة %', q.status;
  END IF;
  SELECT display_name INTO v_actor_name FROM public.users WHERE id = v_actor;

  UPDATE public.transfer_requests
     SET status = 'rejected', rejection_reason = COALESCE(v_reason, rejection_reason), updated_at = now()
   WHERE id = p_req;

  IF q.from_user_id IS DISTINCT FROM v_actor THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
    VALUES ('❌ رُفض طلب العهدة',
            COALESCE(v_actor_name, 'المستخدم') || ' رفض طلب عهدة بمبلغ ' || hudhaifa_hr.ag_fmt(q.amount) || '.'
              || COALESCE(E'\nالسبب: ' || v_reason, ''),
            'warning', jsonb_build_array(q.from_user_id::text), v_actor, '[]'::jsonb, '[]'::jsonb);
  END IF;

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true);
END $$;

-- ── الإيداعات الفاشلة: تحديث الحالة + قيد الاسترداد ────────────────
-- الانتقالات كما في التطبيق القديم:
--   pending→claimed، claimed→bank_processing،
--   bank_processing→partial_refund|refunded|rejected،
--   partial_refund→claimed، rejected→claimed، refunded نهائي.

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_fd_status(
  p_admin integer, p_fd uuid, p_status text,
  p_refund numeric DEFAULT NULL, p_bank_resp text DEFAULT NULL, p_reject_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid; f record; v_allowed text[]; v_label text; v_old_label text;
  v_refunded numeric; v_remaining numeric; v_after numeric; v_partial boolean;
  v_company uuid; v_bank_name text; v_voucher text; v_tx uuid; v_ref text; v_remain_txt text;
  v_date date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_time time := date_trunc('second', (now() AT TIME ZONE 'Asia/Riyadh')::time);
  v_bank_resp text := NULLIF(btrim(COALESCE(p_bank_resp,'')), '');
  v_rej text := NULLIF(btrim(COALESCE(p_reject_reason,'')), '');
  v_ntype text; v_body text; r jsonb;
  v_is_refund boolean := p_status IN ('partial_refund','refunded');
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  SELECT * INTO f FROM public.failed_deposits WHERE id = p_fd FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الإيداع الفاشل غير موجود'; END IF;

  v_allowed := CASE f.status
    WHEN 'pending'         THEN ARRAY['claimed']
    WHEN 'claimed'         THEN ARRAY['bank_processing']
    WHEN 'bank_processing' THEN ARRAY['partial_refund','refunded','rejected']
    WHEN 'partial_refund'  THEN ARRAY['claimed']
    WHEN 'rejected'        THEN ARRAY['claimed']
    ELSE ARRAY[]::text[] END;
  IF NOT (p_status = ANY (v_allowed)) THEN
    RAISE EXCEPTION 'انتقال غير مسموح من % إلى %', f.status, p_status;
  END IF;

  v_label := CASE p_status
    WHEN 'pending' THEN 'معلّق' WHEN 'claimed' THEN 'قيد المطالبة'
    WHEN 'bank_processing' THEN 'إجراءات البنك' WHEN 'partial_refund' THEN 'استرداد جزئي'
    WHEN 'refunded' THEN 'مُستردّ' WHEN 'rejected' THEN 'مرفوض' ELSE p_status END;

  v_refunded  := COALESCE(f.refund_amount, 0);
  v_remaining := COALESCE(f.amount, 0) - v_refunded;

  IF v_is_refund THEN
    IF p_refund IS NULL OR p_refund <= 0 THEN RAISE EXCEPTION 'يجب إدخال المبلغ المسترد'; END IF;
    IF p_refund > v_remaining + 0.01 THEN
      RAISE EXCEPTION 'المبلغ المسترد (%) أكبر من المتبقي (%)', hudhaifa_hr.ag_fmt(p_refund), hudhaifa_hr.ag_fmt(v_remaining);
    END IF;
    IF p_status = 'partial_refund' AND p_refund >= v_remaining - 0.01 THEN
      RAISE EXCEPTION 'المبلغ يساوي المتبقي: استخدم حالة "مُستردّ" بدلاً من "استرداد جزئي"';
    END IF;
    IF f.bank_account_id IS NULL THEN
      RAISE EXCEPTION 'لا يمكن تنفيذ القيد: الإيداع الفاشل غير مرتبط بحساب بنكي';
    END IF;
    SELECT company_id INTO v_company FROM public.bank_accounts WHERE id = f.bank_account_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'الحساب البنكي غير مرتبط بشركة — لا يمكن ترحيل الاسترداد';
    END IF;
    IF f.agent_id IS NULL THEN RAISE EXCEPTION 'الإيداع الفاشل غير مرتبط بمندوب'; END IF;

    v_partial := (p_status = 'partial_refund');
    v_after   := GREATEST(0, v_remaining - p_refund);
    v_ref     := ' — مرجع: ' || left(f.id::text, 8);
    v_remain_txt := CASE WHEN v_after > 0
      THEN ' — المتبقي: ' || to_char(v_after, 'FM999,999,999,990.##') || ' ر.س' ELSE '' END;
    v_remain_txt := replace(v_remain_txt, '. ر.س', ' ر.س');
    v_voucher := public.get_next_voucher_number();
    v_tx := gen_random_uuid();

    r := public.create_transaction_with_entries(
      jsonb_build_object(
        'id', v_tx, 'idempotency_key', gen_random_uuid(), 'type', 'failed_deposit_refund',
        'amount', p_refund, 'agent_id', f.agent_id, 'bank_account_id', f.bank_account_id,
        'details', 'استرداد إيداع فاشل ' || CASE WHEN v_partial THEN 'جزئي' ELSE 'كلي' END
                   || ' — ' || left(f.id::text, 8),
        'date', v_date, 'time', v_time, 'executed_by', v_actor, 'sync_status', 'synced'),
      jsonb_build_array(
        jsonb_build_object('voucher_number', v_voucher, 'date', v_date,
          'account_id', 'COMP_' || v_company, 'debit', p_refund, 'credit', 0,
          'description', 'استرداد إيداع فاشل ' || CASE WHEN v_partial THEN 'جزئي' ELSE 'كلي' END
                         || v_ref || v_remain_txt),
        jsonb_build_object('voucher_number', v_voucher, 'date', v_date,
          'account_id', 'AGT_' || f.agent_id, 'debit', 0, 'credit', p_refund,
          'description', 'استرداد إيداع فاشل ' || CASE WHEN v_partial THEN 'جزئي' ELSE 'كلي' END
                         || ' — إخلاء عهدة المندوب' || v_ref || v_remain_txt)));
  END IF;

  UPDATE public.failed_deposits SET
    status             = p_status,
    bank_response_text = CASE WHEN p_status = 'claimed' AND f.status = 'rejected' THEN NULL
                              ELSE COALESCE(v_bank_resp, bank_response_text) END,
    rejection_reason   = CASE WHEN p_status = 'claimed' AND f.status = 'rejected' THEN NULL
                              ELSE COALESCE(v_rej, rejection_reason) END,
    refund_amount      = CASE WHEN v_is_refund THEN v_refunded + p_refund ELSE refund_amount END,
    updated_at         = now()
  WHERE id = p_fd;

  IF f.agent_id IS NOT NULL THEN
    SELECT name INTO v_bank_name FROM public.bank_accounts WHERE id = f.bank_account_id;
    v_body := concat_ws(E'\n',
      'تم تحديث حالة إيداعك الفاشل إلى: ' || v_label,
      'المبلغ الكلي: ' || hudhaifa_hr.ag_fmt(f.amount),
      CASE WHEN v_bank_name IS NOT NULL THEN 'البنك: ' || v_bank_name END,
      CASE WHEN v_is_refund THEN 'المبلغ المسترد: ' || hudhaifa_hr.ag_fmt(p_refund) END,
      CASE WHEN v_bank_resp IS NOT NULL THEN 'رد البنك: ' || v_bank_resp END,
      CASE WHEN v_rej IS NOT NULL THEN 'سبب الرفض: ' || v_rej END);
    v_ntype := CASE p_status WHEN 'refunded' THEN 'success' WHEN 'rejected' THEN 'error'
                             WHEN 'partial_refund' THEN 'warning' ELSE 'info' END;
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
    VALUES ('تحديث إيداع فاشل — ' || v_label, v_body, v_ntype,
            jsonb_build_array(f.agent_id::text), v_actor, '[]'::jsonb, '[]'::jsonb);
  END IF;

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'status', p_status,
                            'transaction_id', r->>'transaction_id', 'voucher', v_voucher);
END $$;

-- ── الصلاحيات ──────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ag_fmt(numeric)', 'ag_op_actor(integer)', 'ag_op_clear()',
    'ag_op_approve(integer,uuid)', 'ag_op_reject(integer,uuid,text)', 'ag_op_reverse(integer,uuid)',
    'ag_op_transfer_approve(integer,uuid)', 'ag_op_transfer_reject(integer,uuid,text)',
    'ag_op_fd_status(integer,uuid,text,numeric,text,text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hudhaifa_hr.' || f || ' FROM PUBLIC';
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'ag_op_approve(integer,uuid)', 'ag_op_reject(integer,uuid,text)', 'ag_op_reverse(integer,uuid)',
    'ag_op_transfer_approve(integer,uuid)', 'ag_op_transfer_reject(integer,uuid,text)',
    'ag_op_fd_status(integer,uuid,text,numeric,text,text)'] LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION hudhaifa_hr.' || f || ' TO hudhaifa_app';
  END LOOP;
END $$;
