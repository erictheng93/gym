-- UI redesign data: campaign cost/attribution, lead timeline values, issue status history, weekly targets.
-- Idempotent, like the other hand-written upgrade scripts in this folder (schema.ts is the source for db:push).
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS actual_cost numeric(12, 2);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_leads_campaign ON leads (campaign_id);

ALTER TABLE lead_activities
    ADD COLUMN IF NOT EXISTS old_value varchar(100),
    ADD COLUMN IF NOT EXISTS new_value varchar(100);

CREATE TABLE IF NOT EXISTS issue_status_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issue_id uuid NOT NULL REFERENCES issue_reports(id) ON DELETE CASCADE,
    from_status varchar(20),
    to_status varchar(20) NOT NULL,
    note text,
    changed_by uuid REFERENCES employees(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_issue_status_logs_issue ON issue_status_logs (issue_id, created_at);

CREATE TABLE IF NOT EXISTS member_weekly_targets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    target_days integer NOT NULL DEFAULT 3,
    target_minutes integer NOT NULL DEFAULT 150,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_member_weekly_targets_member ON member_weekly_targets (member_id);

-- Link staff accounts to their employee record. Approvals, attendance and "my" HR data
-- read users.employee_id; older data only set employees.user_id.
UPDATE users u SET employee_id = e.id
FROM employees e
WHERE e.user_id = u.id AND u.employee_id IS NULL;

-- Job-title permissions: the admin app reads { module: { create, read, update, delete } }.
-- Older data stored a flat shape ({"all": true}, {"members": true}), which grants nothing there.
-- Least privilege: a flat module `true` becomes create/read/update WITHOUT delete; only
-- {"all": true} (general manager) gets delete. Grant delete afterwards in 職位管理 if needed.
-- Rows with no boolean at the top level are already in the new shape and are left alone,
-- so this is safe to run twice.
UPDATE job_titles j SET permissions_config = (
    SELECT COALESCE(jsonb_object_agg(m.name,
        CASE WHEN j.permissions_config->>'all' = 'true'
             THEN '{"create": true, "read": true, "update": true, "delete": true}'::jsonb
             ELSE '{"create": true, "read": true, "update": true}'::jsonb END), '{}'::jsonb)
    FROM (VALUES ('members'), ('contracts'), ('payments'), ('plans'), ('employees'),
                 ('branches'), ('checkin'), ('hr'), ('reports'), ('settings')) AS m(name)
    WHERE j.permissions_config->>'all' = 'true'
       OR j.permissions_config->>m.name = 'true'
       OR (m.name = 'branches' AND j.permissions_config->>'branch' = 'true')
       OR (m.name = 'checkin' AND j.permissions_config->>'checkIn' = 'true')
)
WHERE jsonb_typeof(j.permissions_config) = 'object'
  AND EXISTS (SELECT 1 FROM jsonb_each(j.permissions_config) kv WHERE jsonb_typeof(kv.value) = 'boolean');
