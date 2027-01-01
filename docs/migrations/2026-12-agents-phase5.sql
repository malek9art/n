-- ════════════════════════════════════════════════════════════════════
-- إدارة المناديب — المرحلة الخامسة: البيانات الأساسية والقيود والإقفال اليومي
-- ────────────────────────────────────────────────────────────────────
-- • حسابات المناديب: إنشاء من نظامنا فقط (سجل في public.users بدور agent بلا
--   حساب دخول في Supabase Auth — يعمل المندوب من بوابة الموظف)، تعديل الاسم،
--   التفعيل/الإيقاف، قيود الشركات/البنوك/الزملاء، رصيد افتتاحي، وربط بالملف الوظيفي.
-- • البنوك: الاسم ورقم الحساب والشركة والسقف ووقت التصفير فقط — بيانات البطاقة
--   (الرقم والرمز السري) لا تُقرأ ولا تُكتب هنا إطلاقاً.
-- • الشركات، المدينون (مع إشعارات التعيين كما في التطبيق القديم)، حسابات المصروفات.
-- • الحذف مسموح فقط لسجل بلا أي حركة مالية (أكثر تحفظاً من التطبيق القديم).
-- • القيد المحاسبي اليدوي المتوازن عبر create_transaction_with_entries، ويُرفض
--   القيد بتاريخ مستقبلي أو داخل يوم مُقفل.
-- • الإقفال اليومي عبر public.perform_daily_close (لقطة أرصدة — لا يحذف شيئاً).
--   الإقفال الدوري (الذي يحذف العمليات) غير مشمول عمداً.
-- • كل الدوال في مخطط hudhaifa_hr وتنفَّذ بهوية حساب الإدارة المربوط (ag_op_actor)،
--   فتبقى سجلات التدقيق في النظام القديم دقيقة. لا تعديل على أي كائن في public.
-- قابل لإعادة التشغيل (idempotent).
-- ════════════════════════════════════════════════════════════════════

-- ── عروض قراءة جديدة ──────────────────────────────────────────────
CREATE OR REPLACE VIEW hudhaifa_hr.ag_expense_accounts AS
  SELECT id::text AS id, name, code,
    to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.expense_accounts;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_daily_closings AS
  SELECT id::text AS id, date::text AS date, closing_data::text AS closing_data,
    to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.daily_closings;

REVOKE ALL ON hudhaifa_hr.ag_expense_accounts, hudhaifa_hr.ag_daily_closings FROM PUBLIC;
GRANT SELECT ON hudhaifa_hr.ag_expense_accounts, hudhaifa_hr.ag_daily_closings TO hudhaifa_app;

-- ── مساعدات داخلية (غير ممنوحة للتطبيق) ───────────────────────────

-- مصفوفة jsonb من النصوص → text[] (فارغة إن لم تكن مصفوفة)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_arr(p jsonb)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN jsonb_typeof(p) = 'array'
    THEN COALESCE(ARRAY(SELECT DISTINCT btrim(x) FROM jsonb_array_elements_text(p) x WHERE btrim(x) <> ''), '{}')
    ELSE '{}'::text[] END
$$;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_today()
RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT (now() AT TIME ZONE 'Asia/Riyadh')::date
$$;

-- يتحقق أن كل معرّف في المصفوفة موجود في الجدول المعني
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_check_ids(p_kind text, p_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v text; ok boolean;
BEGIN
  FOREACH v IN ARRAY COALESCE(p_ids, '{}') LOOP
    IF v !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'معرّف غير صالح في القائمة';
    END IF;
    ok := CASE p_kind
      WHEN 'company' THEN EXISTS (SELECT 1 FROM public.companies WHERE id = v::uuid)
      WHEN 'bank'    THEN EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = v::uuid)
      WHEN 'agent'   THEN EXISTS (SELECT 1 FROM public.users WHERE id = v::uuid AND role = 'agent')
      ELSE false END;
    IF NOT ok THEN
      RAISE EXCEPTION '%', CASE p_kind WHEN 'company' THEN 'شركة غير موجودة في القائمة'
        WHEN 'bank' THEN 'حساب بنكي غير موجود في القائمة' ELSE 'مندوب غير موجود في القائمة' END;
    END IF;
  END LOOP;
END $$;

-- ── حسابات المناديب ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_agent_save(p_admin integer, p_id uuid, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid; v_id uuid; v_name text; v_user text; v_acc text; v_open numeric; v_emp integer;
  v_comp text[]; v_bank text[]; v_users text[]; v_voucher text; v_today date; r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  v_name := btrim(COALESCE(p_data->>'display_name', ''));
  IF length(v_name) < 2 THEN RAISE EXCEPTION 'اسم المندوب مطلوب (حرفان على الأقل)'; END IF;
  IF length(v_name) > 80 THEN RAISE EXCEPTION 'اسم المندوب طويل جداً'; END IF;
  v_comp := hudhaifa_hr.ag_md_arr(p_data->'allowed_companies');
  v_bank := hudhaifa_hr.ag_md_arr(p_data->'allowed_banks');
  v_users := hudhaifa_hr.ag_md_arr(p_data->'allowed_users');
  PERFORM hudhaifa_hr.ag_md_check_ids('company', v_comp);
  PERFORM hudhaifa_hr.ag_md_check_ids('bank', v_bank);
  PERFORM hudhaifa_hr.ag_md_check_ids('agent', v_users);

  IF p_id IS NULL THEN
    v_user := lower(btrim(COALESCE(p_data->>'username', '')));
    IF v_user <> '' AND v_user !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$' THEN
      RAISE EXCEPTION 'اسم الدخول يجب أن يكون بصيغة بريد إلكتروني';
    END IF;
    IF v_user <> '' AND EXISTS (SELECT 1 FROM public.users WHERE lower(username) = v_user) THEN
      RAISE EXCEPTION 'اسم الدخول مستخدم مسبقاً';
    END IF;
    v_open := COALESCE(NULLIF(p_data->>'opening_balance', '')::numeric, 0);
    IF v_open < 0 THEN RAISE EXCEPTION 'الرصيد الافتتاحي لا يمكن أن يكون سالباً'; END IF;
    v_open := round(v_open, 2);
    v_emp := NULLIF(p_data->>'employee_id', '')::integer;
    IF v_emp IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM hudhaifa_hr.employees WHERE id = v_emp) THEN
        RAISE EXCEPTION 'الموظف غير موجود';
      END IF;
      IF EXISTS (SELECT 1 FROM hudhaifa_hr.agent_links WHERE employee_id = v_emp) THEN
        RAISE EXCEPTION 'هذا الموظف مربوط بحساب مندوب آخر';
      END IF;
    END IF;

    v_acc := public.generate_account_number('user');
    IF v_user = '' THEN v_user := lower(v_acc) || '@agents.hudhaifa.local'; END IF;
    INSERT INTO public.users (username, display_name, role, allowed_tabs, is_active, account_number,
                              allowed_companies, allowed_banks, allowed_users)
    VALUES (v_user, v_name, 'agent', '[]'::jsonb, TRUE, v_acc, v_comp, v_bank, v_users)
    RETURNING id INTO v_id;
    INSERT INTO public.account_balances (account_id, balance, last_updated)
    VALUES ('AGT_' || v_id::text, 0, now()) ON CONFLICT (account_id) DO NOTHING;

    IF v_open > 0 THEN
      v_today := hudhaifa_hr.ag_md_today();
      v_voucher := public.get_next_voucher_number();
      r := public.create_transaction_with_entries(
        jsonb_build_object('type', 'journal_entry', 'amount', v_open, 'date', v_today,
          'time', to_char(now() AT TIME ZONE 'Asia/Riyadh', 'HH24:MI:SS'),
          'agent_id', v_id, 'executed_by', v_actor, 'details', 'رصيد افتتاحي — ' || v_name),
        jsonb_build_array(
          jsonb_build_object('voucher_number', v_voucher, 'date', v_today, 'account_id', 'AGT_' || v_id::text,
            'debit', v_open, 'credit', 0, 'description', 'رصيد افتتاحي — ' || v_name),
          jsonb_build_object('voucher_number', v_voucher, 'date', v_today, 'account_id', 'CAPITAL_OPENING',
            'debit', 0, 'credit', v_open, 'description', 'رصيد افتتاحي — ' || v_name)));
      IF (r->>'transaction_id') IS NULL THEN RAISE EXCEPTION 'تعذّر تسجيل الرصيد الافتتاحي'; END IF;
    END IF;

    IF v_emp IS NOT NULL THEN
      INSERT INTO hudhaifa_hr.agent_links (agent_id, employee_id, linked_by) VALUES (v_id::text, v_emp, p_admin);
    END IF;
    PERFORM hudhaifa_hr.ag_op_clear();
    RETURN jsonb_build_object('success', true, 'id', v_id, 'account_number', v_acc, 'username', v_user, 'created', true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_id AND role = 'agent') THEN
    RAISE EXCEPTION 'حساب المندوب غير موجود';
  END IF;
  IF p_id::text = ANY (v_users) THEN RAISE EXCEPTION 'لا يمكن أن يكون المندوب ضمن قائمة زملائه'; END IF;
  UPDATE public.users SET display_name = v_name,
    is_active = CASE WHEN p_data ? 'is_active' THEN (p_data->>'is_active')::boolean ELSE is_active END,
    allowed_companies = v_comp, allowed_banks = v_bank, allowed_users = v_users, updated_at = now()
  WHERE id = p_id;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', p_id, 'created', false);
END $$;

-- ── الحسابات البنكية (بلا بيانات البطاقة) ──────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_bank_save(p_admin integer, p_id uuid, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_name text; v_num text; v_comp uuid; v_ceil numeric; v_reset time; v_id uuid;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  v_name := btrim(COALESCE(p_data->>'name', ''));
  IF v_name = '' THEN RAISE EXCEPTION 'اسم الحساب مطلوب'; END IF;
  v_ceil := NULLIF(p_data->>'financial_ceiling', '')::numeric;
  IF v_ceil IS NULL OR v_ceil < 1 THEN RAISE EXCEPTION 'السقف المالي مطلوب'; END IF;
  v_num := NULLIF(btrim(COALESCE(p_data->>'account_number', '')), '');
  v_comp := NULLIF(p_data->>'company_id', '')::uuid;
  IF v_comp IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.companies WHERE id = v_comp) THEN
    RAISE EXCEPTION 'الشركة غير موجودة';
  END IF;
  v_reset := COALESCE(NULLIF(p_data->>'reset_time', '')::time, '00:00'::time);
  IF v_num IS NOT NULL AND EXISTS (SELECT 1 FROM public.bank_accounts WHERE account_number = v_num
                                   AND (p_id IS NULL OR id <> p_id)) THEN
    RAISE EXCEPTION 'رقم الحساب مستخدم لحساب بنكي آخر';
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.bank_accounts (name, account_number, company_id, financial_ceiling, reset_time)
    VALUES (v_name, v_num, v_comp, round(v_ceil, 2), v_reset) RETURNING id INTO v_id;
  ELSE
    UPDATE public.bank_accounts SET name = v_name, account_number = v_num, company_id = v_comp,
      financial_ceiling = round(v_ceil, 2), reset_time = v_reset
    WHERE id = p_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'الحساب البنكي غير موجود'; END IF;
  END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', v_id, 'created', p_id IS NULL);
END $$;

-- ── الشركات ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_company_save(p_admin integer, p_id uuid, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_name text := btrim(COALESCE(p_name, '')); v_acc text; v_id uuid;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  IF v_name = '' THEN RAISE EXCEPTION 'اسم الشركة مطلوب'; END IF;
  IF EXISTS (SELECT 1 FROM public.companies WHERE lower(btrim(name)) = lower(v_name) AND (p_id IS NULL OR id <> p_id)) THEN
    RAISE EXCEPTION 'توجد شركة بنفس الاسم';
  END IF;
  IF p_id IS NULL THEN
    v_acc := public.generate_account_number('company');
    INSERT INTO public.companies (name, account_number, account_prefix)
    VALUES (v_name, v_acc, left(v_acc, 3)) RETURNING id INTO v_id;
  ELSE
    UPDATE public.companies SET name = v_name WHERE id = p_id RETURNING id, account_number INTO v_id, v_acc;
    IF v_id IS NULL THEN RAISE EXCEPTION 'الشركة غير موجودة'; END IF;
  END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', v_id, 'account_number', v_acc, 'created', p_id IS NULL);
END $$;

-- ── المدينون ───────────────────────────────────────────────────────
-- الإشعارات بنفس نصوص التطبيق القديم: تعيين جديد لكل مندوب مضاف، وإشعار يومي
-- واحد «تحديث أرصدة المديونين» عند تغيير مبلغ دين.
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_debtor_save(p_admin integer, p_id uuid, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid; v_name text; v_amt numeric; v_region text; v_agents text[]; v_prev text[] := '{}';
  v_prev_amt numeric; v_new text[]; v_id uuid; v_all jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  v_name := btrim(COALESCE(p_data->>'name', ''));
  IF v_name = '' THEN RAISE EXCEPTION 'الاسم مطلوب'; END IF;
  v_amt := round(COALESCE(NULLIF(p_data->>'debt_amount', '')::numeric, 0), 2);
  IF v_amt < 0 THEN RAISE EXCEPTION 'مبلغ الدين لا يمكن أن يكون سالباً'; END IF;
  v_region := NULLIF(btrim(COALESCE(p_data->>'region', '')), '');
  v_agents := hudhaifa_hr.ag_md_arr(p_data->'assigned_agents');
  PERFORM hudhaifa_hr.ag_md_check_ids('agent', v_agents);

  IF p_id IS NULL THEN
    INSERT INTO public.debtors (name, debt_amount, region, phone, whatsapp, website, assigned_agents)
    VALUES (v_name, v_amt, v_region, NULLIF(btrim(COALESCE(p_data->>'phone', '')), ''),
            NULLIF(btrim(COALESCE(p_data->>'whatsapp', '')), ''), NULLIF(btrim(COALESCE(p_data->>'website', '')), ''),
            to_jsonb(v_agents))
    RETURNING id INTO v_id;
  ELSE
    SELECT hudhaifa_hr.ag_md_arr(assigned_agents), debt_amount INTO v_prev, v_prev_amt
      FROM public.debtors WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'العميل المدين غير موجود'; END IF;
    UPDATE public.debtors SET name = v_name, debt_amount = v_amt, region = v_region,
      phone = NULLIF(btrim(COALESCE(p_data->>'phone', '')), ''), whatsapp = NULLIF(btrim(COALESCE(p_data->>'whatsapp', '')), ''),
      website = NULLIF(btrim(COALESCE(p_data->>'website', '')), ''), assigned_agents = to_jsonb(v_agents)
    WHERE id = p_id RETURNING id INTO v_id;
  END IF;

  v_new := ARRAY(SELECT x FROM unnest(v_agents) x WHERE NOT (x = ANY (COALESCE(v_prev, '{}'))));
  IF cardinality(v_new) > 0 THEN
    INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
    VALUES ('تم تعيينك لعميل مدين: ' || v_name,
            'لديك عميل مدين جديد مُعيَّن لك: ' || v_name || COALESCE(' — المنطقة: ' || v_region, ''),
            'info', to_jsonb(v_new), v_actor, '[]'::jsonb, '[]'::jsonb);
  END IF;

  IF p_id IS NOT NULL AND abs(v_amt - COALESCE(v_prev_amt, 0)) >= 0.01
     AND NOT EXISTS (SELECT 1 FROM public.notifications WHERE metadata->>'type' = 'debtors_daily_update'
                     AND (created_at AT TIME ZONE 'Asia/Riyadh')::date = hudhaifa_hr.ag_md_today()) THEN
    SELECT COALESCE(jsonb_agg(DISTINCT a), '[]'::jsonb) INTO v_all
      FROM public.debtors d, jsonb_array_elements_text(d.assigned_agents) a;
    IF jsonb_array_length(v_all) > 0 THEN
      INSERT INTO public.notifications (title, body, type, target, metadata, sender_id, read_by, hidden_by)
      VALUES ('📋 تحديث أرصدة المديونين', 'تم تحديث أرصدة العملاء المديونين يمكنك البدء بعملية التحصيل',
              'info', v_all, jsonb_build_object('type', 'debtors_daily_update'), v_actor, '[]'::jsonb, '[]'::jsonb);
    END IF;
  END IF;

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', v_id, 'created', p_id IS NULL, 'notified', cardinality(v_new));
END $$;

-- ── حسابات المصروفات (نفس توليد الرمز في التطبيق القديم) ─────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_expense_create(p_admin integer, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_name text := btrim(COALESCE(p_name, '')); v_code text; v_id uuid;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  IF v_name = '' THEN RAISE EXCEPTION 'اسم نوع المصروف مطلوب'; END IF;
  IF EXISTS (SELECT 1 FROM public.expense_accounts WHERE lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION 'يوجد نوع مصروف بنفس الاسم';
  END IF;
  v_code := upper(left(regexp_replace(regexp_replace(v_name, '[[:space:]\-–—]+', '_', 'g'), '[^A-Za-z0-9_؀-ۿ]', '', 'g'), 15))
            || '_' || left(md5(random()::text || clock_timestamp()::text), 4);
  INSERT INTO public.expense_accounts (name, code) VALUES (v_name, v_code) RETURNING id INTO v_id;
  INSERT INTO public.account_balances (account_id, balance, last_updated) VALUES ('EXP_' || v_code, 0, now())
  ON CONFLICT (account_id) DO NOTHING;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', v_id, 'code', v_code, 'account_id', 'EXP_' || v_code);
END $$;

-- ── الحذف: فقط لسجل بلا أي حركة مالية ──────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_delete(p_admin integer, p_kind text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_acc text; v_code text; v_n integer;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  IF p_kind = 'bank' THEN
    PERFORM 1 FROM public.bank_accounts WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الحساب البنكي غير موجود'; END IF;
    v_acc := 'BNK_' || p_id::text;
    IF EXISTS (SELECT 1 FROM public.transactions WHERE bank_account_id = p_id)
       OR EXISTS (SELECT 1 FROM public.failed_deposits WHERE bank_account_id = p_id) THEN
      RAISE EXCEPTION 'لا يمكن حذف حساب بنكي عليه عمليات — عدّله بدلاً من ذلك';
    END IF;
  ELSIF p_kind = 'company' THEN
    PERFORM 1 FROM public.companies WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'الشركة غير موجودة'; END IF;
    v_acc := 'COMP_' || p_id::text;
    IF EXISTS (SELECT 1 FROM public.bank_accounts WHERE company_id = p_id) THEN
      RAISE EXCEPTION 'لا يمكن حذف شركة مرتبطة بحسابات بنكية';
    END IF;
    IF EXISTS (SELECT 1 FROM public.transactions WHERE company_id = p_id) THEN
      RAISE EXCEPTION 'لا يمكن حذف شركة عليها عمليات';
    END IF;
  ELSIF p_kind = 'debtor' THEN
    PERFORM 1 FROM public.debtors WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'العميل المدين غير موجود'; END IF;
    v_acc := 'CUST_' || p_id::text;
    IF EXISTS (SELECT 1 FROM public.transactions WHERE customer_id = p_id) THEN
      RAISE EXCEPTION 'لا يمكن حذف عميل مدين عليه تحصيلات';
    END IF;
  ELSIF p_kind = 'expense' THEN
    SELECT code INTO v_code FROM public.expense_accounts WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'نوع المصروف غير موجود'; END IF;
    v_acc := 'EXP_' || v_code;
  ELSE
    RAISE EXCEPTION 'نوع غير صالح';
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_ledger WHERE account_id = v_acc) THEN
    RAISE EXCEPTION 'لا يمكن الحذف: يوجد قيود محاسبية على هذا الحساب';
  END IF;

  IF p_kind = 'bank' THEN DELETE FROM public.bank_accounts WHERE id = p_id;
  ELSIF p_kind = 'company' THEN DELETE FROM public.companies WHERE id = p_id;
  ELSIF p_kind = 'debtor' THEN DELETE FROM public.debtors WHERE id = p_id;
  ELSE DELETE FROM public.expense_accounts WHERE id = p_id; END IF;
  -- سجل الرصيد الذي أنشأه trigger الإدراج (تأكدنا أعلاه أنه بلا أي قيد في دفتر الأستاذ)
  DELETE FROM public.account_balances WHERE account_id = v_acc;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'balance_row_removed', v_n > 0);
END $$;

-- ── القيد المحاسبي اليدوي ──────────────────────────────────────────
-- p_data: { key uuid, date, description, lines: [{account_id, debit, credit}] }
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_journal(p_admin integer, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid; v_key uuid; v_date date; v_desc text; v_line jsonb; v_acc text; v_dr numeric; v_cr numeric;
  v_tdr numeric := 0; v_tcr numeric := 0; v_entries jsonb := '[]'::jsonb; v_agent uuid; v_voucher text;
  v_n integer := 0; v_closed date; r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  v_key := NULLIF(p_data->>'key', '')::uuid;
  IF v_key IS NULL THEN RAISE EXCEPTION 'مفتاح العملية مطلوب'; END IF;
  IF EXISTS (SELECT 1 FROM public.transactions WHERE idempotency_key = v_key) THEN
    PERFORM hudhaifa_hr.ag_op_clear();
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  v_date := COALESCE(NULLIF(p_data->>'date', '')::date, hudhaifa_hr.ag_md_today());
  IF v_date > hudhaifa_hr.ag_md_today() THEN RAISE EXCEPTION 'لا يمكن ترحيل قيد بتاريخ مستقبلي'; END IF;
  SELECT max(date) INTO v_closed FROM public.daily_closings;
  IF v_closed IS NOT NULL AND v_date <= v_closed THEN
    RAISE EXCEPTION 'لا يمكن ترحيل قيد بتاريخ يوم مُقفل (آخر إقفال: %)', v_closed;
  END IF;
  v_desc := NULLIF(btrim(COALESCE(p_data->>'description', '')), '');
  IF jsonb_typeof(p_data->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'سطور القيد مطلوبة'; END IF;
  IF jsonb_array_length(p_data->'lines') > 30 THEN RAISE EXCEPTION 'عدد سطور القيد كبير جداً'; END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_data->'lines') LOOP
    v_acc := btrim(COALESCE(v_line->>'account_id', ''));
    IF v_acc = '' THEN CONTINUE; END IF;
    v_dr := round(COALESCE(NULLIF(v_line->>'debit', '')::numeric, 0), 2);
    v_cr := round(COALESCE(NULLIF(v_line->>'credit', '')::numeric, 0), 2);
    IF v_dr < 0 OR v_cr < 0 THEN RAISE EXCEPTION 'المبالغ لا يمكن أن تكون سالبة'; END IF;
    IF v_dr > 0 AND v_cr > 0 THEN RAISE EXCEPTION 'كل سطر يجب أن يكون مدين أو دائن فقط، ليس كليهما'; END IF;
    IF v_dr = 0 AND v_cr = 0 THEN RAISE EXCEPTION 'أدخل مبلغاً مديناً أو دائناً لكل سطر'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.account_balances WHERE account_id = v_acc)
       AND v_acc NOT IN ('GENERAL_FUND', 'CAPITAL_OPENING')
       AND NOT (v_acc ~* '^AGT_[0-9a-f-]{36}$' AND EXISTS (SELECT 1 FROM public.users WHERE id = substr(v_acc, 5)::uuid)) THEN
      RAISE EXCEPTION 'الحساب % غير موجود في دليل الحسابات', v_acc;
    END IF;
    IF v_acc ~* '^AGT_' THEN
      IF v_cr > 0 AND v_agent IS NULL THEN v_agent := substr(v_acc, 5)::uuid; END IF;
    END IF;
    v_tdr := v_tdr + v_dr; v_tcr := v_tcr + v_cr; v_n := v_n + 1;
    v_entries := v_entries || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'debit', v_dr, 'credit', v_cr));
  END LOOP;
  IF v_n < 2 THEN RAISE EXCEPTION 'القيد يجب أن يحتوي سطرين على الأقل'; END IF;
  IF abs(v_tdr - v_tcr) > 0.01 THEN
    RAISE EXCEPTION 'القيد غير متوازن — المدين (%) ≠ الدائن (%)', hudhaifa_hr.ag_fmt(v_tdr), hudhaifa_hr.ag_fmt(v_tcr);
  END IF;
  IF (SELECT count(DISTINCT e->>'account_id') FROM jsonb_array_elements(v_entries) e) < 2 THEN
    RAISE EXCEPTION 'لا يمكن أن يكون طرفا القيد الحساب نفسه';
  END IF;
  IF v_agent IS NULL THEN
    SELECT substr(e->>'account_id', 5)::uuid INTO v_agent FROM jsonb_array_elements(v_entries) e
     WHERE e->>'account_id' ~* '^AGT_' LIMIT 1;
  END IF;

  v_voucher := public.get_next_voucher_number();
  SELECT jsonb_agg(e || jsonb_build_object('voucher_number', v_voucher, 'date', v_date,
                   'description', COALESCE(v_desc, 'قيد محاسبي يدوي')))
    INTO v_entries FROM jsonb_array_elements(v_entries) e;
  r := public.create_transaction_with_entries(
    jsonb_build_object('idempotency_key', v_key, 'type', 'journal_entry', 'amount', v_tdr, 'date', v_date,
      'time', to_char(now() AT TIME ZONE 'Asia/Riyadh', 'HH24:MI:SS'),
      'agent_id', COALESCE(v_agent, v_actor), 'executed_by', v_actor,
      'details', COALESCE(v_desc, 'قيد محاسبي يدوي')),
    v_entries);
  IF (r->>'transaction_id') IS NULL THEN RAISE EXCEPTION 'تعذّر ترحيل القيد'; END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'duplicate', COALESCE((r->>'skipped')::boolean, false),
                            'transaction_id', r->>'transaction_id', 'voucher', v_voucher, 'amount', v_tdr);
END $$;

-- ── الإقفال اليومي (مدير النظام فقط كما في التطبيق القديم) ──────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_daily_close(p_admin integer, p_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_actor uuid; r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = v_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'الإقفال اليومي مسموح لحساب «مدير النظام» فقط' USING ERRCODE = '42501';
  END IF;
  IF p_date IS NULL OR p_date > hudhaifa_hr.ag_md_today() THEN
    RAISE EXCEPTION 'لا يمكن إقفال يوم لم ينتهِ بعد';
  END IF;
  r := public.perform_daily_close(p_date);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── الصلاحيات ──────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ag_md_arr(jsonb)', 'ag_md_today()', 'ag_md_check_ids(text,text[])',
    'ag_md_agent_save(integer,uuid,jsonb)', 'ag_md_bank_save(integer,uuid,jsonb)', 'ag_md_company_save(integer,uuid,text)',
    'ag_md_debtor_save(integer,uuid,jsonb)', 'ag_md_expense_create(integer,text)', 'ag_md_delete(integer,text,uuid)',
    'ag_md_journal(integer,jsonb)', 'ag_md_daily_close(integer,date)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hudhaifa_hr.' || f || ' FROM PUBLIC';
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'ag_md_agent_save(integer,uuid,jsonb)', 'ag_md_bank_save(integer,uuid,jsonb)', 'ag_md_company_save(integer,uuid,text)',
    'ag_md_debtor_save(integer,uuid,jsonb)', 'ag_md_expense_create(integer,text)', 'ag_md_delete(integer,text,uuid)',
    'ag_md_journal(integer,jsonb)', 'ag_md_daily_close(integer,date)'] LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION hudhaifa_hr.' || f || ' TO hudhaifa_app';
  END LOOP;
END $$;
