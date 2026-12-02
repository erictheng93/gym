CREATE TABLE IF NOT EXISTS member_oauth_states (
  state varchar(64) PRIMARY KEY, purpose varchar(8) NOT NULL, provider varchar(20) NOT NULL,
  member_id uuid, tenant_id uuid, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_oauth_states_expiry ON member_oauth_states(expires_at);
CREATE TABLE IF NOT EXISTS member_revoked_sessions (
  id varchar(64) PRIMARY KEY, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_revoked_sessions_expiry ON member_revoked_sessions(expires_at);
