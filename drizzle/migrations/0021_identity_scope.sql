UPDATE employees e SET tenant_id = b.tenant_id
FROM branches b WHERE e.tenant_id IS NULL AND e.branch_id = b.id AND b.tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS employees_tenant_code ON employees (tenant_id, employee_code);
CREATE UNIQUE INDEX IF NOT EXISTS users_tenant_email ON users (tenant_id, email);
CREATE UNIQUE INDEX IF NOT EXISTS users_platform_email ON users (email) WHERE tenant_id IS NULL;
ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_employee_code_unique;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_unique;
CREATE TABLE IF NOT EXISTS login_failures (
  source_key text PRIMARY KEY,
  user_id uuid CONSTRAINT login_failures_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE,
  member_credential_id uuid CONSTRAINT login_failures_member_credential_id_member_credentials_id_fk REFERENCES member_credentials(id) ON DELETE CASCADE,
  attempts integer NOT NULL,
  locked_until timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS login_failures_expiry ON login_failures(expires_at);
