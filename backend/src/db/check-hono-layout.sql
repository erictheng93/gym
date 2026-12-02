DO $$
BEGIN
  IF EXISTS (
    SELECT FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('members', 'contracts', 'users')
      AND column_name = 'date_created'
  ) OR (to_regclass('public.directus_users') IS NOT NULL AND to_regclass('public.users') IS NULL) THEN
    RAISE EXCEPTION 'Legacy Directus database layout detected. Migrate into a separate Hono database before applying these upgrades. See docs/deployment-runbook.md.';
  END IF;
END $$;
