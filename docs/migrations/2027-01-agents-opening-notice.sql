-- ════════════════════════════════════════════════════════════════════
-- بوابة المندوب: الرصيد الافتتاحي بعد تصفير العمليات
-- عند فتح البوابة يُطلب من المندوب إدخال رصيد عهدته الافتتاحي كما في آخر رسالة في صندوقه
-- على مجموعة الواتساب، قبل تسجيل أي عملية. يُسجَّل مرة واحدة فقط كقيد:
--   مدين  AGT_<المندوب>        (عهدته)
--   دائن  CAPITAL_OPENING       (رأس المال — الأرصدة الافتتاحية)
-- كما يفعل إنشاء المندوب برصيد افتتاحي. ويُحفظ الإقرار بالمبلغ والتاريخ ورقم العملية.
-- في hudhaifa_hr فقط؛ EXECUTE والجدول لدور hudhaifa_app فقط. لا تعديل على تعريف أي كائن في public.
-- ════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS hudhaifa_hr.agent_notice_acks (
  employee_id    INTEGER NOT NULL REFERENCES hudhaifa_hr.employees(id) ON DELETE CASCADE,
  notice         TEXT NOT NULL,
  amount         NUMERIC,
  transaction_id TEXT,
  acked_at       TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso(),
  PRIMARY KEY (employee_id, notice)
);
REVOKE ALL ON hudhaifa_hr.agent_notice_acks FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON hudhaifa_hr.agent_notice_acks FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON hudhaifa_hr.agent_notice_acks TO hudhaifa_app;

CREATE OR REPLACE FUNCTION hudhaifa_hr.ag_ag_opening(p_emp integer, p_notice text, p_amount numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_me uuid; v_name text; v_amt numeric; v_today date; v_voucher text; v_tx text := NULL; r jsonb; v_details text;
BEGIN
  IF p_notice IS DISTINCT FROM 'opening-2027' THEN RAISE EXCEPTION 'تنبيه غير معروف'; END IF;
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'أدخل الرصيد الافتتاحي (صفر أو أكثر)'; END IF;
  IF p_amount > 100000000 THEN RAISE EXCEPTION 'المبلغ كبير جداً — راجع الرقم'; END IF;
  v_amt := round(p_amount, 2);
  v_me := hudhaifa_hr.ag_ag_actor(p_emp);
  SELECT COALESCE(NULLIF(display_name, ''), username) INTO v_name FROM public.users WHERE id = v_me;

  -- مرة واحدة فقط: الإدراج أولاً يمنع التسجيل المزدوج حتى مع طلبين متزامنين
  INSERT INTO hudhaifa_hr.agent_notice_acks (employee_id, notice, amount) VALUES (p_emp, p_notice, v_amt)
  ON CONFLICT (employee_id, notice) DO NOTHING;
  IF NOT FOUND THEN
    PERFORM hudhaifa_hr.ag_op_clear();
    RAISE EXCEPTION 'سجّلت رصيدك الافتتاحي من قبل — لتصحيحه تواصل مع الإدارة';
  END IF;

  IF v_amt > 0 THEN
    v_today := hudhaifa_hr.ag_md_today();
    v_voucher := public.get_next_voucher_number();
    v_details := 'رصيد افتتاحي (من صندوق الواتساب) — ' || v_name;
    r := public.create_transaction_with_entries(
      jsonb_build_object('type', 'journal_entry', 'amount', v_amt, 'date', v_today,
        'time', to_char(now() AT TIME ZONE 'Asia/Riyadh', 'HH24:MI:SS'),
        'agent_id', v_me, 'executed_by', v_me, 'details', v_details),
      jsonb_build_array(
        jsonb_build_object('voucher_number', v_voucher, 'date', v_today, 'account_id', 'AGT_' || v_me::text,
          'debit', v_amt, 'credit', 0, 'description', v_details),
        jsonb_build_object('voucher_number', v_voucher, 'date', v_today, 'account_id', 'CAPITAL_OPENING',
          'debit', 0, 'credit', v_amt, 'description', v_details)));
    v_tx := r->>'transaction_id';
    UPDATE hudhaifa_hr.agent_notice_acks SET transaction_id = v_tx WHERE employee_id = p_emp AND notice = p_notice;
  END IF;

  PERFORM hudhaifa_hr.ag_op_clear();
  RETURN jsonb_build_object('success', true, 'amount', v_amt, 'transaction_id', v_tx, 'voucher', v_voucher);
END $$;

REVOKE ALL ON FUNCTION hudhaifa_hr.ag_ag_opening(integer, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hudhaifa_hr.ag_ag_opening(integer, text, numeric) TO hudhaifa_app;
