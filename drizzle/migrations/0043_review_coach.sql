-- Coach performance reports read class_reviews.coach_id, which reviews never stored. Credit the
-- session's instructor (a substitute change updates it). Safe to rerun: run it once more after the
-- new API is live to pick up reviews the old version saved in between.
-- Decision 86: no per-record audit rows for this one-off backfill.
DO $$
DECLARE
  audited boolean;
  filled bigint;
BEGIN
  SELECT tgenabled <> 'D' INTO audited FROM pg_trigger WHERE tgrelid = 'public.class_reviews'::regclass AND tgname = 'audit_change';
  IF audited THEN ALTER TABLE public.class_reviews DISABLE TRIGGER audit_change; END IF;
  UPDATE public.class_reviews r SET coach_id = s.instructor_id
  FROM public.class_sessions s
  WHERE r.session_id = s.id AND r.coach_id IS NULL AND s.instructor_id IS NOT NULL;
  GET DIAGNOSTICS filled = ROW_COUNT;
  IF audited THEN ALTER TABLE public.class_reviews ENABLE TRIGGER audit_change; END IF;
  RAISE NOTICE '0043 backfill at %: % reviews credited (record in the deployment log)', now(), filled;
END $$;
