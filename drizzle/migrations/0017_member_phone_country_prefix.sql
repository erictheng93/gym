BEGIN;
LOCK TABLE members IN ACCESS EXCLUSIVE MODE;
-- PostgreSQL stores the generated expression with the column. Rebuild it and its unique index atomically.
ALTER TABLE members DROP COLUMN normalized_phone;
ALTER TABLE members ADD COLUMN normalized_phone text
  GENERATED ALWAYS AS (nullif(regexp_replace(regexp_replace(phone, '[[:space:]()-]', '', 'g'), '^[+]?886(9[0-9]{8})$', '0\1'), '')) STORED;

DO $$
DECLARE
  conflicts text;
BEGIN
  SELECT string_agg(codes, '; ') INTO conflicts
  FROM (
    SELECT string_agg(member_code, ', ' ORDER BY member_code) AS codes
    FROM members
    WHERE normalized_phone IS NOT NULL
    GROUP BY tenant_id, normalized_phone
    HAVING count(*) > 1
    LIMIT 20
  ) AS duplicates;
  IF conflicts IS NOT NULL THEN
    RAISE EXCEPTION 'Resolve duplicate member phones before retrying migration. Conflicting member codes: %', conflicts;
  END IF;
END $$;

UPDATE members
SET phone = normalized_phone
WHERE normalized_phone IS NOT NULL AND phone IS DISTINCT FROM normalized_phone;

CREATE UNIQUE INDEX IF NOT EXISTS members_tenant_normalized_phone_uidx
  ON members (tenant_id, normalized_phone);

COMMIT;
