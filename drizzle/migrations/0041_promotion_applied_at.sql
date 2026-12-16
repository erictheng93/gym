-- Decision 96: future-dated promotion records are applied by the daily promotions cron; applied_at marks them done.
--
-- Records that were future-dated when created and came due before this feature existed were never applied to
-- the employee. This migration does NOT apply them (it could overwrite later manual edits); it only marks them
-- handled. Review them by hand BEFORE running it (afterwards the list also shows records the cron applied):
--
--   SELECT r.id, r.tenant_id, e.employee_code, e.full_name, r.type, r.effective_date, r.created_at,
--          r.to_job_title_id, e.job_title_id, r.to_branch_id, e.branch_id, r.new_base_salary, e.basic_salary
--   FROM promotion_records r JOIN employees e ON e.id = r.employee_id
--   WHERE (r.created_at AT TIME ZONE 'Asia/Taipei')::date < r.effective_date
--     AND r.effective_date <= DATE '2026-12-15'
--   ORDER BY r.tenant_id, r.effective_date;

ALTER TABLE promotion_records ADD COLUMN IF NOT EXISTS applied_at timestamp with time zone;

-- Decision 86: a one-off backfill, not a person's change, so no audit row per record.
-- Marks what the old route applied at creation (effective on or before the day it was entered) and what came
-- due before this feature was written. Both sets are fixed, so a re-run, or running after db:push already added
-- the column, can never swallow a record the cron still has to apply.
DO $$
DECLARE
  audited boolean;
  marked bigint;
BEGIN
  SELECT tgenabled <> 'D' INTO audited FROM pg_trigger WHERE tgrelid = 'public.promotion_records'::regclass AND tgname = 'audit_change';
  IF audited THEN ALTER TABLE public.promotion_records DISABLE TRIGGER audit_change; END IF;
  UPDATE promotion_records SET applied_at = coalesce(created_at, now())
  WHERE applied_at IS NULL
    AND (effective_date <= (created_at AT TIME ZONE 'Asia/Taipei')::date OR effective_date <= DATE '2026-12-15');
  GET DIAGNOSTICS marked = ROW_COUNT;
  IF audited THEN ALTER TABLE public.promotion_records ENABLE TRIGGER audit_change; END IF;
  RAISE NOTICE '0041 backfill at %: % promotion records marked applied (record in the deployment log)', now(), marked;
END $$;
