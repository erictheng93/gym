BEGIN;
ALTER TABLE members ALTER COLUMN id_number TYPE text;
ALTER TABLE members DROP CONSTRAINT IF EXISTS members_id_number_encrypted;
ALTER TABLE members ADD CONSTRAINT members_id_number_encrypted
  CHECK (id_number ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$');
COMMIT;
