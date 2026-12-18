-- إدارة المناديب — المرحلة الأولى (قراءة فقط)
-- عروض (views) في مخطط hudhaifa_hr فوق جداول نظام المناديب في public، بأعمدة آمنة فقط.
-- لا يُعدَّل أي شيء في مخطط public. رقم البطاقة الكامل والرقم السري لا يظهران إطلاقاً (آخر 4 أرقام فقط).
-- مالك العروض postgres (يتجاوز RLS)، ويُمنح hudhaifa_app صلاحية SELECT فقط عليها.
SET search_path = hudhaifa_hr;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_users AS
  SELECT id::text AS id, username, display_name, role, is_active,
    to_char(last_login AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_login, account_number,
    to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.users;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_companies AS
  SELECT id::text AS id, name, account_number FROM public.companies;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_bank_accounts AS
  SELECT id::text AS id, name, account_number, internal_account_number, company_id::text AS company_id,
    financial_ceiling::float8 AS financial_ceiling, reset_time::text AS reset_time, card_holder,
    CASE WHEN card_number IS NULL OR length(card_number) < 4 THEN NULL ELSE right(card_number, 4) END AS card_last4
  FROM public.bank_accounts;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_debtors AS
  SELECT id::text AS id, name, debt_amount::float8 AS debt_amount, region, phone, whatsapp, assigned_agents::text AS assigned_agents,
    to_char(updated_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS updated_at
  FROM public.debtors;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_transactions AS
  SELECT id::text AS id, type, amount::float8 AS amount, date::text AS date, time::text AS time,
    agent_id::text AS agent_id, company_id::text AS company_id, bank_account_id::text AS bank_account_id,
    customer_id::text AS customer_id, customer_name, from_agent_id::text AS from_agent_id, to_agent_id::text AS to_agent_id,
    expense_type, details, is_reversed, reverses_id::text AS reverses_id, approval_status, executed_by::text AS executed_by,
    to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.transactions;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_ledger AS
  SELECT id::text AS id, voucher_number, date::text AS date, account_id, debit::float8 AS debit, credit::float8 AS credit,
    description, reference_id::text AS reference_id,
    to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.account_ledger;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_balances AS
  SELECT account_id, balance::float8 AS balance,
    to_char(last_updated AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS last_updated
  FROM public.account_balances;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_failed_deposits AS
  SELECT id::text AS id, date::text AS date, time::text AS time, bank_account_id::text AS bank_account_id, account_number,
    amount::float8 AS amount, agent_id::text AS agent_id, status, refund_amount::float8 AS refund_amount, rejection_reason,
    branch_name, region, to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.failed_deposits;

CREATE OR REPLACE VIEW hudhaifa_hr.ag_transfer_requests AS
  SELECT id::text AS id, from_user_id::text AS from_user_id, to_user_id::text AS to_user_id, amount::float8 AS amount,
    reason, status, rejection_reason, to_char(created_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
  FROM public.transfer_requests;

-- جدول الربط (الكتابة الوحيدة، وهي في مخطط النظام فقط)
CREATE TABLE IF NOT EXISTS hudhaifa_hr.agent_links (
  agent_id   TEXT PRIMARY KEY,
  employee_id INTEGER NOT NULL UNIQUE REFERENCES hudhaifa_hr.employees(id) ON DELETE CASCADE,
  linked_by  INTEGER REFERENCES hudhaifa_hr.admin_users(id) ON DELETE SET NULL,
  linked_at  TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso()
);

DO $$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['ag_users','ag_companies','ag_bank_accounts','ag_debtors','ag_transactions','ag_ledger','ag_balances','ag_failed_deposits','ag_transfer_requests'] LOOP
    EXECUTE format('ALTER VIEW hudhaifa_hr.%I OWNER TO postgres', v);
    EXECUTE format('REVOKE ALL ON hudhaifa_hr.%I FROM PUBLIC', v);
    EXECUTE format('REVOKE ALL ON hudhaifa_hr.%I FROM anon, authenticated', v);
    EXECUTE format('GRANT SELECT ON hudhaifa_hr.%I TO hudhaifa_app', v);
  END LOOP;
END $$;
REVOKE ALL ON hudhaifa_hr.agent_links FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON hudhaifa_hr.agent_links TO hudhaifa_app;
