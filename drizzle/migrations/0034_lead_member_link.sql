-- Links a member-app interest lead to the member who raised it (converted_member_id keeps meaning "converted into").
ALTER TABLE leads ADD COLUMN IF NOT EXISTS member_id uuid;
DO $$ BEGIN
  ALTER TABLE leads ADD CONSTRAINT leads_member_id_members_id_fk FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_leads_member ON leads (member_id);
