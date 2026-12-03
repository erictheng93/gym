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
