-- Decision 96: future-dated promotion records are applied by the daily promotions cron; applied_at marks them done.
--
-- Records that were future-dated when created and came due before this feature existed were never applied to
-- the employee. This migration does NOT apply them (it could overwrite later manual edits); it only marks them
-- handled. Review them by hand BEFORE running it. If applied_at already exists, replace the first WHERE
-- condition with r.applied_at IS NULL to review all pending rows against the original rollout date.
--
--   SELECT r.id, r.tenant_id, e.employee_code, e.full_name, r.type, r.effective_date, r.created_at,
--          r.to_job_title_id, e.job_title_id, r.to_branch_id, e.branch_id, r.new_base_salary, e.basic_salary
--   FROM promotion_records r JOIN employees e ON e.id = r.employee_id
--   WHERE (r.created_at AT TIME ZONE 'Asia/Taipei')::date < r.effective_date
--     AND r.effective_date <= (now() AT TIME ZONE 'Asia/Taipei')::date
--   ORDER BY r.tenant_id, r.effective_date;

-- Decision 86: no per-record audit rows for this one-off backfill. The column and
-- backfill commit together. An existing column may already serve a live scheduler.
DO $$
DECLARE
  audited boolean;
  marked bigint;
  rollout date := (now() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
  BEGIN
    ALTER TABLE public.promotion_records ADD COLUMN applied_at timestamp with time zone;
  EXCEPTION WHEN duplicate_column THEN
    RAISE NOTICE '0041 applied_at already exists. No backfill performed. Review pending legacy rows before enabling the cron.';
    RETURN;
  END;
  SELECT tgenabled <> 'D' INTO audited FROM pg_trigger WHERE tgrelid = 'public.promotion_records'::regclass AND tgname = 'audit_change';
  IF audited THEN ALTER TABLE public.promotion_records DISABLE TRIGGER audit_change; END IF;
  UPDATE public.promotion_records SET applied_at = coalesce(created_at, now())
  WHERE applied_at IS NULL AND effective_date <= rollout;
  GET DIAGNOSTICS marked = ROW_COUNT;
  IF audited THEN ALTER TABLE public.promotion_records ENABLE TRIGGER audit_change; END IF;
  RAISE NOTICE '0041 backfill at %: % promotion records marked applied (record in the deployment log)', now(), marked;
END $$;
