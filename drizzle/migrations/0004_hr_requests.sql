ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS supervisor_id uuid CONSTRAINT employees_supervisor_id_employees_id_fk REFERENCES employees(id);
ALTER TABLE leave_requests
    ADD COLUMN IF NOT EXISTS balance_allocations jsonb,
    ADD COLUMN IF NOT EXISTS days_requested numeric(6,2),
    ADD COLUMN IF NOT EXISTS is_half_day boolean DEFAULT false,
    ADD COLUMN IF NOT EXISTS half_day_type varchar(2),
    ADD COLUMN IF NOT EXISTS submitted_at timestamptz DEFAULT now(),
    ADD COLUMN IF NOT EXISTS approved_at timestamptz,
    ADD COLUMN IF NOT EXISTS approval_notes text;

CREATE TABLE IF NOT EXISTS leave_balances (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL CONSTRAINT leave_balances_employee_id_employees_id_fk REFERENCES employees(id),
    year integer NOT NULL, leave_type varchar NOT NULL,
    total_days numeric NOT NULL DEFAULT 0, used_days numeric NOT NULL DEFAULT 0,
    pending_days numeric NOT NULL DEFAULT 0, carried_over_days numeric NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS leave_balances_employee_year_type ON leave_balances(employee_id, year, leave_type);
CREATE TABLE IF NOT EXISTS makeup_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL CONSTRAINT makeup_requests_employee_id_employees_id_fk REFERENCES employees(id), branch_id uuid NOT NULL CONSTRAINT makeup_requests_branch_id_branches_id_fk REFERENCES branches(id),
    target_date date NOT NULL, makeup_type varchar NOT NULL,
    requested_check_in time, requested_check_out time, reason text NOT NULL,
    request_status varchar NOT NULL DEFAULT 'PENDING', approver_id uuid CONSTRAINT makeup_requests_approver_id_employees_id_fk REFERENCES employees(id),
    approval_notes text, approved_at timestamptz, submitted_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leave_approval_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(),
    leave_request_id uuid NOT NULL CONSTRAINT leave_approval_logs_leave_request_id_leave_requests_id_fk REFERENCES leave_requests(id),
    action_by uuid NOT NULL CONSTRAINT leave_approval_logs_action_by_employees_id_fk REFERENCES employees(id), action varchar NOT NULL,
    previous_status varchar, new_status varchar NOT NULL, notes text
);
CREATE TABLE IF NOT EXISTS makeup_approval_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(),
    makeup_request_id uuid NOT NULL CONSTRAINT makeup_approval_logs_makeup_request_id_makeup_requests_id_fk REFERENCES makeup_requests(id),
    action_by uuid NOT NULL CONSTRAINT makeup_approval_logs_action_by_employees_id_fk REFERENCES employees(id), action varchar NOT NULL,
    previous_status varchar, new_status varchar NOT NULL, notes text
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='leave_balances'::regclass AND conname='leave_balances_valid_amounts') THEN
        ALTER TABLE leave_balances ADD CONSTRAINT leave_balances_valid_amounts CHECK (
            total_days >= 0 AND carried_over_days >= 0 AND pending_days >= 0 AND used_days >= 0
            AND pending_days + used_days <= total_days + carried_over_days
        ) NOT VALID;
    END IF;
END $$;
-- Reconcile historical balances before validating this constraint (deployment runbook).

CREATE TABLE IF NOT EXISTS member_oauth_states (
    state varchar(64) PRIMARY KEY, purpose varchar(8) NOT NULL, provider varchar(20) NOT NULL,
    member_id uuid, tenant_id uuid, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_oauth_states_expiry ON member_oauth_states(expires_at);
CREATE TABLE IF NOT EXISTS member_revoked_sessions (id varchar(64) PRIMARY KEY, expires_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS idx_member_revoked_sessions_expiry ON member_revoked_sessions(expires_at);

-- Preserve OAuth profiles created by the historical Phase 8 schema.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='member_social_accounts'::regclass AND attname='name' AND NOT attisdropped)
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='member_social_accounts'::regclass AND attname='display_name' AND NOT attisdropped) THEN
        ALTER TABLE member_social_accounts RENAME COLUMN name TO display_name;
    END IF;
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='member_social_accounts'::regclass AND attname='raw_data' AND NOT attisdropped)
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='member_social_accounts'::regclass AND attname='raw_profile' AND NOT attisdropped) THEN
        ALTER TABLE member_social_accounts RENAME COLUMN raw_data TO raw_profile;
    END IF;
    IF EXISTS (SELECT FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
        WHERE a.attrelid='member_social_accounts'::regclass AND a.attname='provider' AND t.typtype='e') THEN
        ALTER TABLE member_social_accounts ALTER COLUMN provider TYPE varchar(20) USING lower(provider::text);
    END IF;
END $$;


CREATE TABLE IF NOT EXISTS app_spent_refresh_tokens (
    id varchar(64) PRIMARY KEY, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_spent_refresh_tokens_expiry ON app_spent_refresh_tokens(expires_at);
