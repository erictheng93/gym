-- Widen otp_tokens/otp_send_logs.identifier from varchar(100) to varchar(255):
-- login OTP by email stores the address (up to 254 chars) as the identifier.
-- Run this BEFORE db:push: drizzle-kit push treats the type change as data loss
-- and truncates otp_send_logs first. Widening a varchar is a metadata-only
-- change in PostgreSQL (no table rewrite, no index rebuild). Re-run safe.
ALTER TABLE otp_tokens ALTER COLUMN identifier TYPE varchar(255);
ALTER TABLE otp_send_logs ALTER COLUMN identifier TYPE varchar(255);
