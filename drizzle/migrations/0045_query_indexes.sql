-- Run with autocommit so PostgreSQL can build these on a live database. Re-run safe.
-- Classes that are still open: the attendance job looks for them every minute, once per gym.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sessions_scheduled ON class_sessions (session_date) WHERE session_status = 'SCHEDULED';
-- "Was this reminder already created?", asked once per contract and booking every five minutes; and the reminders still to send.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notifications_reference ON notifications (reference_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notifications_pending ON notifications (tenant_id) WHERE status = 'pending';
