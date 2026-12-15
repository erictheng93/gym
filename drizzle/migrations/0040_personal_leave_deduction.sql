ALTER TABLE salary_records ADD COLUMN IF NOT EXISTS personal_leave_deduction numeric(12,2);

-- Older generators recorded days even when they charged nothing. Replay only the
-- generator's deduction changes, excluding manual edits and preserving partial charges.
UPDATE salary_records s
SET personal_leave_deduction = coalesce((
  SELECT sum((a.new_values->>'deductions')::numeric - coalesce((a.old_values->>'deductions')::numeric, 0))
  FROM audit_logs a
  WHERE a.resource_type = 'salary_records' AND a.resource_id = s.id
    AND a.request_path = '/api/payroll/generate' AND a.action IN ('create', 'update')
    AND a.new_values ? 'deductions'
), 0)
WHERE s.status = 'PENDING' AND s.personal_leave_deduction IS NULL;
