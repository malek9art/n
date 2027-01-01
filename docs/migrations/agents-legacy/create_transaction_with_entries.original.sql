CREATE OR REPLACE FUNCTION public.create_transaction_with_entries(p_transaction jsonb, p_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_transaction_id  UUID;
  v_idempotency_key UUID;
  v_existing_id     UUID;
  v_entry           JSONB;
  v_entry_id        UUID;
BEGIN
  v_idempotency_key := NULLIF(p_transaction->>'idempotency_key', '')::UUID;

  IF v_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_existing_id
    FROM public.transactions
    WHERE idempotency_key = v_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'transaction_id', v_existing_id,
        'skipped',        true,
        'reason',         'already_exists'
      );
    END IF;
  END IF;

  v_transaction_id := COALESCE(
    NULLIF(p_transaction->>'id', '')::UUID,
    gen_random_uuid()
  );

  INSERT INTO public.transactions (
    id,
    idempotency_key,
    type,
    amount,
    agent_id,
    company_id,
    bank_account_id,
    customer_name,
    expense_type,
    expense_account_id,
    details,
    date,
    time,
    from_agent_id,
    to_agent_id,
    executed_by,
    sync_status,
    created_at,
    updated_at
  ) VALUES (
    v_transaction_id,
    v_idempotency_key,
    p_transaction->>'type',
    (p_transaction->>'amount')::NUMERIC,
    NULLIF(p_transaction->>'agent_id',          '')::UUID,
    NULLIF(p_transaction->>'company_id',        '')::UUID,
    NULLIF(p_transaction->>'bank_account_id',   '')::UUID,
    p_transaction->>'customer_name',
    p_transaction->>'expense_type',
    NULLIF(p_transaction->>'expense_account_id','')::UUID,
    p_transaction->>'details',
    NULLIF(p_transaction->>'date', '')::DATE,
    NULLIF(p_transaction->>'time', '')::TIME,
    NULLIF(p_transaction->>'from_agent_id',     '')::UUID,
    NULLIF(p_transaction->>'to_agent_id',       '')::UUID,
    NULLIF(p_transaction->>'executed_by',       '')::UUID,
    COALESCE(p_transaction->>'sync_status', 'synced'),
    COALESCE(
      NULLIF(p_transaction->>'created_at', '')::TIMESTAMPTZ,
      NOW()
    ),
    NOW()
  );

  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_entries) LOOP

    v_entry_id := COALESCE(
      NULLIF(v_entry->>'id', '')::UUID,
      gen_random_uuid()
    );

    INSERT INTO public.account_ledger (
      id,
      voucher_number,
      date,
      account_id,
      debit,
      credit,
      description,
      reference_id
    ) VALUES (
      v_entry_id,
      v_entry->>'voucher_number',
      (v_entry->>'date')::DATE,
      v_entry->>'account_id',
      COALESCE((v_entry->>'debit')::NUMERIC,  0),
      COALESCE((v_entry->>'credit')::NUMERIC, 0),
      v_entry->>'description',
      v_transaction_id
    )
    ON CONFLICT (id) DO NOTHING;

    IF FOUND THEN
      INSERT INTO public.account_balances (account_id, balance, last_updated)
      VALUES (
        v_entry->>'account_id',
        COALESCE((v_entry->>'debit')::NUMERIC, 0)
          - COALESCE((v_entry->>'credit')::NUMERIC, 0),
        NOW()
      )
      ON CONFLICT (account_id) DO UPDATE
        SET balance      = public.account_balances.balance
                           + COALESCE((v_entry->>'debit')::NUMERIC,  0)
                           - COALESCE((v_entry->>'credit')::NUMERIC, 0),
            last_updated = NOW();
    END IF;

  END LOOP;

  RETURN jsonb_build_object(
    'transaction_id', v_transaction_id,
    'skipped',        false
  );

EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_existing_id
    FROM public.transactions
    WHERE idempotency_key = v_idempotency_key
    LIMIT 1;

    RETURN jsonb_build_object(
      'transaction_id', COALESCE(v_existing_id, v_transaction_id),
      'skipped',        true,
      'reason',         'unique_violation'
    );

  WHEN invalid_text_representation THEN
    RETURN jsonb_build_object(
      'transaction_id', NULL,
      'skipped',        true,
      'reason',         'invalid_uuid_format'
    );
END;
$function$;
-- الصلاحيات الأصلية: EXECUTE لـ PUBLIC و authenticated و service_role و postgres
GRANT EXECUTE ON FUNCTION public.create_transaction_with_entries(jsonb, jsonb) TO PUBLIC;
