BEGIN;
UPDATE member_social_accounts SET access_token = NULL, refresh_token = NULL, token_expires_at = NULL
WHERE access_token IS NOT NULL OR refresh_token IS NOT NULL OR token_expires_at IS NOT NULL;
UPDATE sms_logs SET phone_number = '[redacted]' WHERE phone_number <> '[redacted]';
UPDATE otp_send_logs SET identifier = '[redacted]'
WHERE identifier_type = 'phone' AND identifier <> '[redacted]' AND identifier !~ '^[0-9a-f]{64}$';
COMMIT;
