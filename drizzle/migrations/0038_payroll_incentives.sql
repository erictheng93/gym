ALTER TABLE salary_records
  ADD COLUMN IF NOT EXISTS calculated_bonus numeric(12,2),
  ADD COLUMN IF NOT EXISTS calculated_commission numeric(12,2),
  ADD COLUMN IF NOT EXISTS commission_carry numeric(12,2) NOT NULL DEFAULT 0;
