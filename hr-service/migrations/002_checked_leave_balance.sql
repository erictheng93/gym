ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS balance_allocations jsonb;

CREATE OR REPLACE FUNCTION update_leave_balance(
  p_employee_id uuid, p_leave_type varchar, p_year integer,
  p_pending_delta numeric, p_used_delta numeric
) RETURNS TABLE (success boolean, message text, new_pending numeric, new_used numeric)
LANGUAGE sql AS $$
  WITH updated AS (
    UPDATE leave_balances SET
      pending_days = pending_days + p_pending_delta,
      used_days = used_days + p_used_delta,
      updated_at = now()
    WHERE employee_id = p_employee_id AND leave_type = p_leave_type AND year = p_year
      AND pending_days + p_pending_delta >= 0 AND used_days + p_used_delta >= 0
      AND pending_days + p_pending_delta + used_days + p_used_delta <= total_days + coalesce(carry_over_days, 0)
    RETURNING pending_days, used_days
  )
  SELECT true, 'Balance updated'::text, pending_days, used_days FROM updated
  UNION ALL
  SELECT false, 'Missing balance or invalid adjustment'::text, 0::numeric, 0::numeric
  WHERE NOT EXISTS (SELECT FROM updated);
$$;
