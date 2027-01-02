-- ════════════════════════════════════════════════════════════════════
-- إدارة المناديب — الدفعة الثانية: الوظائف الإدارية الناقصة مقارنة بالتطبيق القديم
-- ────────────────────────────────────────────────────────────────────
-- • إرسال إشعار للمناديب (للكل أو لمناديب محددين) — كما في شاشة الإشعارات القديمة.
-- • الإيداعات الفاشلة: إضافة وتعديل وحذف آمن من الإدارة.
-- • تعديل اسم نوع المصروف (رمز الحساب لا يتغير).
-- • حذف آمن لحساب مندوب: فقط إن لم يكن له أي أثر (عمليات، قيود، رصيد،
--   إيداعات، تعيين لمدينين، سجل نشاط) — وإلا يُطلب إيقافه بدل الحذف.
-- • إعادة تعيين كلمة مرور مندوب في التطبيق القديم (للمدير فقط).
-- كل الدوال SECURITY DEFINER في hudhaifa_hr وتُنفَّذ بهوية حساب الإدارة المربوط
-- (ag_op_actor)، وتستدعي دوال النظام القديم كما هي (delete_auth_user،
-- admin_update_user_password). لا تعديل على أي كائن في مخطط public.
-- EXECUTE لدور hudhaifa_app فقط. قابل لإعادة التشغيل.
-- ════════════════════════════════════════════════════════════════════

-- ── إشعار للمناديب ─────────────────────────────────────────────────
-- p_target: "all" أو مصفوفة معرّفات مناديب
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_notify(p_admin integer, p_title text, p_body text, p_type text, p_target jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_actor uuid; v_title text := btrim(COALESCE(p_title, '')); v_body text := btrim(COALESCE(p_body, ''));
        v_type text := COALESCE(NULLIF(p_type, ''), 'info'); v_ids text[]; v_target jsonb; v_id uuid;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  IF v_title = '' THEN RAISE EXCEPTION 'العنوان مطلوب'; END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'النص مطلوب'; END IF;
  IF length(v_title) > 120 OR length(v_body) > 1000 THEN RAISE EXCEPTION 'النص طويل جداً'; END IF;
  IF v_type NOT IN ('info', 'warning', 'success', 'error') THEN RAISE EXCEPTION 'نوع الإشعار غير صالح'; END IF;
  IF jsonb_typeof(p_target) = 'string' AND p_target #>> '{}' = 'all' THEN
    v_target := to_jsonb('all'::text);
  ELSE
    v_ids := hudhaifa_hr.ag_md_arr(p_target);
    IF COALESCE(array_length(v_ids, 1), 0) = 0 THEN RAISE EXCEPTION 'اختر مندوباً واحداً على الأقل'; END IF;
    PERFORM hudhaifa_hr.ag_md_check_ids('agent', v_ids);
    v_target := to_jsonb(v_ids);
  END IF;
  INSERT INTO public.notifications (title, body, type, target, sender_id, read_by, hidden_by)
  VALUES (v_title, v_body, v_type, v_target, v_actor, '[]'::jsonb, '[]'::jsonb) RETURNING id INTO v_id;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', v_id,
    'recipients', CASE WHEN jsonb_typeof(v_target) = 'array' THEN jsonb_array_length(v_target) ELSE NULL END);
END $$;

-- ── الإيداعات الفاشلة ──────────────────────────────────────────────
-- p_data: { agent_id, bank_account_id, amount, date, time, account_number, branch_name, branch_number, region, device_number }
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_fd_save(p_admin integer, p_id uuid, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_agent uuid; v_bank uuid; v_amount numeric; v_date date; v_time time; v_acc text; f record; v_id uuid;
  t text;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  v_agent := NULLIF(p_data->>'agent_id', '')::uuid;
  v_bank := NULLIF(p_data->>'bank_account_id', '')::uuid;
  v_amount := round(NULLIF(p_data->>'amount', '')::numeric, 2);
  v_date := NULLIF(p_data->>'date', '')::date;
  t := NULLIF(btrim(COALESCE(p_data->>'time', '')), '');
  v_time := CASE WHEN t IS NULL THEN NULL ELSE t::time END;
  IF v_bank IS NULL THEN RAISE EXCEPTION 'الحساب البنكي مطلوب'; END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN RAISE EXCEPTION 'المبلغ مطلوب وأكبر من صفر'; END IF;
  IF v_date IS NULL THEN RAISE EXCEPTION 'التاريخ مطلوب'; END IF;
  IF v_date > hudhaifa_hr.ag_md_today() THEN RAISE EXCEPTION 'لا يمكن تسجيل إيداع بتاريخ مستقبلي'; END IF;
  IF v_agent IS NULL THEN RAISE EXCEPTION 'يجب تحديد المندوب'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = v_agent AND role = 'agent') THEN RAISE EXCEPTION 'المندوب غير موجود'; END IF;
  SELECT account_number INTO v_acc FROM public.bank_accounts WHERE id = v_bank;
  IF NOT FOUND THEN RAISE EXCEPTION 'الحساب البنكي غير موجود'; END IF;
  v_acc := COALESCE(NULLIF(btrim(COALESCE(p_data->>'account_number', '')), ''), v_acc);

  IF p_id IS NULL THEN
    INSERT INTO public.failed_deposits (date, time, bank_account_id, account_number, amount, agent_id, status,
                                        branch_name, branch_number, region, device_number)
    VALUES (v_date, v_time, v_bank, v_acc, v_amount, v_agent, 'pending',
            NULLIF(btrim(COALESCE(p_data->>'branch_name', '')), ''), NULLIF(btrim(COALESCE(p_data->>'branch_number', '')), ''),
            NULLIF(btrim(COALESCE(p_data->>'region', '')), ''), NULLIF(btrim(COALESCE(p_data->>'device_number', '')), ''))
    RETURNING id INTO v_id;
    PERFORM hudhaifa_hr.ag_op_clear();
    RETURN jsonb_build_object('success', true, 'id', v_id, 'created', true);
  END IF;

  SELECT * INTO f FROM public.failed_deposits WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الإيداع الفاشل غير موجود'; END IF;
  IF COALESCE(f.refund_amount, 0) > 0 OR f.status = 'refunded' THEN
    RAISE EXCEPTION 'لا يمكن تعديل إيداع بدأ استرداده — البيانات المالية مرتبطة بقيود الاسترداد';
  END IF;
  UPDATE public.failed_deposits SET date = v_date, time = v_time, bank_account_id = v_bank, account_number = v_acc,
    amount = v_amount, agent_id = v_agent,
    branch_name = NULLIF(btrim(COALESCE(p_data->>'branch_name', '')), ''), branch_number = NULLIF(btrim(COALESCE(p_data->>'branch_number', '')), ''),
    region = NULLIF(btrim(COALESCE(p_data->>'region', '')), ''), device_number = NULLIF(btrim(COALESCE(p_data->>'device_number', '')), ''),
    updated_at = now()
  WHERE id = p_id;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', p_id, 'created', false);
END $$;

-- الحذف الآمن: فقط لإيداع لم يُسترد منه شيء (لا قيود مرتبطة به). المُسترد يبقى في السجل.
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_fd_delete(p_admin integer, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE f record;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  SELECT * INTO f FROM public.failed_deposits WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الإيداع الفاشل غير موجود'; END IF;
  IF COALESCE(f.refund_amount, 0) > 0 THEN
    RAISE EXCEPTION 'لا يمكن حذف إيداع عليه استرداد — يبقى في السجل للمراجعة';
  END IF;
  IF f.status NOT IN ('pending', 'rejected', 'claimed') THEN
    RAISE EXCEPTION 'لا يمكن حذف إيداع في مرحلة «إجراءات البنك» — غيّر حالته أولاً';
  END IF;
  DELETE FROM public.failed_deposits WHERE id = p_id;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true);
END $$;

-- ── تعديل اسم نوع المصروف ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_expense_rename(p_admin integer, p_id uuid, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_name text := btrim(COALESCE(p_name, ''));
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  IF v_name = '' THEN RAISE EXCEPTION 'اسم نوع المصروف مطلوب'; END IF;
  IF length(v_name) > 80 THEN RAISE EXCEPTION 'الاسم طويل جداً'; END IF;
  IF EXISTS (SELECT 1 FROM public.expense_accounts WHERE lower(btrim(name)) = lower(v_name) AND id <> p_id) THEN
    RAISE EXCEPTION 'يوجد نوع مصروف بنفس الاسم';
  END IF;
  UPDATE public.expense_accounts SET name = v_name WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'نوع المصروف غير موجود'; END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', p_id);
END $$;

-- ── الحذف الآمن لحساب مندوب ────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_agent_delete(p_admin integer, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_actor uuid; v_acc text := 'AGT_' || p_id::text; r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_op_actor(p_admin);
  PERFORM 1 FROM public.users WHERE id = p_id AND role = 'agent' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'حساب المندوب غير موجود'; END IF;
  IF EXISTS (SELECT 1 FROM public.transactions WHERE p_id IN (agent_id, from_agent_id, to_agent_id, executed_by, reversed_by))
     OR EXISTS (SELECT 1 FROM public.account_ledger WHERE account_id = v_acc)
     OR EXISTS (SELECT 1 FROM public.failed_deposits WHERE agent_id = p_id) THEN
    RAISE EXCEPTION 'لا يمكن حذف مندوب له عمليات مسجّلة — أوقف الحساب بدلاً من ذلك ليبقى سجله';
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_balances WHERE account_id = v_acc AND abs(balance) >= 0.01) THEN
    RAISE EXCEPTION 'لا يمكن حذف مندوب رصيده غير صفري — أوقف الحساب بدلاً من ذلك';
  END IF;
  IF EXISTS (SELECT 1 FROM public.debtors WHERE assigned_agents ? p_id::text) THEN
    RAISE EXCEPTION 'المندوب مُعيَّن لعملاء مدينين — أزل التعيين أولاً أو أوقف الحساب';
  END IF;
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE user_id = p_id)
     OR EXISTS (SELECT 1 FROM public.notifications WHERE sender_id = p_id) THEN
    RAISE EXCEPTION 'للمندوب سجل نشاط في النظام — أوقف الحساب بدلاً من حذفه';
  END IF;
  UPDATE public.users SET allowed_users = array_remove(allowed_users, p_id::text)
  WHERE p_id::text = ANY (allowed_users);
  DELETE FROM public.account_balances WHERE account_id = v_acc;
  DELETE FROM hudhaifa_hr.agent_links WHERE agent_id = p_id::text;
  r := public.delete_auth_user(p_id);
  IF NOT COALESCE((r->>'success')::boolean, false) THEN
    RAISE EXCEPTION '%', COALESCE(r->>'error', 'تعذّر حذف الحساب');
  END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true);
END $$;

-- ── كلمة مرور المندوب في التطبيق القديم (للمدير فقط، كما في التطبيق القديم) ──
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_md_agent_password(p_admin integer, p_id uuid, p_password text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  PERFORM hudhaifa_hr.ag_op_actor(p_admin);
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_id AND role = 'agent') THEN
    RAISE EXCEPTION 'حساب المندوب غير موجود';
  END IF;
  IF length(COALESCE(p_password, '')) < 8 THEN RAISE EXCEPTION 'كلمة المرور يجب أن تكون 8 أحرف على الأقل'; END IF;
  r := public.admin_update_user_password(p_id, p_password);
  IF NOT COALESCE((r->>'success')::boolean, false) THEN
    RAISE EXCEPTION '%', COALESCE(r->>'error', 'تعذّر تغيير كلمة المرور');
  END IF;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true);
END $$;

-- ── الصلاحيات ──────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ag_md_notify(integer,text,text,text,jsonb)', 'ag_md_fd_save(integer,uuid,jsonb)', 'ag_md_fd_delete(integer,uuid)',
    'ag_md_expense_rename(integer,uuid,text)', 'ag_md_agent_delete(integer,uuid)', 'ag_md_agent_password(integer,uuid,text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hudhaifa_hr.' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION hudhaifa_hr.' || f || ' TO hudhaifa_app';
  END LOOP;
END $$;
