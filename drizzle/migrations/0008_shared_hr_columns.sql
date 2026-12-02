-- Both services can create these tables first. Keep existing rows during the upgrade.
ALTER TABLE leave_balances
    ADD COLUMN IF NOT EXISTS status varchar DEFAULT 'ACTIVE',
    ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now(),
    ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE makeup_requests
    ADD COLUMN IF NOT EXISTS status varchar DEFAULT 'ACTIVE',
    ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now(),
    ADD COLUMN IF NOT EXISTS document_url varchar;
