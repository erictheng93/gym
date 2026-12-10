-- Decision 22: teaching materials are either public (published by management) or private to the creating coach.
-- Existing materials become private to their creator.
ALTER TABLE "teaching_materials" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT false NOT NULL;
