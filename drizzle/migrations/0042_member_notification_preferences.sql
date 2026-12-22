-- members.tags held two shapes: staff tags (array) and the member app's notification preferences (object).
-- The weekly RFM job read the object as "no tags" and overwrote it, and staff could not save such a member.
-- Preferences get their own column; tags is an array (or NULL) again. Safe to rerun: run it once more after
-- the new API is live to pick up preferences the old version saved in between.
--
-- Preferences the RFM job already erased are not restored here. The audit log may still hold them:
--   SELECT DISTINCT ON (resource_id) resource_id, created_at, old_values->'tags'->'notificationPreferences'
--   FROM audit_logs WHERE resource_type = 'members' AND old_values->'tags' ? 'notificationPreferences'
--   ORDER BY resource_id, created_at DESC;
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS notification_preferences jsonb;
CREATE INDEX IF NOT EXISTS idx_notifications_target_member ON public.notifications USING btree (target_member_id, created_at);

-- Decision 86: no per-record audit rows for this one-off backfill.
DO $$
DECLARE
  audited boolean;
  moved bigint;
BEGIN
  SELECT tgenabled <> 'D' INTO audited FROM pg_trigger WHERE tgrelid = 'public.members'::regclass AND tgname = 'audit_change';
  IF audited THEN ALTER TABLE public.members DISABLE TRIGGER audit_change; END IF;
  UPDATE public.members SET
    notification_preferences = coalesce(tags->'notificationPreferences', notification_preferences),
    -- Saving preferences over an array of tags left them behind as "0", "1", ...
    tags = (SELECT jsonb_agg(value ORDER BY key::int) FROM jsonb_each(tags) WHERE key ~ '^[0-9]{1,6}$')
  WHERE jsonb_typeof(tags) = 'object';
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF audited THEN ALTER TABLE public.members ENABLE TRIGGER audit_change; END IF;
  RAISE NOTICE '0042 backfill at %: % members converted (record in the deployment log)', now(), moved;
END $$;
