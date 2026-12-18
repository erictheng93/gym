-- Run against the CI bootstrap database with its LEGACY employee. Leave the fixture unchanged.
BEGIN;
SET LOCAL TIME ZONE 'Asia/Taipei';
INSERT INTO promotion_records (employee_id, type, created_at, effective_date)
SELECT id, 'PROMOTION', CURRENT_DATE - 3, CURRENT_DATE + delta
FROM employees CROSS JOIN generate_series(-1, 1) AS delta WHERE employee_code = 'LEGACY';

-- db:push created the column, but no promotion has run yet.
\ir ../../drizzle/migrations/0041_promotion_applied_at.sql
DO $$ BEGIN
  IF EXISTS (SELECT FROM promotion_records WHERE applied_at IS NOT NULL) THEN
    RAISE EXCEPTION '0041 consumed pending promotions after db:push';
  END IF;
END $$;

-- A fixed-date rollout marked only older records.
SAVEPOINT existing_column;
UPDATE promotion_records SET applied_at = created_at WHERE effective_date < CURRENT_DATE;
\ir ../../drizzle/migrations/0041_promotion_applied_at.sql
DO $$ BEGIN
  IF (SELECT count(*) FROM promotion_records WHERE applied_at IS NULL) <> 2 THEN
    RAISE EXCEPTION '0041 consumed a live promotion during upgrade';
  END IF;
END $$;
ROLLBACK TO existing_column;

-- A first rollout handles historical rows through today. Reruns must leave new work alone.
ALTER TABLE promotion_records DROP COLUMN applied_at;
\ir ../../drizzle/migrations/0041_promotion_applied_at.sql
DO $$ BEGIN
  IF (SELECT count(*) FROM promotion_records WHERE applied_at IS NOT NULL) <> 2
    OR EXISTS (SELECT FROM promotion_records WHERE effective_date > CURRENT_DATE AND applied_at IS NOT NULL) THEN
    RAISE EXCEPTION '0041 backfilled the wrong effective dates';
  END IF;
END $$;
UPDATE promotion_records SET effective_date = CURRENT_DATE WHERE effective_date > CURRENT_DATE;
\ir ../../drizzle/migrations/0041_promotion_applied_at.sql
DO $$ BEGIN
  IF (SELECT count(*) FROM promotion_records WHERE applied_at IS NULL) <> 1 THEN
    RAISE EXCEPTION '0041 consumed a newly due promotion on rerun';
  END IF;
END $$;
ROLLBACK;
