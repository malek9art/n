-- ════════════════════════════════════════════════════════════════════
-- إدارة المناديب: مفضلة المندوب + الإقفال السنوي مع أرشيف محلي
-- ────────────────────────────────────────────────────────────────────
-- 1) hudhaifa_hr.agent_favorites: مفضلة كل مندوب في بوابته (شركة/عميل مدين/حساب بنكي).
-- 2) الإقفال السنوي (مثل perform_period_close في التطبيق القديم، لكن بأرصدة افتتاحية صفرية):
--    • ag_yc_preview  : ما سيُؤرشف ويُحذف، والأرصدة التي ستُصفَّر (أرقام مجمّعة فقط).
--    • ag_yc_export   : صفحات بيانات السنة لتنزيلها ملفاً محلياً عند المدير (بلا بيانات البطاقات).
--    • ag_yc_register : تسجيل بصمة الملف المنزَّل (SHA-256) وبصمة البيانات وقت التنزيل.
--    • ag_yc_close    : لا يعمل إلا بأرشيف مسجّل لنفس السنة والبيانات لم تتغير منذ تنزيله:
--        - يحفظ ملخص كل حساب في period_closings / monthly_summaries (كما يفعل التطبيق القديم)
--        - يحذف عمليات السنة وقيودها، والإيداعات الفاشلة المنتهية، وطلبات العهدة المنتهية،
--          والإشعارات وسجل التدقيق والإقفالات اليومية للسنة
--        - يصفّر الأرصدة: رصيد كل حساب = حركات ما بعد السنة فقط (والخيارات: ديون المدينين، الرصيد الافتتاحي للبنوك)
--        - يرسل أمر RESET_ALL_DATA لأجهزة التطبيق القديم لتمسح نسختها المحلية وتعيد التحميل
--      كله في معاملة واحدة: ينجح كاملاً أو لا يتغير شيء.
-- كل الدوال SECURITY DEFINER في hudhaifa_hr، وتتطلب حساب إدارة مربوطاً بدور admin في نظام المناديب.
-- EXECUTE لدور hudhaifa_app فقط. لا تعديل على تعريف أي كائن في مخطط public. قابل لإعادة التشغيل.
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS hudhaifa_hr.agent_favorites (
  employee_id  INTEGER NOT NULL REFERENCES hudhaifa_hr.employees(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('company', 'debtor', 'bank')),
  ref_id       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso(),
  PRIMARY KEY (employee_id, kind, ref_id)
);

CREATE TABLE IF NOT EXISTS hudhaifa_hr.ag_year_archives (
  id           TEXT PRIMARY KEY,
  year         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  bytes        INTEGER,
  fingerprint  TEXT NOT NULL,
  counts       TEXT,
  created_by   INTEGER,
  created_at   TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso(),
  closed_at    TEXT,
  close_result TEXT
);
CREATE INDEX IF NOT EXISTS idx_ag_year_archives_year ON hudhaifa_hr.ag_year_archives(year);

REVOKE ALL ON hudhaifa_hr.agent_favorites, hudhaifa_hr.ag_year_archives FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON hudhaifa_hr.agent_favorites, hudhaifa_hr.ag_year_archives FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON hudhaifa_hr.agent_favorites, hudhaifa_hr.ag_year_archives TO hudhaifa_app;

-- ── أدوات مشتركة ───────────────────────────────────────────────────
-- حساب إدارة مربوط بدور admin (مثل الإقفال في التطبيق القديم: للمدير فقط)
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_admin(p_admin integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v uuid;
BEGIN
  v := hudhaifa_hr.ag_op_actor(p_admin);
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = v AND role = 'admin' AND is_active) THEN
    PERFORM hudhaifa_hr.ag_op_clear();
    RAISE EXCEPTION 'الإقفال السنوي للمدير فقط — حسابك المربوط ليس بدور مدير في نظام المناديب' USING ERRCODE = '42501';
  END IF;
  RETURN v;
END $$;

-- نهاية السنة (أول يوم بعدها) بتوقيت الرياض، والتحقق أن السنة منتهية
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_end(p_year integer)
RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_year IS NULL OR p_year < 2020 OR p_year > 2100 THEN RAISE EXCEPTION 'السنة غير صالحة'; END IF;
  IF make_date(p_year + 1, 1, 1) > hudhaifa_hr.ag_md_today() THEN
    RAISE EXCEPTION 'لا يمكن إقفال سنة لم تنتهِ بعد';
  END IF;
  RETURN make_date(p_year + 1, 1, 1);
END $$;

-- بصمة بيانات السنة: تتغير إن أُضيف أو عُدّل أو حُذف أي سجل سيُؤرشف
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_fingerprint(p_end date)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
  SELECT md5(concat_ws('|',
    (SELECT count(*) || ':' || COALESCE(max(updated_at)::text, '') || ':' || COALESCE(sum(amount)::text, '') FROM public.transactions WHERE date < p_end),
    (SELECT count(*) || ':' || COALESCE(max(updated_at)::text, '') || ':' || COALESCE(sum(debit - credit)::text, '') FROM public.account_ledger WHERE date < p_end),
    (SELECT count(*) || ':' || COALESCE(max(updated_at)::text, '') FROM public.failed_deposits WHERE date < p_end),
    (SELECT count(*) || ':' || COALESCE(max(updated_at)::text, '') FROM public.transfer_requests WHERE created_at < (p_end::timestamp AT TIME ZONE 'Asia/Riyadh')),
    (SELECT count(*) FROM public.notifications WHERE created_at < (p_end::timestamp AT TIME ZONE 'Asia/Riyadh')),
    (SELECT count(*) FROM public.audit_logs WHERE "timestamp" < (p_end::timestamp AT TIME ZONE 'Asia/Riyadh')),
    (SELECT count(*) FROM public.daily_closings WHERE date < p_end),
    (SELECT count(*) || ':' || COALESCE(sum(balance)::text, '') || ':' || COALESCE(max(last_updated)::text, '') FROM public.account_balances),
    (SELECT COALESCE(sum(debt_amount)::text, '') FROM public.debtors),
    (SELECT COALESCE(sum(opening_balance)::text, '') FROM public.bank_accounts)))
$$;

-- ── المعاينة ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_preview(p_admin integer, p_year integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_end date; v_ts timestamptz; r jsonb;
BEGIN
  PERFORM hudhaifa_hr.ag_yc_admin(p_admin);
  v_end := hudhaifa_hr.ag_yc_end(p_year);
  v_ts := v_end::timestamp AT TIME ZONE 'Asia/Riyadh';
  WITH after AS (SELECT account_id, sum(debit - credit) AS net FROM public.account_ledger WHERE date >= v_end GROUP BY account_id),
  bal AS (SELECT b.account_id, b.balance, COALESCE(a.net, 0) AS new_balance FROM public.account_balances b LEFT JOIN after a ON a.account_id = b.account_id)
  SELECT jsonb_build_object(
    'year', p_year, 'period_end', (v_end - 1),
    'transactions', (SELECT count(*) FROM public.transactions WHERE date < v_end),
    'transactions_total', (SELECT COALESCE(sum(amount), 0) FROM public.transactions WHERE date < v_end),
    'transactions_kept', (SELECT count(*) FROM public.transactions WHERE date >= v_end),
    'first_date', (SELECT min(date) FROM public.transactions WHERE date < v_end),
    'ledger', (SELECT count(*) FROM public.account_ledger WHERE date < v_end),
    'failed_closed', (SELECT count(*) FROM public.failed_deposits WHERE date < v_end AND status IN ('refunded', 'rejected')),
    'failed_open_kept', (SELECT count(*) FROM public.failed_deposits WHERE date < v_end AND status NOT IN ('refunded', 'rejected')),
    'transfers', (SELECT count(*) FROM public.transfer_requests WHERE created_at < v_ts AND status <> 'pending'),
    'transfers_pending_kept', (SELECT count(*) FROM public.transfer_requests WHERE created_at < v_ts AND status = 'pending'),
    'pending_approvals', (SELECT count(*) FROM public.transactions WHERE date < v_end AND approval_status = 'pending'),
    'notifications', (SELECT count(*) FROM public.notifications WHERE created_at < v_ts),
    'audit_logs', (SELECT count(*) FROM public.audit_logs WHERE "timestamp" < v_ts),
    'daily_closings', (SELECT count(*) FROM public.daily_closings WHERE date < v_end),
    'balances_nonzero', (SELECT count(*) FROM bal WHERE abs(balance) >= 0.01),
    'balances_changed', (SELECT count(*) FROM bal WHERE abs(balance - new_balance) >= 0.01),
    'balances_by_type', (SELECT COALESCE(jsonb_object_agg(t, jsonb_build_object('n', n, 'total', total)), '{}'::jsonb) FROM (
        SELECT split_part(account_id, '_', 1) AS t, count(*) AS n, round(sum(balance), 2) AS total FROM bal WHERE abs(balance) >= 0.01 GROUP BY 1) x),
    'debtors_nonzero', (SELECT count(*) FROM public.debtors WHERE abs(COALESCE(debt_amount, 0)) >= 0.01),
    'debts_total', (SELECT round(COALESCE(sum(debt_amount), 0), 2) FROM public.debtors),
    'banks_opening_nonzero', (SELECT count(*) FROM public.bank_accounts WHERE abs(COALESCE(opening_balance, 0)) >= 0.01),
    'banks_opening_total', (SELECT round(COALESCE(sum(opening_balance), 0), 2) FROM public.bank_accounts),
    'fingerprint', hudhaifa_hr.ag_yc_fingerprint(v_end),
    'already_closed', EXISTS (SELECT 1 FROM hudhaifa_hr.ag_year_archives WHERE year = p_year AND closed_at IS NOT NULL)
  ) INTO r;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── التصدير (صفحات) ────────────────────────────────────────────────
-- p_part: transactions | ledger | failed_deposits | transfer_requests | notifications | audit_logs | daily_closings
--         | balances | companies | bank_accounts | debtors | users | expense_accounts | accounts
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_export(p_admin integer, p_year integer, p_part text, p_offset integer, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_end date; v_ts timestamptz; r jsonb; lim integer := LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 5000); off integer := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  PERFORM hudhaifa_hr.ag_yc_admin(p_admin);
  v_end := hudhaifa_hr.ag_yc_end(p_year);
  v_ts := v_end::timestamp AT TIME ZONE 'Asia/Riyadh';
  CASE p_part
    WHEN 'transactions' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.date, x.created_at, x.id), '[]') INTO r FROM (
        SELECT * FROM public.transactions WHERE date < v_end ORDER BY date, created_at, id OFFSET off LIMIT lim) x;
    WHEN 'ledger' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.date, x.created_at, x.id), '[]') INTO r FROM (
        SELECT * FROM public.account_ledger WHERE date < v_end ORDER BY date, created_at, id OFFSET off LIMIT lim) x;
    WHEN 'failed_deposits' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.date, x.id), '[]') INTO r FROM (
        SELECT * FROM public.failed_deposits WHERE date < v_end ORDER BY date, id OFFSET off LIMIT lim) x;
    WHEN 'transfer_requests' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at, x.id), '[]') INTO r FROM (
        SELECT * FROM public.transfer_requests WHERE created_at < v_ts ORDER BY created_at, id OFFSET off LIMIT lim) x;
    WHEN 'notifications' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at, x.id), '[]') INTO r FROM (
        SELECT id, title, body, type, target, sender_id, created_at FROM public.notifications WHERE created_at < v_ts ORDER BY created_at, id OFFSET off LIMIT lim) x;
    WHEN 'audit_logs' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x."timestamp", x.id), '[]') INTO r FROM (
        SELECT id, user_id, action, record_type, record_id, changed_fields, "timestamp" FROM public.audit_logs WHERE "timestamp" < v_ts ORDER BY "timestamp", id OFFSET off LIMIT lim) x;
    WHEN 'daily_closings' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.date, x.id), '[]') INTO r FROM (
        SELECT * FROM public.daily_closings WHERE date < v_end ORDER BY date, id OFFSET off LIMIT lim) x;
    WHEN 'balances' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.account_id), '[]') INTO r FROM (
        SELECT account_id, balance, last_updated FROM public.account_balances ORDER BY account_id OFFSET off LIMIT lim) x;
    WHEN 'companies' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.name), '[]') INTO r FROM (
        SELECT id, name, account_number FROM public.companies ORDER BY name OFFSET off LIMIT lim) x;
    WHEN 'bank_accounts' THEN -- بلا رقم البطاقة ولا رمزها
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.name), '[]') INTO r FROM (
        SELECT id, name, account_number, internal_account_number, company_id, financial_ceiling, opening_balance FROM public.bank_accounts ORDER BY name OFFSET off LIMIT lim) x;
    WHEN 'debtors' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.name), '[]') INTO r FROM (
        SELECT id, name, debt_amount, region, assigned_agents FROM public.debtors ORDER BY name OFFSET off LIMIT lim) x;
    WHEN 'users' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.display_name), '[]') INTO r FROM (
        SELECT id, username, display_name, role, account_number FROM public.users ORDER BY display_name OFFSET off LIMIT lim) x;
    WHEN 'expense_accounts' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.code), '[]') INTO r FROM (
        SELECT id, name, code FROM public.expense_accounts ORDER BY code OFFSET off LIMIT lim) x;
    WHEN 'accounts' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]') INTO r FROM (
        SELECT id, name, type FROM public.accounts ORDER BY id OFFSET off LIMIT lim) x;
    ELSE RAISE EXCEPTION 'جزء غير معروف';
  END CASE;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── تسجيل الأرشيف المنزَّل ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_register(p_admin integer, p_year integer, p_id text, p_sha text, p_bytes integer, p_fingerprint text, p_counts jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_end date;
BEGIN
  PERFORM hudhaifa_hr.ag_yc_admin(p_admin);
  v_end := hudhaifa_hr.ag_yc_end(p_year);
  IF p_sha !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'بصمة الملف غير صالحة'; END IF;
  IF p_fingerprint IS DISTINCT FROM hudhaifa_hr.ag_yc_fingerprint(v_end) THEN
    RAISE EXCEPTION 'تغيّرت البيانات أثناء التنزيل — نزّل النسخة الاحتياطية مرة أخرى';
  END IF;
  INSERT INTO hudhaifa_hr.ag_year_archives (id, year, sha256, bytes, fingerprint, counts, created_by)
  VALUES (p_id, p_year, p_sha, p_bytes, p_fingerprint, p_counts::text, p_admin);
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'id', p_id);
END $$;

-- ── الإقفال ────────────────────────────────────────────────────────
-- p_options: { zero_debts: bool, zero_bank_opening: bool }
CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_yc_close(p_admin integer, p_year integer, p_archive text, p_sha text, p_options jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid; v_end date; v_ts timestamptz; a record; v_closing uuid;
  n_tx integer; n_le integer; n_fd integer; n_tr integer; n_nt integer; n_au integer; n_dc integer; n_bal integer; n_deb integer := 0; n_bank integer := 0;
  v_zero_debts boolean := COALESCE((p_options->>'zero_debts')::boolean, false);
  v_zero_bank boolean := COALESCE((p_options->>'zero_bank_opening')::boolean, false);
  r jsonb;
BEGIN
  v_actor := hudhaifa_hr.ag_yc_admin(p_admin);
  v_end := hudhaifa_hr.ag_yc_end(p_year);
  v_ts := v_end::timestamp AT TIME ZONE 'Asia/Riyadh';

  SELECT * INTO a FROM hudhaifa_hr.ag_year_archives WHERE id = p_archive FOR UPDATE;
  IF NOT FOUND OR a.year <> p_year OR a.sha256 <> lower(COALESCE(p_sha, '')) THEN
    RAISE EXCEPTION 'النسخة الاحتياطية غير مطابقة — نزّلها وتحقق من الملف أولاً';
  END IF;
  IF a.closed_at IS NOT NULL THEN RAISE EXCEPTION 'نُفّذ هذا الإقفال من قبل'; END IF;
  IF a.created_at::timestamptz < now() - interval '24 hours' THEN
    RAISE EXCEPTION 'النسخة الاحتياطية أقدم من 24 ساعة — نزّل نسخة جديدة';
  END IF;

  -- قفل الجداول: لا تُسجَّل عمليات من التطبيقين أثناء الإقفال، ثم التحقق أن الأرشيف يطابق البيانات الحالية
  LOCK TABLE public.transactions, public.account_ledger, public.account_balances IN SHARE ROW EXCLUSIVE MODE;
  IF a.fingerprint IS DISTINCT FROM hudhaifa_hr.ag_yc_fingerprint(v_end) THEN
    RAISE EXCEPTION 'تغيّرت بيانات السنة بعد تنزيل النسخة الاحتياطية — نزّل نسخة جديدة ثم أعد المحاولة';
  END IF;
  IF EXISTS (SELECT 1 FROM public.transactions WHERE date < v_end AND approval_status = 'pending') THEN
    RAISE EXCEPTION 'توجد عمليات بانتظار الموافقة في السنة — اعتمدها أو ارفضها أولاً';
  END IF;

  -- سجل الإقفال وملخص كل حساب (كما في التطبيق القديم)
  SELECT count(*) INTO n_tx FROM public.transactions WHERE date < v_end;
  SELECT count(*) INTO n_le FROM public.account_ledger WHERE date < v_end;
  INSERT INTO public.period_closings (close_date, period_start, period_end, closed_by, transactions_deleted, ledger_entries_deleted, notes)
  VALUES (v_end - 1, make_date(p_year, 1, 1), v_end - 1, v_actor, n_tx, n_le,
          'إقفال سنوي ' || p_year || ' بأرصدة افتتاحية صفرية — أرشيف ' || a.sha256)
  RETURNING id INTO v_closing;
  INSERT INTO public.monthly_summaries (closing_id, period_start, period_end, account_id, opening_balance, total_debit, total_credit, closing_balance)
  SELECT v_closing, make_date(p_year, 1, 1), v_end - 1, k.account_id, 0, COALESCE(l.d, 0), COALESCE(l.c, 0), COALESCE(b.balance, 0)
  FROM (SELECT account_id FROM public.account_balances UNION SELECT account_id FROM public.account_ledger WHERE date < v_end) k
  LEFT JOIN (SELECT account_id, sum(debit) d, sum(credit) c FROM public.account_ledger WHERE date < v_end GROUP BY 1) l ON l.account_id = k.account_id
  LEFT JOIN public.account_balances b ON b.account_id = k.account_id;

  -- الحذف: القيود ثم العمليات
  DELETE FROM public.account_ledger WHERE date < v_end
     OR reference_id IN (SELECT id FROM public.transactions WHERE date < v_end);
  DELETE FROM public.transactions WHERE date < v_end;
  DELETE FROM public.failed_deposits WHERE date < v_end AND status IN ('refunded', 'rejected');
  GET DIAGNOSTICS n_fd = ROW_COUNT;
  DELETE FROM public.transfer_requests WHERE created_at < v_ts AND status <> 'pending';
  GET DIAGNOSTICS n_tr = ROW_COUNT;
  DELETE FROM public.notifications WHERE created_at < v_ts;
  GET DIAGNOSTICS n_nt = ROW_COUNT;
  DELETE FROM public.daily_closings WHERE date < v_end;
  GET DIAGNOSTICS n_dc = ROW_COUNT;

  -- تصفير الأرصدة: الرصيد الجديد = حركات ما بعد السنة فقط
  WITH after AS (SELECT account_id, sum(debit - credit) AS net FROM public.account_ledger GROUP BY account_id)
  UPDATE public.account_balances b SET balance = COALESCE((SELECT net FROM after WHERE after.account_id = b.account_id), 0), last_updated = now()
  WHERE b.balance IS DISTINCT FROM COALESCE((SELECT net FROM after WHERE after.account_id = b.account_id), 0);
  GET DIAGNOSTICS n_bal = ROW_COUNT;
  INSERT INTO public.account_balances (account_id, balance, last_updated)
  SELECT account_id, sum(debit - credit), now() FROM public.account_ledger
  WHERE account_id NOT IN (SELECT account_id FROM public.account_balances) GROUP BY account_id;

  IF v_zero_debts THEN
    UPDATE public.debtors SET debt_amount = 0 WHERE abs(COALESCE(debt_amount, 0)) >= 0.01;
    GET DIAGNOSTICS n_deb = ROW_COUNT;
  END IF;
  IF v_zero_bank THEN
    UPDATE public.bank_accounts SET opening_balance = 0 WHERE abs(COALESCE(opening_balance, 0)) >= 0.01;
    GET DIAGNOSTICS n_bank = ROW_COUNT;
  END IF;

  -- سجل التدقيق: حذف سجلات السنة، ثم ما ولّدته محفزات هذا الإقفال (آلاف الأسطر)، وتسجيل سطر ملخص واحد
  DELETE FROM public.audit_logs WHERE "timestamp" < v_ts;
  GET DIAGNOSTICS n_au = ROW_COUNT;
  -- محفزات التدقيق تكتب بوقت المعاملة NOW() وبهوية المنفِّذ: هذه سطور الإقفال نفسه فقط
  DELETE FROM public.audit_logs WHERE "timestamp" = now() AND user_id IS NOT DISTINCT FROM v_actor
     AND record_type IN ('transactions', 'debtors', 'bank_accounts');
  r := jsonb_build_object('success', true, 'year', p_year, 'closing_id', v_closing, 'transactions', n_tx, 'ledger', n_le,
    'failed_deposits', n_fd, 'transfer_requests', n_tr, 'notifications', n_nt, 'audit_logs', n_au, 'daily_closings', n_dc,
    'balances_reset', n_bal, 'debtors_zeroed', n_deb, 'banks_opening_zeroed', n_bank, 'archive_sha256', a.sha256);
  INSERT INTO public.audit_logs (id, user_id, action, record_type, record_id, changed_fields, "timestamp")
  VALUES (gen_random_uuid(), v_actor, 'delete', 'system', 'year_close_' || p_year, r, now());

  -- أجهزة التطبيق القديم تمسح نسختها المحلية وتعيد التحميل
  INSERT INTO public.system_commands (command, issued_by, note)
  VALUES ('RESET_ALL_DATA', v_actor, 'إقفال سنوي ' || p_year || ' — تحديث البيانات على كل الأجهزة');

  UPDATE hudhaifa_hr.ag_year_archives SET closed_at = hudhaifa_hr.now_iso(), close_result = r::text WHERE id = p_archive;
  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN r;
END $$;

-- ── الصلاحيات ──────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ag_yc_admin(integer)', 'ag_yc_end(integer)', 'ag_yc_fingerprint(date)', 'ag_yc_preview(integer,integer)',
    'ag_yc_export(integer,integer,text,integer,integer)', 'ag_yc_register(integer,integer,text,text,integer,text,jsonb)',
    'ag_yc_close(integer,integer,text,text,jsonb)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hudhaifa_hr.' || f || ' FROM PUBLIC';
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'ag_yc_preview(integer,integer)', 'ag_yc_export(integer,integer,text,integer,integer)',
    'ag_yc_register(integer,integer,text,text,integer,text,jsonb)', 'ag_yc_close(integer,integer,text,text,jsonb)'] LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION hudhaifa_hr.' || f || ' TO hudhaifa_app';
  END LOOP;
END $$;
