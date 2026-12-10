BEGIN;
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS actor_type varchar(20),
  ADD COLUMN IF NOT EXISTS operation_id uuid,
  ADD COLUMN IF NOT EXISTS reverts_operation_id uuid,
  DROP CONSTRAINT IF EXISTS audit_logs_tenant_id_tenants_id_fk,
  DROP CONSTRAINT IF EXISTS audit_logs_employee_id_employees_id_fk,
  DROP CONSTRAINT IF EXISTS audit_logs_branch_id_branches_id_fk;
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_date ON audit_logs(tenant_id, created_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON audit_logs(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_operation ON audit_logs(operation_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_reverts_operation ON audit_logs(reverts_operation_id);
COMMIT;
