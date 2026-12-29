-- NULL follows the coach's current main branch, including after a transfer.
ALTER TABLE coach_availability
  ADD COLUMN IF NOT EXISTS teaching_branch_id uuid
  CONSTRAINT coach_availability_teaching_branch_id_branches_id_fk REFERENCES branches(id);
