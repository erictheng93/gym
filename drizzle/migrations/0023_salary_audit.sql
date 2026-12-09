ALTER TABLE salary_records
  ADD COLUMN IF NOT EXISTS approved_by_user_id uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS paid_by uuid REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS paid_by_user_id uuid REFERENCES users(id);
