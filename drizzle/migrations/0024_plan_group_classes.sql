ALTER TABLE membership_plans ADD COLUMN IF NOT EXISTS includes_group_classes boolean NOT NULL DEFAULT true;
