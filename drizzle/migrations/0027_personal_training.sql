BEGIN;

CREATE TABLE IF NOT EXISTS coach_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL CONSTRAINT coach_availability_tenant_id_tenants_id_fk REFERENCES tenants(id),
  coach_id uuid NOT NULL CONSTRAINT coach_availability_coach_id_employees_id_fk REFERENCES employees(id) ON DELETE CASCADE,
  day_of_week integer NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_coach_availability_start ON coach_availability (coach_id, day_of_week, start_time);

CREATE TABLE IF NOT EXISTS coach_time_off (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL CONSTRAINT coach_time_off_tenant_id_tenants_id_fk REFERENCES tenants(id),
  coach_id uuid NOT NULL CONSTRAINT coach_time_off_coach_id_employees_id_fk REFERENCES employees(id) ON DELETE CASCADE,
  off_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_coach_time_off_date ON coach_time_off (coach_id, off_date);

CREATE TABLE IF NOT EXISTS pt_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL CONSTRAINT pt_sessions_tenant_id_tenants_id_fk REFERENCES tenants(id),
  branch_id uuid NOT NULL CONSTRAINT pt_sessions_branch_id_branches_id_fk REFERENCES branches(id),
  coach_id uuid NOT NULL CONSTRAINT pt_sessions_coach_id_employees_id_fk REFERENCES employees(id),
  member_id uuid NOT NULL CONSTRAINT pt_sessions_member_id_members_id_fk REFERENCES members(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL CONSTRAINT pt_sessions_contract_id_contracts_id_fk REFERENCES contracts(id),
  session_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'BOOKED',
  booked_by varchar(10) NOT NULL,
  count_deducted boolean NOT NULL DEFAULT false,
  attended_at timestamptz,
  attendance_corrected_at timestamptz,
  attendance_method varchar(10),
  cancelled_at timestamptz,
  cancel_reason text,
  cancelled_by_type varchar(10),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Databases that ran this file before the column existed get it here.
ALTER TABLE pt_sessions ADD COLUMN IF NOT EXISTS attendance_method varchar(10);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_coach_date ON pt_sessions (coach_id, session_date);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_member_date ON pt_sessions (member_id, session_date);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_contract ON pt_sessions (contract_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pt_sessions_booked_start ON pt_sessions (coach_id, session_date, start_time) WHERE status = 'BOOKED';

COMMIT;
