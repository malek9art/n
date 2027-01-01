CREATE OR REPLACE FUNCTION public.approve_transaction(p_transaction_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tx          RECORD;
  v_caller_id   UUID := auth.uid();
  v_caller_role TEXT;
  v_caller_name TEXT;
  v_susp_id     TEXT;
  v_voucher     TEXT;
BEGIN
  SELECT role INTO v_caller_role FROM public.users WHERE id = v_caller_id AND is_active = TRUE;
  IF v_caller_role NOT IN ('admin','admin_assistant') THEN
    RAISE EXCEPTION 'صلاحية مرفوضة';
  END IF;

  SELECT display_name INTO v_caller_name FROM public.users WHERE id = v_caller_id;

  SELECT * INTO v_tx FROM public.transactions WHERE id = p_transaction_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'المعاملة غير موجودة'; END IF;
  IF v_tx.approval_status != 'pending' THEN
    RAISE EXCEPTION 'المعاملة ليست في حالة انتظار (الحالة: %)', v_tx.approval_status;
  END IF;

  v_susp_id := 'SUSP_' || p_transaction_id::TEXT;

  SELECT voucher_number INTO v_voucher
  FROM public.account_ledger WHERE reference_id = p_transaction_id LIMIT 1;
  IF v_voucher IS NULL THEN
    v_voucher := 'APR-' || to_char(now(), 'YYYYMMDD-HH24MISS');
  END IF;

  -- إقفال المعلق: DR AGT_ / CR SUSP_
  INSERT INTO public.account_ledger
    (voucher_number, date, account_id, debit, credit, description, reference_id)
  VALUES
    (v_voucher, v_tx.date, 'AGT_' || v_tx.agent_id::TEXT, v_tx.amount, 0,
     'موافقة على الاستلام — تحويل من المعلق', p_transaction_id),
    (v_voucher, v_tx.date, v_susp_id, 0, v_tx.amount,
     'إقفال حساب الاستلام المعلق', p_transaction_id);

  -- تحديث الأرصدة
  INSERT INTO public.account_balances (account_id, balance, last_updated)
  VALUES ('AGT_' || v_tx.agent_id::TEXT, v_tx.amount, now())
  ON CONFLICT (account_id) DO UPDATE
    SET balance = public.account_balances.balance + v_tx.amount, last_updated = now();

  INSERT INTO public.account_balances (account_id, balance, last_updated)
  VALUES (v_susp_id, -v_tx.amount, now())
  ON CONFLICT (account_id) DO UPDATE
    SET balance = public.account_balances.balance - v_tx.amount, last_updated = now();

  -- تحديث حالة المعاملة
  UPDATE public.transactions SET approval_status = 'approved' WHERE id = p_transaction_id;

  -- Fix #19: إشعار المندوب بالموافقة
  INSERT INTO public.notifications
    (title, body, type, target, sender_id)
  VALUES (
    '✅ تمت الموافقة على استلامك',
    'وافق ' || COALESCE(v_caller_name,'المدير') || ' على عملية الاستلام بمبلغ '
      || v_tx.amount::TEXT || ' ر.س بتاريخ ' || v_tx.date::TEXT
      || '. تم تحديث صندوقك.',
    'success',
    jsonb_build_object('user_id', v_tx.agent_id),
    v_caller_id
  );

  -- سجل تدقيق
  INSERT INTO public.audit_logs (user_id, action, record_type, record_id, new_value)
  VALUES (v_caller_id, 'approve', 'transaction', p_transaction_id::TEXT,
    jsonb_build_object('approved_by', v_caller_id, 'amount', v_tx.amount));

  RETURN jsonb_build_object('success', true, 'message', 'تمت الموافقة وإشعار المندوب');
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'فشل الموافقة: %', SQLERRM;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_transaction(p_transaction_id uuid, p_reason text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tx          RECORD;
  v_caller_id   UUID := auth.uid();
  v_caller_role TEXT;
  v_caller_name TEXT;
  v_susp_id     TEXT;
  v_voucher     TEXT;
BEGIN
  SELECT role INTO v_caller_role FROM public.users WHERE id = v_caller_id AND is_active = TRUE;
  IF v_caller_role NOT IN ('admin','admin_assistant') THEN
    RAISE EXCEPTION 'صلاحية مرفوضة';
  END IF;

  SELECT display_name INTO v_caller_name FROM public.users WHERE id = v_caller_id;

  SELECT * INTO v_tx FROM public.transactions WHERE id = p_transaction_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'المعاملة غير موجودة'; END IF;
  IF v_tx.approval_status != 'pending' THEN
    RAISE EXCEPTION 'المعاملة ليست في حالة انتظار (الحالة: %)', v_tx.approval_status;
  END IF;

  v_susp_id := 'SUSP_' || p_transaction_id::TEXT;

  SELECT voucher_number INTO v_voucher
  FROM public.account_ledger WHERE reference_id = p_transaction_id LIMIT 1;
  IF v_voucher IS NULL THEN
    v_voucher := 'REJ-' || to_char(now(), 'YYYYMMDD-HH24MISS');
  END IF;

  -- عكس القيود: DR SUSP_ / CR GENERAL_FUND
  INSERT INTO public.account_ledger
    (voucher_number, date, account_id, debit, credit, description, reference_id)
  VALUES
    (v_voucher, v_tx.date, v_susp_id, v_tx.amount, 0,
     'رفض الاستلام — عكس المعلق', p_transaction_id),
    (v_voucher, v_tx.date, 'GENERAL_FUND', 0, v_tx.amount,
     'إعادة مبلغ مرفوض للصندوق العام', p_transaction_id);

  -- تحديث الأرصدة
  INSERT INTO public.account_balances (account_id, balance, last_updated)
  VALUES (v_susp_id, v_tx.amount, now())
  ON CONFLICT (account_id) DO UPDATE
    SET balance = public.account_balances.balance + v_tx.amount, last_updated = now();

  INSERT INTO public.account_balances (account_id, balance, last_updated)
  VALUES ('GENERAL_FUND', -v_tx.amount, now())
  ON CONFLICT (account_id) DO UPDATE
    SET balance = public.account_balances.balance - v_tx.amount, last_updated = now();

  -- تحديث حالة المعاملة
  UPDATE public.transactions
  SET approval_status = 'rejected',
      details = COALESCE(details,'') || CASE WHEN p_reason != '' THEN ' | سبب الرفض: ' || p_reason ELSE '' END
  WHERE id = p_transaction_id;

  -- Fix #19: إشعار المندوب بالرفض
  INSERT INTO public.notifications
    (title, body, type, target, sender_id)
  VALUES (
    '❌ تم رفض استلامك',
    'رفض ' || COALESCE(v_caller_name,'المدير') || ' عملية الاستلام بمبلغ '
      || v_tx.amount::TEXT || ' ر.س بتاريخ ' || v_tx.date::TEXT
      || CASE WHEN p_reason != '' THEN '. السبب: ' || p_reason ELSE '' END
      || '. تم عكس القيود.',
    'error',
    jsonb_build_object('user_id', v_tx.agent_id),
    v_caller_id
  );

  INSERT INTO public.audit_logs (user_id, action, record_type, record_id, new_value)
  VALUES (v_caller_id, 'reject', 'transaction', p_transaction_id::TEXT,
    jsonb_build_object('rejected_by', v_caller_id, 'reason', p_reason, 'amount', v_tx.amount));

  RETURN jsonb_build_object('success', true, 'message', 'تم الرفض وإشعار المندوب');
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'فشل الرفض: %', SQLERRM;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reverse_transaction(p_transaction_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id   UUID := auth.uid();
  v_transaction RECORD;
  v_entry       RECORD;
  v_voucher_rev TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'صلاحية مرفوضة: يتطلب دور admin';
  END IF;

  SELECT * INTO v_transaction FROM public.transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'المعاملة غير موجودة: %', p_transaction_id; END IF;
  IF v_transaction.is_reversed THEN RAISE EXCEPTION 'هذه المعاملة تم عكسها مسبقاً: %', p_transaction_id; END IF;

  v_voucher_rev := 'REV_' || p_transaction_id::TEXT;

  FOR v_entry IN SELECT * FROM public.account_ledger WHERE reference_id = p_transaction_id LOOP
    INSERT INTO public.account_ledger (voucher_number, date, account_id, debit, credit, description, reference_id)
    VALUES (v_voucher_rev, CURRENT_DATE, v_entry.account_id, v_entry.credit, v_entry.debit, 'عكس: ' || COALESCE(v_entry.description, ''), p_transaction_id);

    UPDATE public.account_balances
    SET balance = balance + v_entry.credit - v_entry.debit, last_updated = NOW()
    WHERE account_id = v_entry.account_id;
  END LOOP;

  UPDATE public.transactions SET is_reversed = TRUE, reversed_by = v_caller_id, updated_at = NOW() WHERE id = p_transaction_id;

  INSERT INTO public.audit_logs (user_id, action, record_type, record_id, old_value, new_value)
  VALUES (v_caller_id, 'update', 'transaction', p_transaction_id::TEXT,
          jsonb_build_object('is_reversed', FALSE),
          jsonb_build_object('is_reversed', TRUE, 'reversed_by', v_caller_id));

  RETURN jsonb_build_object('success', TRUE, 'transaction_id', p_transaction_id, 'voucher_rev', v_voucher_rev, 'message', 'تم عكس المعاملة بنجاح');

EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'فشل عكس المعاملة: %', SQLERRM;
END;
$function$;
