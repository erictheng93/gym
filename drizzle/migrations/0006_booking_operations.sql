ALTER TABLE bookings ADD COLUMN IF NOT EXISTS deducted_counts integer;
CREATE TABLE IF NOT EXISTS idempotency_requests (
    id varchar(64) PRIMARY KEY,
    fingerprint varchar(64) NOT NULL,
    status integer NOT NULL,
    response_body text NOT NULL
);
ALTER TABLE idempotency_requests ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_idempotency_requests_created_at ON idempotency_requests(created_at);
