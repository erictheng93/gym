ALTER TABLE employee_refs ADD COLUMN IF NOT EXISTS source_updated_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'leave_balances'::regclass AND conname = 'leave_balances_valid_amounts') THEN
    ALTER TABLE leave_balances ADD CONSTRAINT leave_balances_valid_amounts CHECK (
      total_days IS NOT NULL AND carry_over_days IS NOT NULL AND pending_days IS NOT NULL AND used_days IS NOT NULL
      AND total_days >= 0 AND carry_over_days >= 0 AND pending_days >= 0 AND used_days >= 0
      AND pending_days + used_days <= total_days + carry_over_days
    ) NOT VALID;
  END IF;
END $$;
-- Reconcile historical balances before validating this constraint (deployment runbook).
