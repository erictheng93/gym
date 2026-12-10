-- Decision 22: teaching materials are either public (published by management) or private to the creating coach.
-- Every coach could see every material before this, so existing rows stay visible as public; new rows default to private.
ALTER TABLE "teaching_materials" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT true NOT NULL;
ALTER TABLE "teaching_materials" ALTER COLUMN "is_public" SET DEFAULT false;
