BEGIN;

CREATE TABLE IF NOT EXISTS employee_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL CONSTRAINT employee_branches_tenant_id_tenants_id_fk REFERENCES tenants(id),
  employee_id uuid NOT NULL CONSTRAINT employee_branches_employee_id_employees_id_fk REFERENCES employees(id) ON DELETE CASCADE,
  other_branch_id uuid NOT NULL CONSTRAINT employee_branches_other_branch_id_branches_id_fk REFERENCES branches(id),
  can_teach boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_employee_branches ON employee_branches (employee_id, other_branch_id);
CREATE INDEX IF NOT EXISTS idx_employee_branches_branch ON employee_branches (other_branch_id);

CREATE TABLE IF NOT EXISTS member_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL CONSTRAINT member_branches_tenant_id_tenants_id_fk REFERENCES tenants(id),
  member_id uuid NOT NULL CONSTRAINT member_branches_member_id_members_id_fk REFERENCES members(id) ON DELETE CASCADE,
  other_branch_id uuid NOT NULL CONSTRAINT member_branches_other_branch_id_branches_id_fk REFERENCES branches(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_member_branches ON member_branches (member_id, other_branch_id);

COMMIT;
