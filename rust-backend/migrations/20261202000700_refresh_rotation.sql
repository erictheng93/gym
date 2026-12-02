CREATE TABLE IF NOT EXISTS app_spent_refresh_tokens (
    id varchar(64) PRIMARY KEY,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_spent_refresh_tokens_expiry ON app_spent_refresh_tokens(expires_at);
