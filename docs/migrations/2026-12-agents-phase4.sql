-- ════════════════════════════════════════════════════════════════════
-- إدارة المناديب — المرحلة الرابعة: بوابة المندوب داخل بوابة الموظف
-- ────────────────────────────────────────────────────────────────────
-- • المندوب يدخل بحساب الموظف المربوط بحسابه في نظام المناديب
--   (hudhaifa_hr.agent_links)، وكل عملية تُنفَّذ بهويته هو في النظام
--   القديم، بنفس القيود المحاسبية ونصوص القيود والإشعارات حرفياً كما في
--   التطبيق القديم (services/AccountingService.js و DataEntryComponent).
-- • قيود المندوب نفسها: allowed_companies / allowed_banks / allowed_users
--   (فارغة = بلا قيد) والعملاء المدينون المسندون إليه فقط.
-- • دوال SECURITY DEFINER في مخطط hudhaifa_hr فقط؛ لا تعديل على أي كائن
--   في مخطط public. EXECUTE لدور hudhaifa_app فقط.
-- • يعيد تعريف ag_op_transfer_approve/reject لتستخدم منطقاً مشتركاً مع
--   ردّ المندوب نفسه (السلوك والنصوص كما هي).
-- قابل لإعادة التشغيل (idempotent).
-- ════════════════════════════════════════════════════════════════════

-- ── عرض قيود المندوب (للقراءة من التطبيق) ──────────────────────────
CREATE OR REPLACE VIEW hudhaifa_hr.ag_user_limits AS
  SELECT u.id::text AS id,
         COALESCE(array_to_string(u.allowed_companies, ','), '') AS allowed_companies,
         COALESCE(array_to_string(u.allowed_banks, ','), '')     AS allowed_banks,
         COALESCE(array_to_string(u.allowed_users, ','), '')     AS allowed_users
    FROM public.users u;
REVOKE ALL ON hudhaifa_hr.ag_user_limits FROM PUBLIC;
GRANT SELECT ON hudhaifa_hr.ag_user_limits TO hudhaifa_app;

-- ── مساعدات داخلية (غير ممنوحة للتطبيق) ───────────────────────────

-- هوية المندوب: الموظف مربوط بحساب مندوب نشط، والموظف نفسه نشط.
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_actor(p_emp integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_uid uuid;
BEGIN
  SELECT l.agent_id::uuid INTO v_uid
    FROM hudhaifa_hr.agent_links l
    JOIN hudhaifa_hr.employees e ON e.id = l.employee_id
   WHERE l.employee_id = p_emp AND e.is_active = 1;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'حسابك غير مربوط بحساب مندوب' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_uid AND u.is_active = TRUE AND u.role = 'agent') THEN
    RAISE EXCEPTION 'حساب المندوب المربوط غير نشط' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('request.jwt.claims',
            json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub',  v_uid::text,     true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  RETURN v_uid;
END $$;

-- قائمة سماح: NULL أو فارغة = بلا قيد
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_allowed(p_list text[], p_id uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_list IS NULL OR cardinality(p_list) = 0 OR p_id::text = ANY (p_list)
$$;

-- منطق قبول/رفض طلب العهدة المشترك (المدير أو المطلوب منه)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_tr_accept(p_actor uuid, p_req uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  q record; v_actor_name text; v_payer text; v_recv text;
  v_details text; v_notes text; v_voucher text; v_tx uuid := gen_random_uuid();
  v_date date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_time time := date_trunc('second', (now() AT TIME ZONE 'Asia/Riyadh')::time);
  r jsonb;
BEGIN
  SELECT * INTO q FROM public.transfer_requests WHERE id = p_req FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'طلب العهدة غير موجود'; END IF;
  IF q.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'لا يمكن قبول طلب بحالة %', q.status;
  END IF;
  IF COALESCE(q.amount, 0) <= 0 THEN RAISE EXCEPTION 'مبلغ الطلب غير صالح'; END IF;

  SELECT display_name INTO v_actor_name FROM public.users WHERE id = p_actor;
  SELECT display_name INTO v_payer FROM public.users WHERE id = q.to_user_id;
  SELECT display_name INTO v_recv  FROM public.users WHERE id = q.from_user_id;
  v_payer := COALESCE(v_payer, 'المدفوع');
  v_recv  := COALESCE(v_recv,  'الطالب');
  v_details := COALESCE(NULLIF(q.reason, ''), 'قبول طلب عهدة');
  v_notes   := ' (' || v_details || ')';
  v_voucher := public.get_next_voucher_number();

  r := public.create_transaction_with_entries(
    jsonb_build_object(
      'id', v_tx, 'idempotency_key', p_req, 'type', 'delivery', 'amount', q.amount,
      'agent_id', q.to_user_id, 'from_agent_id', q.to_user_id, 'to_agent_id', q.from_user_id,
      'details', v_details, 'date', v_date, 'time', v_time, 'executed_by', p_actor,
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

  IF q.from_user_id IS DISTINCT FROM p_actor THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
    VALUES ('✅ تم قبول طلب العهدة',
            COALESCE(v_actor_name, 'المستخدم') || ' قبل طلب عهدة بمبلغ ' || hudhaifa_hr.ag_fmt(q.amount) || ' إليك.',
            'success', jsonb_build_array(q.from_user_id::text), p_actor, '[]'::jsonb, '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('success', true, 'transaction_id', r->>'transaction_id', 'voucher', v_voucher);
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_tr_reject(p_actor uuid, p_req uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE q record; v_actor_name text; v_reason text := NULLIF(btrim(COALESCE(p_reason,'')), '');
BEGIN
  SELECT * INTO q FROM public.transfer_requests WHERE id = p_req FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'طلب العهدة غير موجود'; END IF;
  IF q.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'لا يمكن رفض طلب بحالة %', q.status;
  END IF;
  SELECT display_name INTO v_actor_name FROM public.users WHERE id = p_actor;

  UPDATE public.transfer_requests
     SET status = 'rejected', rejection_reason = COALESCE(v_reason, rejection_reason), updated_at = now()
   WHERE id = p_req;

  IF q.from_user_id IS DISTINCT FROM p_actor THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
    VALUES ('❌ رُفض طلب العهدة',
            COALESCE(v_actor_name, 'المستخدم') || ' رفض طلب عهدة بمبلغ ' || hudhaifa_hr.ag_fmt(q.amount) || '.'
              || COALESCE(E'\nالسبب: ' || v_reason, ''),
            'warning', jsonb_build_array(q.from_user_id::text), p_actor, '[]'::jsonb, '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('success', true);
END $$;

-- إعادة تعريف دوال المرحلة الثالثة لتستخدم المنطق المشترك (نفس السلوك)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_transfer_approve(p_admin integer, p_req uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  r := hudhaifa_hr.ag_tr_accept(hudhaifa_hr.ag_op_actor(p_admin), p_req);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_transfer_reject(p_admin integer, p_req uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  r := hudhaifa_hr.ag_tr_reject(hudhaifa_hr.ag_op_actor(p_admin), p_req, p_reason);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── تسجيل عملية من المندوب ─────────────────────────────────────────
-- p_type: collection | deposit | bank_withdrawal | expense | delivery | external_handover
-- p_data: { key (uuid للمنع من التكرار), company_id, debtor_id, customer_name,
--           bank_account_id, to_user_id, expense_type, destination, party, details }
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_tx(p_emp integer, p_type text, p_amount numeric, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_me uuid; u record; v_name text;
  v_amt numeric := round(COALESCE(p_amount, 0), 2);
  v_key uuid; v_tx uuid := gen_random_uuid(); v_voucher text;
  v_date date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_time time := date_trunc('second', (now() AT TIME ZONE 'Asia/Riyadh')::time);
  v_details text := NULLIF(btrim(COALESCE(p_data->>'details', '')), '');
  v_company uuid; v_bank uuid; v_debtor uuid; v_to uuid;
  d record; b record; v_cust text; v_other text; v_exp text; v_dest text; v_dest_acc text;
  v_dest_label text; v_party text; v_notes text;
  v_txrow jsonb; v_entries jsonb; r jsonb; v_warn jsonb := NULL; v_used numeric;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  SELECT * INTO u FROM public.users WHERE id = v_me;
  v_name := COALESCE(u.display_name, u.username, v_me::text);

  IF v_amt <= 0 THEN RAISE EXCEPTION 'المبلغ يجب أن يكون رقماً موجباً'; END IF;
  IF v_amt > 100000000 THEN RAISE EXCEPTION 'المبلغ كبير بشكل غير منطقي'; END IF;
  BEGIN
    v_key := NULLIF(p_data->>'key', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'مفتاح العملية غير صالح';
  END;
  IF v_key IS NULL THEN RAISE EXCEPTION 'مفتاح العملية مطلوب'; END IF;

  v_txrow := jsonb_build_object('id', v_tx, 'idempotency_key', v_key, 'type', p_type, 'amount', v_amt,
    'agent_id', v_me, 'date', v_date, 'time', v_time, 'executed_by', v_me, 'sync_status', 'synced');

  IF p_type IN ('deposit', 'bank_withdrawal') THEN
    v_bank := NULLIF(p_data->>'bank_account_id', '')::uuid;
    IF v_bank IS NULL THEN
      RAISE EXCEPTION '%', CASE p_type WHEN 'deposit' THEN 'الحساب البنكي مطلوب للإيداع'
                                       ELSE 'الحساب البنكي مطلوب للسحب البنكي' END;
    END IF;
    SELECT * INTO b FROM public.bank_accounts WHERE id = v_bank;
    IF NOT FOUND THEN RAISE EXCEPTION 'الحساب البنكي غير موجود'; END IF;
    IF NOT hudhaifa_hr.ag_allowed(u.allowed_banks, v_bank) THEN
      RAISE EXCEPTION 'هذا الحساب البنكي غير مسموح لك' USING ERRCODE = '42501';
    END IF;
    v_company := b.company_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION '%', CASE p_type WHEN 'deposit' THEN 'الحساب البنكي غير مرتبط بشركة — لا يمكن ترحيل الإيداع'
                                       ELSE 'الحساب البنكي غير مرتبط بشركة — لا يمكن ترحيل السحب' END;
    END IF;
    v_txrow := v_txrow || jsonb_build_object('bank_account_id', v_bank, 'company_id', v_company, 'details', v_details);
  END IF;

  v_voucher := public.get_next_voucher_number();

  CASE p_type
  WHEN 'collection' THEN
    v_company := NULLIF(p_data->>'company_id', '')::uuid;
    v_debtor  := NULLIF(p_data->>'debtor_id', '')::uuid;
    IF v_company IS NULL AND v_debtor IS NULL THEN
      RAISE EXCEPTION 'التحصيل يتطلب تحديد شركة أو عميل مديون';
    END IF;
    IF v_company IS NOT NULL AND v_debtor IS NOT NULL THEN
      RAISE EXCEPTION 'اختر شركة أو عميلاً مديناً، لا كليهما';
    END IF;
    IF v_company IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = v_company) THEN
        RAISE EXCEPTION 'الشركة غير موجودة';
      END IF;
      IF NOT hudhaifa_hr.ag_allowed(u.allowed_companies, v_company) THEN
        RAISE EXCEPTION 'هذه الشركة غير مسموحة لك' USING ERRCODE = '42501';
      END IF;
      v_cust := NULLIF(btrim(COALESCE(p_data->>'customer_name', '')), '');
      v_txrow := v_txrow || jsonb_build_object('company_id', v_company, 'customer_name', v_cust, 'details', v_details);
      v_entries := jsonb_build_array(
        jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
          'debit', v_amt, 'credit', 0,
          'description', 'تحصيل من عميل' || COALESCE(': ' || v_cust, '') || ' — لصالح الشركة'),
        jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'COMP_' || v_company,
          'debit', 0, 'credit', v_amt, 'description', 'تحصيل من عميل لصالح الشركة'));
    ELSE
      SELECT * INTO d FROM public.debtors WHERE id = v_debtor FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'العميل المدين غير موجود'; END IF;
      IF NOT (COALESCE(d.assigned_agents, '[]'::jsonb) ? v_me::text
              OR COALESCE(u.assigned_debtors, '[]'::jsonb) ? v_debtor::text) THEN
        RAISE EXCEPTION 'هذا العميل غير مسند إليك' USING ERRCODE = '42501';
      END IF;
      v_cust := COALESCE(d.name, v_debtor::text);
      v_txrow := v_txrow || jsonb_build_object('customer_name', v_cust, 'customer_id', v_debtor, 'details', v_details);
      v_entries := jsonb_build_array(
        jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
          'debit', v_amt, 'credit', 0, 'description', 'تحصيل من مدين: ' || v_cust),
        jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'DEBTOR_SETTLEMENT',
          'debit', 0, 'credit', v_amt, 'description', 'تسوية دين العميل: ' || v_cust));
    END IF;

  WHEN 'deposit' THEN
    SELECT COALESCE(sum(amount), 0) INTO v_used FROM public.transactions
     WHERE type = 'deposit' AND bank_account_id = v_bank AND date = v_date AND is_reversed = FALSE;
    IF COALESCE(b.financial_ceiling, 0) > 0 AND v_used + v_amt > b.financial_ceiling THEN
      v_warn := jsonb_build_object('ceiling', b.financial_ceiling, 'used_before', v_used,
                                   'over_by', v_used + v_amt - b.financial_ceiling);
    END IF;
    v_entries := jsonb_build_array(
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'COMP_' || v_company,
        'debit', v_amt, 'credit', 0, 'description', 'إيداع بنكي — خروج المال من عهدة الشركة إلى البنك'),
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
        'debit', 0, 'credit', v_amt, 'description', 'إيداع بنكي — إخلاء عهدة المندوب'));

  WHEN 'bank_withdrawal' THEN
    v_entries := jsonb_build_array(
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
        'debit', v_amt, 'credit', 0, 'description', 'سحب بنكي — زيادة عهدة المندوب (استلم نقداً من البنك)'),
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'COMP_' || v_company,
        'debit', 0, 'credit', v_amt, 'description', 'سحب بنكي — الشركة استلمت من البنك عبر المندوب'));

  WHEN 'expense' THEN
    v_exp := NULLIF(btrim(COALESCE(p_data->>'expense_type', '')), '');
    IF v_exp IS NULL THEN RAISE EXCEPTION 'اختر نوع المصروف'; END IF;
    v_exp := left(regexp_replace(v_exp, '\s+', '_', 'g'), 60);
    v_txrow := v_txrow || jsonb_build_object('expense_type', v_exp, 'details', COALESCE(v_details, ''));
    v_entries := jsonb_build_array(
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'EXP_GENERAL',
        'debit', v_amt, 'credit', 0, 'description', 'عليكم مصروفات نوع ' || v_exp || ' بواسطة ' || v_name),
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
        'debit', 0, 'credit', v_amt, 'description', 'عليكم مصروفات نوع ' || v_exp || ' بواسطة ' || v_name));

  WHEN 'delivery' THEN
    v_to := NULLIF(p_data->>'to_user_id', '')::uuid;
    IF v_to IS NULL THEN RAISE EXCEPTION 'التسليم يتطلب تحديد المندوب المستلم'; END IF;
    IF v_to = v_me THEN RAISE EXCEPTION 'لا يمكن التسليم لنفسك'; END IF;
    SELECT COALESCE(display_name, username) INTO v_other FROM public.users WHERE id = v_to AND is_active = TRUE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المستلم غير موجود أو غير نشط'; END IF;
    IF NOT hudhaifa_hr.ag_allowed(u.allowed_users, v_to) THEN
      RAISE EXCEPTION 'هذا المستلم غير مسموح لك' USING ERRCODE = '42501';
    END IF;
    v_other := COALESCE(v_other, 'المستلم');
    v_notes := COALESCE(' (' || v_details || ')', '');
    v_txrow := v_txrow || jsonb_build_object('from_agent_id', v_me, 'to_agent_id', v_to, 'details', v_details);
    v_entries := jsonb_build_array(
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_to,
        'debit', v_amt, 'credit', 0, 'description', 'عليكم تسليم عهدة من حساب ' || v_name || v_notes),
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
        'debit', 0, 'credit', v_amt, 'description', 'لكم تسليم عهدة من حسابكم إلى حساب ' || v_other || v_notes));

  WHEN 'external_handover' THEN
    v_dest := COALESCE(NULLIF(p_data->>'destination', ''), 'debtor_settlement');
    IF v_dest NOT IN ('debtor_settlement', 'general_fund') THEN RAISE EXCEPTION 'جهة التسليم غير صالحة'; END IF;
    v_party := NULLIF(btrim(COALESCE(p_data->>'party', '')), '');
    IF v_party IS NULL THEN RAISE EXCEPTION 'اسم الجهة/الشخص المستلم مطلوب'; END IF;
    v_dest_acc   := CASE v_dest WHEN 'general_fund' THEN 'GENERAL_FUND' ELSE 'DEBTOR_SETTLEMENT' END;
    v_dest_label := CASE v_dest WHEN 'general_fund' THEN 'الصندوق الرئيسي' ELSE 'حساب تسوية العملاء' END;
    v_txrow := v_txrow || jsonb_build_object('expense_type', v_dest, 'details', v_party);
    v_entries := jsonb_build_array(
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', v_dest_acc,
        'debit', v_amt, 'credit', 0, 'description', 'تسليم عهدة إلى ' || v_dest_label || ' — ' || v_party),
      jsonb_build_object('voucher_number', v_voucher, 'date', v_date, 'account_id', 'AGT_' || v_me,
        'debit', 0, 'credit', v_amt, 'description', 'إخلاء عهدة ' || v_name || ' — تسليم إلى ' || v_dest_label));

  ELSE
    RAISE EXCEPTION 'نوع العملية غير مدعوم';
  END CASE;

  r := public.create_transaction_with_entries(v_txrow, v_entries);
  IF r->>'transaction_id' IS NULL THEN RAISE EXCEPTION 'تعذّر تسجيل العملية'; END IF;
  IF COALESCE((r->>'skipped')::boolean, false) THEN
    PERFORM hudhaifa_hr.ag_op_clear();
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'transaction_id', r->>'transaction_id');
  END IF;

  IF p_type = 'collection' AND v_debtor IS NOT NULL THEN
    PERFORM public.update_debtor_balance(v_debtor, v_amt);
  END IF;

  IF p_type = 'delivery' THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by, metadata)
    VALUES ('💰 تسليم عهدة وارد',
            'قام ' || v_name || ' بتسليم عهدة بمبلغ ' || hudhaifa_hr.ag_fmt(v_amt) || ' إلى حسابك. العملية مكتملة.',
            'success', jsonb_build_array(v_to::text), v_me, '[]'::jsonb, '[]'::jsonb,
            jsonb_build_object('transaction_id', r->>'transaction_id', 'type', 'direct_transfer', 'amount', v_amt));
  END IF;

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'transaction_id', r->>'transaction_id',
                            'voucher', v_voucher, 'ceiling_warning', v_warn);
END $$;

-- ── طلب عهدة من زميل ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_transfer_request(p_emp integer, p_to uuid, p_amount numeric, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; u record; v_name text; v_id uuid := gen_random_uuid();
        v_amt numeric := round(COALESCE(p_amount, 0), 2);
        v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  SELECT * INTO u FROM public.users WHERE id = v_me;
  v_name := COALESCE(u.display_name, u.username, 'مستخدم');
  IF v_amt <= 0 THEN RAISE EXCEPTION 'المبلغ يجب أن يكون رقماً موجباً'; END IF;
  IF p_to IS NULL OR p_to = v_me THEN RAISE EXCEPTION 'اختر المستخدم المطلوب منه'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_to AND is_active = TRUE) THEN
    RAISE EXCEPTION 'المستخدم غير موجود أو غير نشط';
  END IF;
  IF NOT hudhaifa_hr.ag_allowed(u.allowed_users, p_to) THEN
    RAISE EXCEPTION 'هذا المستخدم غير مسموح لك' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transfer_requests WHERE from_user_id = v_me AND to_user_id = p_to
             AND status = 'pending' AND amount = v_amt AND created_at > now() - interval '2 minutes') THEN
    RAISE EXCEPTION 'أُرسل طلب مماثل قبل قليل';
  END IF;

  INSERT INTO public.transfer_requests (id, from_user_id, to_user_id, amount, reason, status)
  VALUES (v_id, v_me, p_to, v_amt, v_reason, 'pending');

  INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by, metadata)
  VALUES ('📨 طلب عهدة',
          v_name || ' يطلب عهدة منك بمبلغ ' || hudhaifa_hr.ag_fmt(v_amt) || '. السبب: ' || COALESCE(v_reason, 'غير محدد'),
          'info', jsonb_build_array(p_to::text), v_me, '[]'::jsonb, '[]'::jsonb,
          jsonb_build_object('request_id', v_id, 'type', 'transfer_request', 'amount', v_amt));

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'request_id', v_id);
END $$;

-- ── رد المندوب على طلب وارد (هو المطلوب منه) ───────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_transfer_respond(p_emp integer, p_req uuid, p_accept boolean, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; v_to uuid; r jsonb;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  SELECT to_user_id INTO v_to FROM public.transfer_requests WHERE id = p_req;
  IF NOT FOUND THEN RAISE EXCEPTION 'طلب العهدة غير موجود'; END IF;
  IF v_to IS DISTINCT FROM v_me THEN
    RAISE EXCEPTION 'ليس لديك صلاحية للرد على هذا الطلب' USING ERRCODE = '42501';
  END IF;
  IF p_accept THEN r := hudhaifa_hr.ag_tr_accept(v_me, p_req);
  ELSE r := hudhaifa_hr.ag_tr_reject(v_me, p_req, p_reason);
  END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── بلاغ إيداع فاشل ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_failed_deposit(p_emp integer, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; u record; v_id uuid := gen_random_uuid(); v_bank uuid; v_amt numeric; v_date date; v_time time;
  v_acc text;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  SELECT * INTO u FROM public.users WHERE id = v_me;
  v_bank := NULLIF(p_data->>'bank_account_id', '')::uuid;
  v_amt  := round(COALESCE(NULLIF(p_data->>'amount', '')::numeric, 0), 2);
  v_date := NULLIF(p_data->>'date', '')::date;
  v_time := NULLIF(p_data->>'time', '')::time;
  IF v_bank IS NULL THEN RAISE EXCEPTION 'اختر الحساب البنكي'; END IF;
  IF v_amt <= 0 THEN RAISE EXCEPTION 'المبلغ يجب أن يكون رقماً موجباً'; END IF;
  IF v_date IS NULL THEN RAISE EXCEPTION 'التاريخ مطلوب'; END IF;
  IF v_date > (now() AT TIME ZONE 'Asia/Riyadh')::date THEN RAISE EXCEPTION 'التاريخ في المستقبل'; END IF;
  SELECT account_number INTO v_acc FROM public.bank_accounts WHERE id = v_bank;
  IF NOT FOUND THEN RAISE EXCEPTION 'الحساب البنكي غير موجود'; END IF;
  IF NOT hudhaifa_hr.ag_allowed(u.allowed_banks, v_bank) THEN
    RAISE EXCEPTION 'هذا الحساب البنكي غير مسموح لك' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.failed_deposits (id, date, time, bank_account_id, account_number, amount, agent_id,
      branch_name, branch_number, region, device_number, status)
  VALUES (v_id, v_date, v_time, v_bank,
      COALESCE(NULLIF(btrim(COALESCE(p_data->>'account_number','')), ''), v_acc), v_amt, v_me,
      NULLIF(btrim(COALESCE(p_data->>'branch_name','')), ''),
      NULLIF(btrim(COALESCE(p_data->>'branch_number','')), ''),
      NULLIF(btrim(COALESCE(p_data->>'region','')), ''),
      NULLIF(btrim(COALESCE(p_data->>'device_number','')), ''), 'pending');

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

-- ── إشعارات المندوب ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_notifications(p_emp integer, p_limit integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; r jsonb;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  SELECT COALESCE(jsonb_agg(x ORDER BY x.created_at DESC), '[]'::jsonb) INTO r FROM (
    SELECT n.id, n.title, n.body, n.type, n.metadata, n.created_at,
           (COALESCE(n.read_by, '[]'::jsonb) ? v_me::text) AS read
      FROM public.notifications n
     WHERE (n.target = '"all"'::jsonb OR n.target ? v_me::text)
       AND NOT (COALESCE(n.hidden_by, '[]'::jsonb) ? v_me::text)
     ORDER BY n.created_at DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)) x;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_notifications_read(p_emp integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; v_n integer;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  UPDATE public.notifications n
     SET read_by = COALESCE(n.read_by, '[]'::jsonb) || jsonb_build_array(v_me::text)
   WHERE (n.target = '"all"'::jsonb OR n.target ? v_me::text)
     AND NOT (COALESCE(n.read_by, '[]'::jsonb) ? v_me::text);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN v_n;
END $$;

-- ── الصلاحيات ──────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ag_ag_actor(integer)', 'ag_allowed(text[],uuid)',
    'ag_tr_accept(uuid,uuid)', 'ag_tr_reject(uuid,uuid,text)',
    'ag_op_transfer_approve(integer,uuid)', 'ag_op_transfer_reject(integer,uuid,text)',
    'ag_ag_tx(integer,text,numeric,jsonb)', 'ag_ag_transfer_request(integer,uuid,numeric,text)',
    'ag_ag_transfer_respond(integer,uuid,boolean,text)', 'ag_ag_failed_deposit(integer,jsonb)',
    'ag_ag_notifications(integer,integer)', 'ag_ag_notifications_read(integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hudhaifa_hr.' || f || ' FROM PUBLIC';
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'ag_op_transfer_approve(integer,uuid)', 'ag_op_transfer_reject(integer,uuid,text)',
    'ag_ag_tx(integer,text,numeric,jsonb)', 'ag_ag_transfer_request(integer,uuid,numeric,text)',
    'ag_ag_transfer_respond(integer,uuid,boolean,text)', 'ag_ag_failed_deposit(integer,jsonb)',
    'ag_ag_notifications(integer,integer)', 'ag_ag_notifications_read(integer)'] LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION hudhaifa_hr.' || f || ' TO hudhaifa_app';
  END LOOP;
END $$;
