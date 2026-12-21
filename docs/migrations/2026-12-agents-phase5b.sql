-- ════════════════════════════════════════════════════════════════════
-- إدارة المناديب — المرحلة التكميلية: إلغاء/تعديل العمليات وتسجيل الإدارة نيابة عن مندوب
-- ────────────────────────────────────────────────────────────────────
-- • ag_tx_build: منطق بناء العملية وقيودها (مستخرج حرفياً من ag_ag_tx في المرحلة
--   الرابعة) مع منفّذ ومندوب وتاريخ قابلة للتحديد. ag_ag_tx تبقى بنفس سلوكها.
-- • الإلغاء = قيد عكسي (لا حذف): نفس أثر reverse_transaction في النظام القديم
--   (قيود REV_ معكوسة، تحديث الأرصدة، is_reversed، سجل تدقيق)، مع إعادة مبلغ
--   تحصيل المدين إلى دينه، وإشعار مستلم التسليم.
-- • التعديل = إلغاء العملية الأصلية + تسجيل عملية جديدة بنفس الأطراف والقيم الجديدة.
-- • المندوب: عملياته هو (التي سجّلها بنفسه) في اليوم نفسه فقط.
--   الإدارة: أي عملية من الأنواع الستة في يوم غير مُقفل.
-- • لا تعديل أو إلغاء في يوم مُقفل، ولا لتسليم ناتج عن قبول طلب عهدة.
-- • دوال SECURITY DEFINER في hudhaifa_hr فقط؛ لا تعديل على أي كائن في public.
-- قابل لإعادة التشغيل (idempotent).
-- ════════════════════════════════════════════════════════════════════

-- ── مساعدات داخلية (غير ممنوحة للتطبيق) ───────────────────────────

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_type_label(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p WHEN 'collection' THEN 'تحصيل' WHEN 'deposit' THEN 'إيداع بنكي' WHEN 'bank_withdrawal' THEN 'سحب بنكي'
    WHEN 'expense' THEN 'مصروفات' WHEN 'delivery' THEN 'تسليم عهدة' WHEN 'external_handover' THEN 'تسليم عهدة خارجي'
    ELSE p END
$$;

-- آخر يوم مُقفل (أو NULL)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_last_closed()
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT max(date) FROM public.daily_closings
$$;

-- بناء العملية وقيودها (مستخرج من ag_ag_tx — نفس النصوص والقيود حرفياً)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_tx_build(p_exec uuid, p_agent uuid, p_type text, p_amount numeric, p_data jsonb,
                                                   p_date date, p_enforce boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_me uuid; u record; v_name text;
  v_amt numeric := round(COALESCE(p_amount, 0), 2);
  v_key uuid; v_tx uuid := gen_random_uuid(); v_voucher text;
  v_date date := p_date;
  v_time time := date_trunc('second', (now() AT TIME ZONE 'Asia/Riyadh')::time);
  v_details text := NULLIF(btrim(COALESCE(p_data->>'details', '')), '');
  v_company uuid; v_bank uuid; v_debtor uuid; v_to uuid;
  d record; b record; v_cust text; v_other text; v_exp text; v_dest text; v_dest_acc text;
  v_dest_label text; v_party text; v_notes text;
  v_txrow jsonb; v_entries jsonb; r jsonb; v_warn jsonb := NULL; v_used numeric;
BEGIN
  v_me := p_agent;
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
    'agent_id', v_me, 'date', v_date, 'time', v_time, 'executed_by', p_exec, 'sync_status', 'synced');

  IF p_type IN ('deposit', 'bank_withdrawal') THEN
    v_bank := NULLIF(p_data->>'bank_account_id', '')::uuid;
    IF v_bank IS NULL THEN
      RAISE EXCEPTION '%', CASE p_type WHEN 'deposit' THEN 'الحساب البنكي مطلوب للإيداع'
                                       ELSE 'الحساب البنكي مطلوب للسحب البنكي' END;
    END IF;
    SELECT * INTO b FROM public.bank_accounts WHERE id = v_bank;
    IF NOT FOUND THEN RAISE EXCEPTION 'الحساب البنكي غير موجود'; END IF;
    IF p_enforce AND NOT hudhaifa_hr.ag_allowed(u.allowed_banks, v_bank) THEN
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
      IF p_enforce AND NOT hudhaifa_hr.ag_allowed(u.allowed_companies, v_company) THEN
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
      IF p_enforce AND NOT (COALESCE(d.assigned_agents, '[]'::jsonb) ? v_me::text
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
    IF p_enforce AND NOT hudhaifa_hr.ag_allowed(u.allowed_users, v_to) THEN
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
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'transaction_id', r->>'transaction_id');
  END IF;

  IF p_type = 'collection' AND v_debtor IS NOT NULL THEN
    PERFORM public.update_debtor_balance(v_debtor, v_amt);
    -- create_transaction_with_entries لا يحفظ customer_id؛ نحفظه لربط التحصيل بالمدين (للإلغاء والتعديل)
    UPDATE public.transactions SET customer_id = v_debtor WHERE id = (r->>'transaction_id')::uuid AND customer_id IS NULL;
  END IF;

  IF p_type = 'delivery' THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by, metadata)
    VALUES ('💰 تسليم عهدة وارد',
            'قام ' || v_name || ' بتسليم عهدة بمبلغ ' || hudhaifa_hr.ag_fmt(v_amt) || ' إلى حسابك. العملية مكتملة.',
            'success', jsonb_build_array(v_to::text), p_exec, '[]'::jsonb, '[]'::jsonb,
            jsonb_build_object('transaction_id', r->>'transaction_id', 'type', 'direct_transfer', 'amount', v_amt));
  END IF;

  RETURN jsonb_build_object('success', true, 'transaction_id', r->>'transaction_id',
                            'voucher', v_voucher, 'ceiling_warning', v_warn);
END $$;

-- إلغاء عملية بقيد عكسي. p_notify: إشعار مستلم التسليم بالإلغاء.
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_tx_undo(p_exec uuid, p_tx uuid, p_notify boolean)
RETURNS public.transactions LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t public.transactions%ROWTYPE; e record; v_rev text; v_today date := hudhaifa_hr.ag_md_today();
  v_closed date := hudhaifa_hr.ag_last_closed(); v_name text; v_deb uuid; v_n integer;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_tx FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'العملية غير موجودة'; END IF;
  IF t.is_reversed THEN RAISE EXCEPTION 'هذه العملية ملغاة أو معكوسة مسبقاً'; END IF;
  IF t.approval_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'لا يمكن تعديل أو إلغاء عملية غير معتمدة (الحالة: %)', t.approval_status;
  END IF;
  IF t.type NOT IN ('collection', 'deposit', 'bank_withdrawal', 'expense', 'delivery', 'external_handover') THEN
    RAISE EXCEPTION 'هذا النوع من العمليات لا يُعدّل ولا يُلغى من هنا';
  END IF;
  IF v_closed IS NOT NULL AND (t.date <= v_closed OR v_today <= v_closed) THEN
    RAISE EXCEPTION 'لا يمكن تعديل أو إلغاء عملية في يوم مُقفل (آخر إقفال: %)', v_closed;
  END IF;
  -- تحصيل من مدين: النظام القديم لا يحفظ customer_id، فنحدده بالاسم (يجب أن يكون فريداً)
  IF t.type = 'collection' AND t.company_id IS NULL AND t.customer_id IS NULL THEN
    SELECT min(id::text)::uuid, count(*) INTO v_deb, v_n FROM public.debtors WHERE name = t.customer_name;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'تعذّر تحديد العميل المدين لهذه العملية بدقة — اعكسها من سجل العمليات وعدّل دين العميل يدوياً';
    END IF;
    t.customer_id := v_deb;
  END IF;
  IF t.type = 'delivery' AND t.idempotency_key IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.transfer_requests WHERE id = t.idempotency_key) THEN
    RAISE EXCEPTION 'هذا التسليم ناتج عن قبول طلب عهدة ولا يُعدّل أو يُلغى من هنا';
  END IF;

  v_rev := 'REV_' || p_tx::text;
  FOR e IN SELECT * FROM public.account_ledger WHERE reference_id = p_tx ORDER BY created_at LOOP
    INSERT INTO public.account_ledger (voucher_number, date, account_id, debit, credit, description, reference_id)
    VALUES (v_rev, v_today, e.account_id, e.credit, e.debit, 'عكس: ' || COALESCE(e.description, ''), p_tx);
    UPDATE public.account_balances SET balance = balance + e.credit - e.debit, last_updated = now()
     WHERE account_id = e.account_id;
  END LOOP;
  UPDATE public.transactions SET is_reversed = TRUE, reversed_by = p_exec, updated_at = now() WHERE id = p_tx;
  INSERT INTO public.audit_logs (user_id, action, record_type, record_id, old_value, new_value)
  VALUES (p_exec, 'update', 'transaction', p_tx::text, jsonb_build_object('is_reversed', FALSE),
          jsonb_build_object('is_reversed', TRUE, 'reversed_by', p_exec, 'via', 'hudhaifa_hr'));

  -- تحصيل من مدين: يعود المبلغ إلى دينه (العكس في النظام القديم لا يعيده)
  IF t.type = 'collection' AND t.customer_id IS NOT NULL THEN
    UPDATE public.debtors SET debt_amount = COALESCE(debt_amount, 0) + t.amount, updated_at = now() WHERE id = t.customer_id;
  END IF;

  IF p_notify AND t.type = 'delivery' AND t.to_agent_id IS NOT NULL THEN
    SELECT COALESCE(display_name, username) INTO v_name FROM public.users WHERE id = t.agent_id;
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by, metadata)
    VALUES ('↩️ أُلغي تسليم عهدة',
            'أُلغي تسليم العهدة من ' || COALESCE(v_name, 'المندوب') || ' بمبلغ ' || hudhaifa_hr.ag_fmt(t.amount)
              || ' بتاريخ ' || t.date::text || '، وعاد المبلغ إلى عهدته.',
            'warning', jsonb_build_array(t.to_agent_id::text), p_exec, '[]'::jsonb, '[]'::jsonb,
            jsonb_build_object('transaction_id', p_tx, 'type', 'transfer_cancelled', 'amount', t.amount));
  END IF;
  RETURN t;
END $$;

-- بيانات إعادة بناء العملية بالقيم الجديدة (نفس الأطراف)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_tx_redo_data(t public.transactions, p_details text, p_key uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'key', p_key,
    'company_id', CASE WHEN t.type = 'collection' AND t.customer_id IS NULL THEN t.company_id END,
    'debtor_id', CASE WHEN t.type = 'collection' THEN t.customer_id END,
    'customer_name', CASE WHEN t.type = 'collection' AND t.customer_id IS NULL THEN t.customer_name END,
    'bank_account_id', CASE WHEN t.type IN ('deposit', 'bank_withdrawal') THEN t.bank_account_id END,
    'to_user_id', CASE WHEN t.type = 'delivery' THEN t.to_agent_id END,
    'expense_type', CASE WHEN t.type = 'expense' THEN t.expense_type END,
    'destination', CASE WHEN t.type = 'external_handover' THEN t.expense_type END,
    'party', CASE WHEN t.type = 'external_handover' THEN COALESCE(p_details, t.details) END,
    'details', CASE WHEN t.type <> 'external_handover' THEN COALESCE(p_details, NULLIF(t.details, '')) END))
$$;

-- ── المندوب (من بوابة الموظف) ──────────────────────────────────────

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_tx(p_emp integer, p_type text, p_amount numeric, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; r jsonb;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  r := hudhaifa_hr.ag_tx_build(v_me, v_me, p_type, p_amount, p_data, hudhaifa_hr.ag_md_today(), TRUE);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- تحقق مشترك: عملية سجّلها المندوب بنفسه اليوم
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_own_today(p_me uuid, p_tx uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record;
BEGIN
  SELECT agent_id, executed_by, date INTO t FROM public.transactions WHERE id = p_tx;
  IF NOT FOUND THEN RAISE EXCEPTION 'العملية غير موجودة'; END IF;
  IF t.agent_id IS DISTINCT FROM p_me OR t.executed_by IS DISTINCT FROM p_me THEN
    RAISE EXCEPTION 'يمكنك تعديل أو إلغاء العمليات التي سجّلتها أنت فقط' USING ERRCODE = '42501';
  END IF;
  IF t.date IS DISTINCT FROM hudhaifa_hr.ag_md_today() THEN
    RAISE EXCEPTION 'يمكنك تعديل أو إلغاء عمليات اليوم فقط — تواصل مع الإدارة لما قبل ذلك';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_cancel(p_emp integer, p_tx uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; t public.transactions%ROWTYPE;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  PERFORM hudhaifa_hr.ag_ag_own_today(v_me, p_tx);
  t := hudhaifa_hr.ag_tx_undo(v_me, p_tx, TRUE);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'transaction_id', p_tx, 'type', t.type, 'amount', t.amount);
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_edit(p_emp integer, p_tx uuid, p_amount numeric, p_details text, p_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; t public.transactions%ROWTYPE; r jsonb;
BEGIN
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  IF p_key IS NULL THEN RAISE EXCEPTION 'مفتاح العملية مطلوب'; END IF;
  IF EXISTS (SELECT 1 FROM public.transactions WHERE idempotency_key = p_key) THEN
    PERFORM hudhaifa_hr.ag_op_clear();
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  PERFORM hudhaifa_hr.ag_ag_own_today(v_me, p_tx);
  t := hudhaifa_hr.ag_tx_undo(v_me, p_tx, FALSE);
  r := hudhaifa_hr.ag_tx_build(v_me, v_me, t.type, p_amount,
         hudhaifa_hr.ag_tx_redo_data(t, NULLIF(btrim(COALESCE(p_details, '')), ''), p_key), hudhaifa_hr.ag_md_today(), TRUE);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r || jsonb_build_object('replaced', p_tx, 'old_amount', t.amount);
END $$;

-- ── الإدارة (من لوحة التحكم، بهوية حساب الإدارة المربوط) ──────────────

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_tx(p_admin integer, p_agent uuid, p_type text, p_amount numeric,
                                                p_data jsonb, p_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_actor uuid; v_actor_name text; v_date date; v_closed date := hudhaifa_hr.ag_last_closed(); r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_agent AND role = 'agent' AND is_active = TRUE) THEN
    RAISE EXCEPTION 'المندوب غير موجود أو غير نشط';
  END IF;
  v_date := COALESCE(p_date, hudhaifa_hr.ag_md_today());
  IF v_date > hudhaifa_hr.ag_md_today() THEN RAISE EXCEPTION 'لا يمكن تسجيل عملية بتاريخ مستقبلي'; END IF;
  IF v_closed IS NOT NULL AND v_date <= v_closed THEN
    RAISE EXCEPTION 'لا يمكن تسجيل عملية بتاريخ يوم مُقفل (آخر إقفال: %)', v_closed;
  END IF;
  r := hudhaifa_hr.ag_tx_build(v_actor, p_agent, p_type, p_amount, p_data, v_date, FALSE);
  IF NOT COALESCE((r->>'duplicate')::boolean, false) THEN
    SELECT COALESCE(display_name, username) INTO v_actor_name FROM public.users WHERE id = v_actor;
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by, metadata)
    VALUES ('📝 عملية مسجّلة باسمك',
            COALESCE(v_actor_name, 'الإدارة') || ' سجّل عملية ' || hudhaifa_hr.ag_type_label(p_type) || ' بمبلغ '
              || hudhaifa_hr.ag_fmt(round(p_amount, 2)) || ' باسمك بتاريخ ' || v_date::text || '.',
            'info', jsonb_build_array(p_agent::text), v_actor, '[]'::jsonb, '[]'::jsonb,
            jsonb_build_object('transaction_id', r->>'transaction_id', 'type', 'admin_entry', 'amount', round(p_amount, 2)));
  END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_op_edit(p_admin integer, p_tx uuid, p_amount numeric, p_date date,
                                                  p_details text, p_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_actor uuid; v_actor_name text; t public.transactions%ROWTYPE; v_date date; v_closed date := hudhaifa_hr.ag_last_closed(); r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  IF p_key IS NULL THEN RAISE EXCEPTION 'مفتاح العملية مطلوب'; END IF;
  IF EXISTS (SELECT 1 FROM public.transactions WHERE idempotency_key = p_key) THEN
    PERFORM hudhaifa_hr.ag_op_clear();
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  t := hudhaifa_hr.ag_tx_undo(v_actor, p_tx, FALSE);
  v_date := COALESCE(p_date, t.date);
  IF v_date > hudhaifa_hr.ag_md_today() THEN RAISE EXCEPTION 'لا يمكن نقل العملية إلى تاريخ مستقبلي'; END IF;
  IF v_closed IS NOT NULL AND v_date <= v_closed THEN
    RAISE EXCEPTION 'لا يمكن نقل العملية إلى يوم مُقفل (آخر إقفال: %)', v_closed;
  END IF;
  r := hudhaifa_hr.ag_tx_build(v_actor, t.agent_id, t.type, p_amount,
         hudhaifa_hr.ag_tx_redo_data(t, NULLIF(btrim(COALESCE(p_details, '')), ''), p_key), v_date, FALSE);
  SELECT COALESCE(display_name, username) INTO v_actor_name FROM public.users WHERE id = v_actor;
  INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by, metadata)
  VALUES ('✏️ عُدّلت عملية باسمك',
          COALESCE(v_actor_name, 'الإدارة') || ' عدّل عملية ' || hudhaifa_hr.ag_type_label(t.type) || ' بتاريخ ' || t.date::text
            || ' من ' || hudhaifa_hr.ag_fmt(t.amount) || ' إلى ' || hudhaifa_hr.ag_fmt(round(p_amount, 2)) || '.',
          'info', jsonb_build_array(t.agent_id::text), v_actor, '[]'::jsonb, '[]'::jsonb,
          jsonb_build_object('transaction_id', r->>'transaction_id', 'replaced', p_tx, 'type', 'admin_edit'));
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r || jsonb_build_object('replaced', p_tx, 'old_amount', t.amount);
END $$;

-- ── الصلاحيات ──────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ag_type_label(text)', 'ag_last_closed()', 'ag_tx_build(uuid,uuid,text,numeric,jsonb,date,boolean)',
    'ag_tx_undo(uuid,uuid,boolean)', 'ag_tx_redo_data(public.transactions,text,uuid)', 'ag_ag_own_today(uuid,uuid)',
    'ag_ag_tx(integer,text,numeric,jsonb)', 'ag_ag_cancel(integer,uuid)', 'ag_ag_edit(integer,uuid,numeric,text,uuid)',
    'ag_op_tx(integer,uuid,text,numeric,jsonb,date)', 'ag_op_edit(integer,uuid,numeric,date,text,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hudhaifa_hr.' || f || ' FROM PUBLIC';
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'ag_ag_tx(integer,text,numeric,jsonb)', 'ag_ag_cancel(integer,uuid)', 'ag_ag_edit(integer,uuid,numeric,text,uuid)',
    'ag_op_tx(integer,uuid,text,numeric,jsonb,date)', 'ag_op_edit(integer,uuid,numeric,date,text,uuid)'] LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION hudhaifa_hr.' || f || ' TO hudhaifa_app';
  END LOOP;
END $$;
