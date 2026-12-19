CREATE OR REPLACE FUNCTION public.get_pending_approvals()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_role TEXT;
  v_result      JSONB;
BEGIN
  SELECT role INTO v_caller_role
  FROM public.users WHERE id = auth.uid() AND is_active = TRUE;

  IF v_caller_role NOT IN ('admin','admin_assistant') THEN
    RAISE EXCEPTION 'صلاحية مرفوضة';
  END IF;

  SELECT jsonb_agg(
    jsonb_build_object(
      'id',           t.id,
      'type',         t.type,
      'amount',       t.amount,
      'date',         t.date,
      'agent_name',   u.display_name,
      'agent_id',     t.agent_id,
      'details',      t.details,
      'created_at',   t.created_at
    ) ORDER BY t.created_at DESC
  )
  INTO v_result
  FROM public.transactions t
  LEFT JOIN public.users u ON u.id = t.agent_id
  WHERE t.approval_status = 'pending';

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$
;
