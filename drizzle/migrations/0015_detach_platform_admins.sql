BEGIN;
UPDATE employees SET user_id = NULL
WHERE user_id IN (SELECT id FROM users WHERE role = 'super_admin');

DELETE FROM sessions WHERE user_id IN (
  SELECT id FROM users WHERE role = 'super_admin' AND (tenant_id IS NOT NULL OR employee_id IS NOT NULL)
);

UPDATE users SET tenant_id = NULL, employee_id = NULL, token_version = token_version + 1
WHERE role = 'super_admin' AND (tenant_id IS NOT NULL OR employee_id IS NOT NULL);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_platform_detached;
ALTER TABLE users ADD CONSTRAINT users_platform_detached
  CHECK (role <> 'super_admin' OR (tenant_id IS NULL AND employee_id IS NULL));
COMMIT;
