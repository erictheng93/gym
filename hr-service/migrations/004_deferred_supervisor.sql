ALTER TABLE employee_refs ADD COLUMN IF NOT EXISTS pending_supervisor_external_id uuid;
CREATE INDEX IF NOT EXISTS employee_refs_pending_supervisor_idx ON employee_refs (pending_supervisor_external_id)
  WHERE pending_supervisor_external_id IS NOT NULL;
